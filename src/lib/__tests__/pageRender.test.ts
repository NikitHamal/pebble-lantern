import { afterEach, describe, expect, it, vi } from "vitest";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { mapBoxToPage } from "../affine";
import type { Box } from "../detect";
import { boundedSize, LIMITS } from "../limits";
import { PdfDocumentCache } from "../pagePreparationCache";
import { renderPage } from "../pageRender";

interface DrawCall {
  source: FakeCanvas | FakeImageBitmap;
  args: number[];
}

interface FakeCanvas {
  width: number;
  height: number;
  peakWidth: number;
  peakHeight: number;
  released: boolean;
  _rgba: Uint8ClampedArray;
  drawCalls: DrawCall[];
  getContext: (type: string) => FakeContext2D | null;
}

interface FakeContext2D {
  canvas: FakeCanvas;
  fillStyle: string;
  imageSmoothingQuality: string;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  save: () => void;
  restore: () => void;
  translate: (x: number, y: number) => void;
  rotate: (angle: number) => void;
  drawImage: (source: FakeCanvas | FakeImageBitmap, ...args: number[]) => void;
  getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray; width: number; height: number };
}

interface FakeImageBitmap {
  width: number;
  height: number;
  _rgba: Uint8ClampedArray;
  closed: boolean;
  close: () => void;
}

interface PdfRenderCall {
  canvasWidth: number;
  canvasHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface RectPt {
  x: number;
  y: number;
  w: number;
  h: number;
  rgb?: [number, number, number];
}

function makeWhiteRgba(w: number, h: number): Uint8ClampedArray {
  return new Uint8ClampedArray(w * h * 4).fill(255);
}

function paintRect(
  rgba: Uint8ClampedArray,
  bufW: number,
  bufH: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: [number, number, number] = [20, 20, 20]
) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(bufW, Math.ceil(x + w));
  const y1 = Math.min(bufH, Math.ceil(y + h));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * bufW + px) * 4;
      rgba[idx] = rgb[0];
      rgba[idx + 1] = rgb[1];
      rgba[idx + 2] = rgb[2];
      rgba[idx + 3] = 255;
    }
  }
}

/** Paints a card (pale yellow background + dark text rows) in normalized [0..1] page coordinates. */
function makeCardRectsInPageSpace(
  pageW: number,
  pageH: number,
  cardBox: Box
): RectPt[] {
  const [fx, fy, fw, fh] = cardBox;
  const cx = fx * pageW;
  const cy = fy * pageH;
  const cw = fw * pageW;
  const ch = fh * pageH;
  const rects: RectPt[] = [{ x: cx, y: cy, w: cw, h: ch, rgb: [246, 232, 120] }];
  const rows = 8;
  for (let r = 0; r < rows; r++) {
    rects.push({
      x: cx + cw * 0.1,
      y: cy + ch * (0.1 + (r * 0.8) / rows),
      w: cw * 0.75,
      h: Math.max(2, ch * 0.04),
      rgb: [20, 20, 20],
    });
  }
  return rects;
}

