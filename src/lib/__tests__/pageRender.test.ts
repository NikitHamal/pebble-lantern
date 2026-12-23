import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { LIMITS } from "../limits";
import { PdfDocumentCache } from "../pagePreparationCache";
import {
  MAX_CONTENT_SCALE,
  PAGE_SCALE,
  PROBE_SIDE,
  WHOLE_PAGE,
  renderPage,
  renderPdfPage,
} from "../pageRender";
import type { Box } from "../detect";

interface FakeCanvas {
  width: number;
  height: number;
  getContext: (kind: string, opts?: unknown) => FakeCtx;
}

interface FakeCtx {
  imageSmoothingQuality: string;
  fillStyle: string;
  fillRect: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  drawImage: ReturnType<typeof vi.fn>;
  translate: ReturnType<typeof vi.fn>;
  rotate: ReturnType<typeof vi.fn>;
  getImageData: ReturnType<typeof vi.fn>;
}

function makeFakeCanvas(width = 1, height = 1): FakeCanvas {
  const canvas: FakeCanvas = {
    width,
    height,
    getContext: () => ctx,
  };
  const ctx: FakeCtx = {
    imageSmoothingQuality: "high",
    fillStyle: "#ffffff",
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    getImageData: vi.fn(() => {
      // Uniform dark-gray pixels (paper < 190) so findContentBox returns null and preserves exact box.
      const w = Math.max(1, canvas.width);
      const h = Math.max(1, canvas.height);
      const data = new Uint8ClampedArray(w * h * 4).fill(120);
      return { data, width: w, height: h };
    }),
  };
  return canvas;
}

function makeMockPdfPage(baseWidth: number, baseHeight: number) {
  const renderCalls: Array<{
    scale: number;
    offsetX: number;
    offsetY: number;
    canvasWidth: number;
    canvasHeight: number;
  }> = [];

  const page = {
    getViewport: vi.fn(
      ({ scale, offsetX = 0, offsetY = 0 }: { scale: number; offsetX?: number; offsetY?: number }) => ({
        width: baseWidth * scale,
        height: baseHeight * scale,
        scale,
        offsetX,
        offsetY,
      })
    ),
    render: vi.fn(
      ({
        canvasContext,
        viewport,
      }: {
        canvasContext: { getImageData: () => { width: number; height: number } };
        viewport: { scale: number; offsetX: number; offsetY: number };
      }) => {
        const img = canvasContext.getImageData();
        renderCalls.push({
          scale: viewport.scale,
          offsetX: viewport.offsetX,
          offsetY: viewport.offsetY,
          canvasWidth: img.width,
          canvasHeight: img.height,
        });
        return { promise: Promise.resolve() };
      }
    ),
    cleanup: vi.fn(),
  } as unknown as PDFPageProxy;

  return { page, renderCalls };
}