function installCanvasHarness(options?: { failDrawImageOnCall?: number; fastLargeDraw?: boolean }) {
  const allocated: FakeCanvas[] = [];
  let drawCount = 0;

  const createFakeCanvas = (): FakeCanvas => {
    let width = 0;
    let height = 0;
    let peakWidth = 0;
    let peakHeight = 0;
    let rgba: Uint8ClampedArray = new Uint8ClampedArray(0);
    const drawCalls: DrawCall[] = [];

    const resize = () => {
      if (width > peakWidth) peakWidth = width;
      if (height > peakHeight) peakHeight = height;
      const skipAlloc = options?.fastLargeDraw && (width > 800 || height > 800);
      rgba = width > 0 && height > 0 && !skipAlloc ? makeWhiteRgba(width, height) : new Uint8ClampedArray(0);
    };

    const canvas: FakeCanvas = {
      get width() {
        return width;
      },
      set width(v: number) {
        width = v;
        if (width === 0 && height === 0) canvas.released = true;
        resize();
      },
      get height() {
        return height;
      },
      set height(v: number) {
        height = v;
        if (width === 0 && height === 0) canvas.released = true;
        resize();
      },
      get peakWidth() {
        return peakWidth;
      },
      get peakHeight() {
        return peakHeight;
      },
      released: false,
      get _rgba() {
        return rgba;
      },
      set _rgba(buf: Uint8ClampedArray) {
        rgba = buf;
      },
      drawCalls,
      getContext: (type: string) => {
        if (type !== "2d") return null;
        return ctx;
      },
    };

    const ctx: FakeContext2D = {
      canvas,
      fillStyle: "#ffffff",
      imageSmoothingQuality: "low",
      fillRect: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      drawImage: (source: FakeCanvas | FakeImageBitmap, ...args: number[]) => {
        drawCount++;
        if (options?.failDrawImageOnCall === drawCount) {
          throw new Error("Simulated drawImage failure");
        }
        drawCalls.push({ source, args });
        if (width <= 0 || height <= 0 || source.width <= 0 || source.height <= 0) return;
        if (rgba.length === 0 || source._rgba.length === 0) return;

        let sx = 0;
        let sy = 0;
        let sw = source.width;
        let sh = source.height;
        let dx = 0;
        let dy = 0;
        let dw = width;
        let dh = height;

        if (args.length === 8) {
          [sx, sy, sw, sh, dx, dy, dw, dh] = args;
        } else if (args.length === 4) {
          [dx, dy, dw, dh] = args;
        } else if (args.length === 2) {
          // Used by rotateCanvas90 after translate/rotate; fill destination with non-empty copy.
          dw = width;
          dh = height;
        }

        const dstW = Math.max(1, Math.floor(dw));
        const dstH = Math.max(1, Math.floor(dh));
        const srcRgba = source._rgba;
        for (let y = 0; y < dstH; y++) {
          const py = Math.floor(dy + y);
          if (py < 0 || py >= height) continue;
          const srcY = Math.min(source.height - 1, Math.max(0, Math.floor(sy + ((y + 0.5) * sh) / dstH)));
          for (let x = 0; x < dstW; x++) {
            const px = Math.floor(dx + x);
            if (px < 0 || px >= width) continue;
            const srcX = Math.min(source.width - 1, Math.max(0, Math.floor(sx + ((x + 0.5) * sw) / dstW)));
            const sIdx = (srcY * source.width + srcX) * 4;
            const dIdx = (py * width + px) * 4;
            rgba[dIdx] = srcRgba[sIdx];
            rgba[dIdx + 1] = srcRgba[sIdx + 1];
            rgba[dIdx + 2] = srcRgba[sIdx + 2];
            rgba[dIdx + 3] = srcRgba[sIdx + 3];
          }
        }
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(rgba),
        width: w,
        height: h,
      }),
    };

    allocated.push(canvas);
    return canvas;
  };

  vi.stubGlobal("document", {
    createElement: (tag: string) => {
      if (tag !== "canvas") throw new Error(`Unexpected element: ${tag}`);
      return createFakeCanvas();
    },
  });

  return {
    allocated,
    totalAllocatedBytes: () =>
      allocated.reduce((sum, c) => sum + c.peakWidth * c.peakHeight * 4, 0),
  };
}

function makeMockPdfCache(
  baseWidth: number,
  baseHeight: number,
  rects: RectPt[],
  options?: { numPages?: number; failRenderOnCall?: number }
) {
  const renderCalls: PdfRenderCall[] = [];
  const cleanup = vi.fn();

  const page = {
    getViewport: ({ scale, offsetX = 0, offsetY = 0 }: { scale: number; offsetX?: number; offsetY?: number }) => ({
      width: baseWidth * scale,
      height: baseHeight * scale,
      scale,
      offsetX,
      offsetY,
    }),
    render: ({
      canvasContext,
      viewport,
    }: {
      canvasContext: FakeContext2D;
      viewport: { scale: number; offsetX?: number; offsetY?: number };
    }) => {
      const offsetX = viewport.offsetX ?? 0;
      const offsetY = viewport.offsetY ?? 0;
      const canvas = canvasContext.canvas;
      renderCalls.push({
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        scale: viewport.scale,
        offsetX,
        offsetY,
      });
      if (options?.failRenderOnCall === renderCalls.length) {
        return { promise: Promise.reject(new Error("Simulated PDF render failure")) };
      }
      // Paint page rects transformed by viewport onto the canvas pixel buffer.
      if (canvas._rgba.length > 0) {
        for (const r of rects) {
          paintRect(
            canvas._rgba,
            canvas.width,
            canvas.height,
            r.x * viewport.scale + offsetX,
            r.y * viewport.scale + offsetY,
            r.w * viewport.scale,
            r.h * viewport.scale,
            r.rgb
          );
        }
      }
      return { promise: Promise.resolve() };
    },
    cleanup,
  } as unknown as PDFPageProxy;

  const pdf = {
    numPages: options?.numPages ?? 1,
    getPage: vi.fn(async () => page),
    destroy: vi.fn(async () => {}),
  } as unknown as PDFDocumentProxy;

  const cache = new PdfDocumentCache(async () => ({ promise: Promise.resolve(pdf) }));
  return { cache, renderCalls, cleanup };
}