describe("renderPdfPage direct cropped rendering", () => {
  const origDocument = globalThis.document;

  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: vi.fn((tag: string) => {
        if (tag === "canvas") return makeFakeCanvas();
        throw new Error(`Unexpected tag: ${tag}`);
      }),
    });
  });

  afterEach(() => {
    if (origDocument === undefined) {
      vi.unstubAllGlobals();
    } else {
      vi.stubGlobal("document", origDocument);
    }
  });

  it("renders a whole page once at PAGE_SCALE when within is WHOLE_PAGE", async () => {
    const { page, renderCalls } = makeMockPdfPage(600, 800);
    const drawn = await renderPdfPage(page, WHOLE_PAGE);

    expect(renderCalls).toHaveLength(1);
    expect(renderCalls[0].scale).toBeCloseTo(PAGE_SCALE, 3);
    expect(renderCalls[0].offsetX).toBe(0);
    expect(renderCalls[0].offsetY).toBe(0);
    expect(drawn.area).toEqual(WHOLE_PAGE);
  });

  it("performs 0 whole-page renders and 1 cropped high-res render when probeCanvas is provided", async () => {
    const { page, renderCalls } = makeMockPdfPage(600, 800);
    const probeCanvas = makeFakeCanvas(1320, 1760) as unknown as HTMLCanvasElement;
    const cardBox: Box = [0.1, 0.25, 0.8, 0.3];

    const drawn = await renderPdfPage(page, cardBox, probeCanvas);

    // Exactly 1 cropped render; never renders the whole page at PAGE_SCALE = 2.2
    expect(renderCalls).toHaveLength(1);
    expect(renderCalls[0].scale).toBeLessThanOrEqual(MAX_CONTENT_SCALE + 1e-6);
    expect(renderCalls[0].scale).toBeGreaterThan(PAGE_SCALE);
    expect(renderCalls[0].offsetX).toBeLessThan(0);
    expect(renderCalls[0].offsetY).toBeLessThan(0);
    expect(renderCalls[0].canvasWidth * renderCalls[0].canvasHeight).toBeLessThanOrEqual(
      LIMITS.renderPixels
    );
    expect(Math.max(renderCalls[0].canvasWidth, renderCalls[0].canvasHeight)).toBeLessThanOrEqual(
      LIMITS.renderSide
    );
    expect(drawn.area).toEqual(cardBox);
  });

  it("never renders the whole page at 2.2x when within !== WHOLE_PAGE without probeCanvas", async () => {
    const { page, renderCalls } = makeMockPdfPage(600, 800);
    const cardBox: Box = [0.05, 0.5, 0.9, 0.4];

    const drawn = await renderPdfPage(page, cardBox);

    // 1 small cropped probe bounded by PROBE_SIDE + 1 high-res cropped render
    expect(renderCalls).toHaveLength(2);
    const [probeCall, finalCall] = renderCalls;
    expect(Math.max(probeCall.canvasWidth, probeCall.canvasHeight)).toBeLessThanOrEqual(PROBE_SIDE);
    expect(probeCall.offsetX).toBeLessThan(0);
    expect(probeCall.offsetY).toBeLessThan(0);

    expect(finalCall.scale).toBeLessThanOrEqual(MAX_CONTENT_SCALE + 1e-6);
    expect(finalCall.canvasWidth * finalCall.canvasHeight).toBeLessThanOrEqual(LIMITS.renderPixels);
    expect(Math.max(finalCall.canvasWidth, finalCall.canvasHeight)).toBeLessThanOrEqual(
      LIMITS.renderSide
    );
    expect(drawn.area).toEqual(cardBox);
  });

  it("shares one PDFDocumentProxy across split docs and preserves exact toPage affine across rotations", async () => {
    const { page, renderCalls } = makeMockPdfPage(600, 800);
    const mockPdf = {
      numPages: 2,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => {}),
    } as unknown as PDFDocumentProxy;
    const loader = vi.fn(async () => ({ promise: Promise.resolve(mockPdf) }));
    const cache = new PdfDocumentCache(loader);
    const file = new File([new Uint8Array([1, 2, 3])], "cards.pdf", { type: "application/pdf" });
    const cardBox: Box = [0.1, 0.2, 0.4, 0.3];
    const probeCanvas = makeFakeCanvas(1320, 1760) as unknown as HTMLCanvasElement;

    const r0 = await renderPage(
      "person-1",
      { file, parts: [{ page: 1, box: cardBox }] },
      cache,
      1,
      0,
      probeCanvas
    );
    const r90 = await renderPage(
      "person-2",
      { file, parts: [{ page: 1, box: cardBox }] },
      cache,
      1,
      90,
      probeCanvas
    );

    expect(loader).toHaveBeenCalledTimes(1);
    expect(renderCalls).toHaveLength(2);

    const mapPoint = (m: readonly [number, number, number, number, number, number], x: number, y: number) => [
      m[0] * x + m[2] * y + m[4],
      m[1] * x + m[3] * y + m[5],
    ];

    // Top-left and bottom-right of unrotated card map to exact cardBox corners
    const [tlx, tly] = mapPoint(r0.toPage, 0, 0);
    const [brx, bry] = mapPoint(r0.toPage, r0.w, r0.h);
    expect(tlx).toBeCloseTo(cardBox[0], 3);
    expect(tly).toBeCloseTo(cardBox[1], 3);
    expect(brx).toBeCloseTo(cardBox[0] + cardBox[2], 3);
    expect(bry).toBeCloseTo(cardBox[1] + cardBox[3], 3);

    // Top-left of 90-degree rotated card maps to bottom-left of cardBox in page fractions
    const [r90x, r90y] = mapPoint(r90.toPage, 0, 0);
    expect(r90x).toBeCloseTo(cardBox[0], 3);
    expect(r90y).toBeCloseTo(cardBox[1] + cardBox[3], 3);

    await cache.release("person-1");
    expect(mockPdf.destroy).not.toHaveBeenCalled();
    await cache.release("person-2");
    expect(mockPdf.destroy).toHaveBeenCalledTimes(1);
  });
});