function makeFakeImageBitmap(width: number, height: number, rects: RectPt[]): FakeImageBitmap {
  const rgba = makeWhiteRgba(width, height);
  for (const r of rects) {
    paintRect(rgba, width, height, r.x, r.y, r.w, r.h, r.rgb);
  }
  const bmp: FakeImageBitmap = {
    width,
    height,
    _rgba: rgba,
    closed: false,
    close: () => {
      bmp.closed = true;
    },
  };
  return bmp;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("renderPage sub-page card probing", () => {
  it("probes PDF sub-page part.box directly without rendering the full page at PAGE_SCALE", async () => {
    const harness = installCanvasHarness();
    const baseW = 595;
    const baseH = 842;
    const within: Box = [0.05, 0.05, 0.42, 0.28];
    // Card sits inset inside `within` so findContentBox trims the surrounding margin.
    const cardBox: Box = [0.1, 0.09, 0.3, 0.18];
    const rects = makeCardRectsInPageSpace(baseW, baseH, cardBox);
    const { cache, renderCalls, cleanup } = makeMockPdfCache(baseW, baseH, rects);
    const file = new File([new Uint8Array([1, 2, 3])], "cards.pdf", { type: "application/pdf" });

    const rendered = await renderPage(
      "doc-pdf-sub",
      { file, parts: [{ page: 1, box: within }] },
      cache,
      1,
      0
    );

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(renderCalls).toHaveLength(2);

    // First render must probe ONLY the `within` region at <= PROBE_SIDE and <= PAGE_SCALE.
    const [probeCall, finalCall] = renderCalls;
    expect(Math.max(probeCall.canvasWidth, probeCall.canvasHeight)).toBeLessThanOrEqual(800);
    expect(probeCall.scale).toBeLessThanOrEqual(2.2);
    expect(probeCall.offsetX).toBeLessThan(0);
    expect(probeCall.offsetY).toBeLessThan(0);

    // No full-page canvas (A4 at 2.2x is 1309x1852) should ever be allocated.
    const fullPageW = Math.floor(baseW * 2.2);
    const fullPageH = Math.floor(baseH * 2.2);
    expect(
      harness.allocated.some((c) => c.peakWidth === fullPageW && c.peakHeight === fullPageH)
    ).toBe(false);

    // Only 2 canvases allocated: probe (released) + final cropped part (active).
    expect(harness.allocated).toHaveLength(2);
    expect(harness.allocated[0].width).toBe(0);
    expect(harness.allocated[0].height).toBe(0);
    expect(harness.allocated[1]).toBe(rendered.canvas);

    // Second render zooms the refined area up to MAX_CONTENT_SCALE (5).
    expect(finalCall.scale).toBeGreaterThan(probeCall.scale);
    expect(finalCall.scale).toBeLessThanOrEqual(5);
    expect(rendered.w).toBe(finalCall.canvasWidth);
    expect(rendered.h).toBe(finalCall.canvasHeight);

    // `toPage` maps the rendered card canvas into a refined box tightly enclosing `cardBox` within `within`.
    const mapped = mapBoxToPage([0, 0, rendered.w, rendered.h], rendered.toPage);
    expect(mapped[0]).toBeGreaterThanOrEqual(within[0] - 1e-6);
    expect(mapped[1]).toBeGreaterThanOrEqual(within[1] - 1e-6);
    expect(mapped[0] + mapped[2]).toBeLessThanOrEqual(within[0] + within[2] + 1e-6);
    expect(mapped[1] + mapped[3]).toBeLessThanOrEqual(within[1] + within[3] + 1e-6);
    expect(mapped[0]).toBeLessThanOrEqual(cardBox[0] + 0.01);
    expect(mapped[1]).toBeLessThanOrEqual(cardBox[1] + 0.01);
    expect(mapped[0] + mapped[2]).toBeGreaterThanOrEqual(cardBox[0] + cardBox[2] - 0.01);
    expect(mapped[1] + mapped[3]).toBeGreaterThanOrEqual(cardBox[1] + cardBox[3] - 0.01);
  });

  it("probes image sub-page part.box directly from ImageBitmap without allocating a full-image canvas", async () => {
    const harness = installCanvasHarness();
    const imgW = 3000;
    const imgH = 4000;
    const within: Box = [0.52, 0.35, 0.42, 0.28];
    const cardBox: Box = [0.57, 0.39, 0.3, 0.18];
    const bmp = makeFakeImageBitmap(imgW, imgH, makeCardRectsInPageSpace(imgW, imgH, cardBox));
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bmp));

    const file = new File([new Uint8Array([1, 2, 3])], "cards.jpg", { type: "image/jpeg" });
    const cache = new PdfDocumentCache();

    const rendered = await renderPage(
      "doc-img-sub",
      { file, parts: [{ page: 1, box: within }] },
      cache,
      1,
      0
    );

    expect(bmp.closed).toBe(true);
    // Only 2 canvases allocated: <= 800 px probe (released) + final cropped part (active).
    expect(harness.allocated).toHaveLength(2);
    const [probeCanvas, partCanvas] = harness.allocated;
    expect(Math.max(probeCanvas.peakWidth, probeCanvas.peakHeight)).toBeLessThanOrEqual(800);
    expect(probeCanvas.width).toBe(0);
    expect(probeCanvas.height).toBe(0);
    expect(partCanvas).toBe(rendered.canvas);

    // Must never allocate the bounded full-image canvas (1732x2309 for 3000x4000).
    const fullTarget = boundedSize(imgW, imgH);
    expect(
      harness.allocated.some(
        (c) => c.peakWidth === fullTarget.width && c.peakHeight === fullTarget.height
      )
    ).toBe(false);

    // Both probe and final crop must draw directly from `bmp`.
    expect(probeCanvas.drawCalls[0]?.source).toBe(bmp);
    expect(partCanvas.drawCalls[0]?.source).toBe(bmp);

    // `toPage` maps the rendered card canvas to the refined box inside `within`.
    const mapped = mapBoxToPage([0, 0, rendered.w, rendered.h], rendered.toPage);
    expect(mapped[0]).toBeGreaterThanOrEqual(within[0] - 1e-6);
    expect(mapped[1]).toBeGreaterThanOrEqual(within[1] - 1e-6);
    expect(mapped[0]).toBeLessThanOrEqual(cardBox[0] + 0.01);
    expect(mapped[1]).toBeLessThanOrEqual(cardBox[1] + 0.01);
    expect(mapped[0] + mapped[2]).toBeGreaterThanOrEqual(cardBox[0] + cardBox[2] - 0.01);
    expect(mapped[1] + mapped[3]).toBeGreaterThanOrEqual(cardBox[1] + cardBox[3] - 0.01);
  });

  it("cuts allocated canvas memory by >= 40% for 2..6 split PDF cards and >= 50% for 2..6 split image cards", async () => {
    const a4W = 595;
    const a4H = 842;

    const imgW = 3000;
    const imgH = 4000;
    const fullImgTarget = boundedSize(imgW, imgH);
    const fullImgBytes = fullImgTarget.width * fullImgTarget.height * 4;

    const layouts: Record<number, Box[]> = {
      2: [
        [0.12, 0.08, 0.72, 0.35],
        [0.12, 0.54, 0.72, 0.35],
      ],
      4: [
        [0.05, 0.05, 0.42, 0.40],
        [0.53, 0.05, 0.42, 0.40],
        [0.05, 0.52, 0.42, 0.40],
        [0.53, 0.52, 0.42, 0.40],
      ],
      6: [
        [0.05, 0.04, 0.42, 0.28],
        [0.53, 0.04, 0.42, 0.28],
        [0.05, 0.36, 0.42, 0.28],
        [0.53, 0.36, 0.42, 0.28],
        [0.05, 0.68, 0.42, 0.28],
        [0.53, 0.68, 0.42, 0.28],
      ],
    };

    const fullPdfDesired = boundedSize(a4W * 2.2, a4H * 2.2);
    const fullPdfScale = Math.min(fullPdfDesired.width / a4W, fullPdfDesired.height / a4H);
    const expectedFullPdfW = Math.floor(Math.min(fullPdfDesired.width, a4W * fullPdfScale));
    const expectedFullPdfH = Math.floor(Math.min(fullPdfDesired.height, a4H * fullPdfScale));
    const actualFullPdfBytes = expectedFullPdfW * expectedFullPdfH * 4;

    for (const count of [2, 4, 6]) {
      const boxes = layouts[count];
      const pdfRects = boxes.flatMap(([x, y, w, h]) =>
        makeCardRectsInPageSpace(a4W, a4H, [x + w * 0.08, y + h * 0.08, w * 0.84, h * 0.84])
      );

      // PDF measurement
      const pdfHarness = installCanvasHarness({ fastLargeDraw: true });
      const pdfFile = new File([new Uint8Array([1, 2, 3])], `sheet-${count}.pdf`, {
        type: "application/pdf",
      });
      const { cache } = makeMockPdfCache(a4W, a4H, pdfRects);
      for (let i = 0; i < boxes.length; i++) {
        await renderPage(`pdf-${count}-${i}`, { file: pdfFile, parts: [{ page: 1, box: boxes[i] }] }, cache, 1, 0);
      }
      const afterPdfBytes = pdfHarness.totalAllocatedBytes();
      const baselinePdfBytes = afterPdfBytes + count * actualFullPdfBytes;
      const pdfReduction = (baselinePdfBytes - afterPdfBytes) / baselinePdfBytes;
      expect(pdfReduction).toBeGreaterThanOrEqual(0.4);
      expect(
        pdfHarness.allocated.filter(
          (c) => c.peakWidth === expectedFullPdfW && c.peakHeight === expectedFullPdfH
        )
      ).toHaveLength(0);

      // Image measurement
      const imgHarness = installCanvasHarness({ fastLargeDraw: true });
      const imgFile = new File([new Uint8Array([1, 2, 3])], `sheet-${count}.jpg`, {
        type: "image/jpeg",
      });
      const imgRects = boxes.flatMap(([x, y, w, h]) =>
        makeCardRectsInPageSpace(imgW, imgH, [x + w * 0.08, y + h * 0.08, w * 0.84, h * 0.84])
      );
      const sharedSheetBmp = makeFakeImageBitmap(imgW, imgH, imgRects);
      vi.stubGlobal(
        "createImageBitmap",
        vi.fn(async (): Promise<FakeImageBitmap> => {
          const bmp: FakeImageBitmap = {
            width: imgW,
            height: imgH,
            _rgba: sharedSheetBmp._rgba,
            closed: false,
            close: () => {
              bmp.closed = true;
            },
          };
          return bmp;
        })
      );
      for (let i = 0; i < boxes.length; i++) {
        await renderPage(`img-${count}-${i}`, { file: imgFile, parts: [{ page: 1, box: boxes[i] }] }, cache, 1, 0);
      }
      const afterImgBytes = imgHarness.totalAllocatedBytes();
      const baselineImgBytes = afterImgBytes + count * fullImgBytes;
      const imgReduction = (baselineImgBytes - afterImgBytes) / baselineImgBytes;
      expect(imgReduction).toBeGreaterThanOrEqual(0.5);
      expect(
        imgHarness.allocated.filter(
          (c) => c.peakWidth === fullImgTarget.width && c.peakHeight === fullImgTarget.height
        )
      ).toHaveLength(0);
    }
  });

  it("preserves single-render whole-page behavior for PDF and image when part.box is unset", async () => {
    // PDF full-page (blank / full letter => findContentBox returns null => single render)
    const pdfHarness = installCanvasHarness();
    const { cache, renderCalls } = makeMockPdfCache(595, 842, []);
    const pdfFile = new File([new Uint8Array([1, 2, 3])], "letter.pdf", { type: "application/pdf" });

    const pdfRendered = await renderPage("doc-whole-pdf", { file: pdfFile }, cache, 1, 0);
    const desired = boundedSize(595 * 2.2, 842 * 2.2);
    const scale = Math.min(desired.width / 595, desired.height / 842);
    expect(renderCalls).toHaveLength(1);
    expect(pdfRendered.w).toBe(Math.floor(Math.min(desired.width, 595 * scale)));
    expect(pdfRendered.h).toBe(Math.floor(Math.min(desired.height, 842 * scale)));
    expect(pdfHarness.allocated).toHaveLength(2); // whole + released probe
    expect(pdfHarness.allocated[1].width).toBe(0);
    expect(mapBoxToPage([0, 0, pdfRendered.w, pdfRendered.h], pdfRendered.toPage)).toEqual([0, 0, 1, 1]);

    // Image full-page (findContentBox returns null => single draw onto whole)
    const imgHarness = installCanvasHarness();
    const bmp = makeFakeImageBitmap(2000, 1500, []);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bmp));
    const imgFile = new File([new Uint8Array([1, 2, 3])], "letter.jpg", { type: "image/jpeg" });

    const imgRendered = await renderPage("doc-whole-img", { file: imgFile }, cache, 1, 0);
    expect(bmp.closed).toBe(true);
    expect(imgRendered.w).toBe(2000);
    expect(imgRendered.h).toBe(1500);
    expect(imgHarness.allocated).toHaveLength(2); // whole + released probe
    expect(imgHarness.allocated[1].width).toBe(0);
    expect(mapBoxToPage([0, 0, imgRendered.w, imgRendered.h], imgRendered.toPage)).toEqual([0, 0, 1, 1]);
  });

  it("preserves whole-page small-card zoom for PDF and image when part.box is unset", async () => {
    const cardBox: Box = [0.2, 0.2, 0.45, 0.3];

    // PDF whole-page with a single small card -> renders whole, probes, releases whole, zooms card.
    const pdfHarness = installCanvasHarness({ fastLargeDraw: false });
    const { cache, renderCalls } = makeMockPdfCache(595, 842, makeCardRectsInPageSpace(595, 842, cardBox));
    const pdfFile = new File([new Uint8Array([1, 2, 3])], "single-card.pdf", { type: "application/pdf" });

    const pdfRes = await renderPage("doc-whole-card-pdf", { file: pdfFile }, cache, 1, 0);
    expect(renderCalls).toHaveLength(2);
    expect(pdfHarness.allocated).toHaveLength(3); // whole (released), probe (released), zoomed part (active)
    expect(pdfHarness.allocated[0].width).toBe(0);
    expect(pdfHarness.allocated[1].width).toBe(0);
    expect(pdfHarness.allocated[2]).toBe(pdfRes.canvas);
    const pdfMapped = mapBoxToPage([0, 0, pdfRes.w, pdfRes.h], pdfRes.toPage);
    expect(pdfMapped[2]).toBeLessThan(0.72);
    expect(pdfMapped[3]).toBeLessThan(0.72);

    // Image whole-page with a single small card -> draws whole, probes, releases whole, draws cropped part.
    const imgHarness = installCanvasHarness();
    const bmp = makeFakeImageBitmap(1200, 1600, makeCardRectsInPageSpace(1200, 1600, cardBox));
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bmp));
    const imgFile = new File([new Uint8Array([1, 2, 3])], "single-card.jpg", { type: "image/jpeg" });

    const imgRes = await renderPage("doc-whole-card-img", { file: imgFile }, cache, 1, 0);
    expect(bmp.closed).toBe(true);
    expect(imgHarness.allocated).toHaveLength(3); // whole (released), probe (released), cropped part (active)
    expect(imgHarness.allocated[0].width).toBe(0);
    expect(imgHarness.allocated[1].width).toBe(0);
    expect(imgHarness.allocated[2]).toBe(imgRes.canvas);
    const imgMapped = mapBoxToPage([0, 0, imgRes.w, imgRes.h], imgRes.toPage);
    expect(imgMapped[2]).toBeLessThan(0.72);
    expect(imgMapped[3]).toBeLessThan(0.72);
  });

  it("clamps narrow and edge-aligned sub-page boxes to at least 1 px canvases", async () => {
    const pdfHarness = installCanvasHarness();
    const { cache, renderCalls } = makeMockPdfCache(595, 842, []);
    const pdfFile = new File([new Uint8Array([1, 2, 3])], "edge.pdf", { type: "application/pdf" });
    const tinyBox: Box = [0.999, 0.999, 0.0005, 0.0005];

    const pdfRes = await renderPage(
      "doc-edge-pdf",
      { file: pdfFile, parts: [{ page: 1, box: tinyBox }] },
      cache,
      1,
      0
    );
    expect(renderCalls[0].canvasWidth).toBeGreaterThanOrEqual(1);
    expect(renderCalls[0].canvasHeight).toBeGreaterThanOrEqual(1);
    expect(pdfRes.w).toBeGreaterThanOrEqual(1);
    expect(pdfRes.h).toBeGreaterThanOrEqual(1);
    expect(pdfHarness.allocated[0].width).toBe(0);

    const imgHarness = installCanvasHarness();
    const bmp = makeFakeImageBitmap(3000, 4000, []);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bmp));
    const imgFile = new File([new Uint8Array([1, 2, 3])], "edge.jpg", { type: "image/jpeg" });

    const imgRes = await renderPage(
      "doc-edge-img",
      { file: imgFile, parts: [{ page: 1, box: tinyBox }] },
      cache,
      1,
      0
    );
    expect(imgHarness.allocated[0].peakWidth).toBeGreaterThanOrEqual(1);
    expect(imgHarness.allocated[0].peakHeight).toBeGreaterThanOrEqual(1);
    expect(imgHarness.allocated[0].width).toBe(0);
    expect(imgRes.w).toBeGreaterThanOrEqual(1);
    expect(imgRes.h).toBeGreaterThanOrEqual(1);
  });

  it("releases probe canvases and closes ImageBitmap on errors and preserves LIMITS", async () => {
    // PDF probe render failure releases probe canvas and calls page.cleanup()
    const pdfHarness = installCanvasHarness();
    const { cache: failingPdfCache, cleanup } = makeMockPdfCache(595, 842, [], { failRenderOnCall: 1 });
    const pdfFile = new File([new Uint8Array([1, 2, 3])], "fail.pdf", { type: "application/pdf" });
    await expect(
      renderPage("doc-fail-pdf", { file: pdfFile, parts: [{ page: 1, box: [0.1, 0.1, 0.4, 0.3] }] }, failingPdfCache)
    ).rejects.toThrow("Simulated PDF render failure");
    expect(pdfHarness.allocated[0].width).toBe(0);
    expect(pdfHarness.allocated[0].height).toBe(0);
    expect(cleanup).toHaveBeenCalledTimes(1);

    // Image probe drawImage failure releases probe canvas and closes ImageBitmap
    const imgHarness = installCanvasHarness({ failDrawImageOnCall: 1 });
    const bmp = makeFakeImageBitmap(1200, 1600, []);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bmp));
    const imgFile = new File([new Uint8Array([1, 2, 3])], "fail.jpg", { type: "image/jpeg" });
    await expect(
      renderPage("doc-fail-img", { file: imgFile, parts: [{ page: 1, box: [0.1, 0.1, 0.4, 0.3] }] }, failingPdfCache)
    ).rejects.toThrow("Simulated drawImage failure");
    expect(imgHarness.allocated[0].width).toBe(0);
    expect(imgHarness.allocated[0].height).toBe(0);
    expect(bmp.closed).toBe(true);

    // LIMITS.sourcePixels (> 50 MP) is still rejected and closes ImageBitmap
    const hugeBmp = makeFakeImageBitmap(8000, 7000, []);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => hugeBmp));
    await expect(
      renderPage("doc-huge-img", { file: imgFile, parts: [{ page: 1, box: [0.1, 0.1, 0.4, 0.3] }] }, failingPdfCache)
    ).rejects.toThrow("50 megapixels");
    expect(hugeBmp.closed).toBe(true);

    // LIMITS.pages (> 300) is still rejected
    const { cache: hugePdfCache } = makeMockPdfCache(595, 842, [], { numPages: LIMITS.pages + 1 });
    await expect(
      renderPage("doc-huge-pdf", { file: pdfFile, parts: [{ page: 1, box: [0.1, 0.1, 0.4, 0.3] }] }, hugePdfCache)
    ).rejects.toThrow(`exceeds ${LIMITS.pages} pages`);
  });

  it("supports rotation on sub-page renders and releases the unrotated part canvas", async () => {
    const harness = installCanvasHarness();
    const { cache } = makeMockPdfCache(595, 842, []);
    const pdfFile = new File([new Uint8Array([1, 2, 3])], "rot.pdf", { type: "application/pdf" });
    const within: Box = [0.1, 0.2, 0.4, 0.3];

    const res = await renderPage(
      "doc-rot-pdf",
      { file: pdfFile, parts: [{ page: 1, box: within }] },
      cache,
      1,
      90
    );

    // probe (released) + unrotated part (released) + rotated output (active)
    expect(harness.allocated).toHaveLength(3);
    expect(harness.allocated[0].width).toBe(0);
    expect(harness.allocated[1].width).toBe(0);
    expect(harness.allocated[2]).toBe(res.canvas);
    expect(res.rotation).toBe(90);
    expect(res.w).toBe(harness.allocated[1].peakHeight);
    expect(res.h).toBe(harness.allocated[1].peakWidth);

    const mapped = mapBoxToPage([0, 0, res.w, res.h], res.toPage);
    expect(mapped[0]).toBeCloseTo(within[0], 5);
    expect(mapped[1]).toBeCloseTo(within[1], 5);
    expect(mapped[2]).toBeCloseTo(within[2], 5);
    expect(mapped[3]).toBeCloseTo(within[3], 5);
  });
});
