import { describe, expect, it, vi } from "vitest";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { LIMITS } from "../limits";
import {
  PdfDocumentCache,
  getMatchingPreparedCanvas,
  preparedCanvasKey,
  releaseAllPreparedCanvases,
  releasePreparedDocCanvases,
  storePreparedCanvasEntry,
  type PreparedCanvasEntry,
} from "../pagePreparationCache";

function makeMockPdf(numPages: number) {
  const getPage = vi.fn(async (pageNum: number) => ({
    pageNumber: pageNum,
    cleanup: vi.fn(),
  }));
  const destroy = vi.fn(async () => {});
  const pdf = { numPages, getPage, destroy } as unknown as PDFDocumentProxy;
  return { pdf, getPage, destroy };
}

function makeFakeCanvas(width: number, height: number): HTMLCanvasElement {
  return { width, height } as unknown as HTMLCanvasElement;
}

describe("PdfDocumentCache", () => {
  it("parses each PDF once across 5 page fetches and destroys only on release", async () => {
    const mock = makeMockPdf(5);
    const loader = vi.fn(async () => ({ promise: Promise.resolve(mock.pdf) }));
    const cache = new PdfDocumentCache(loader);
    const file = new File([new Uint8Array([1, 2, 3])], "packet.pdf", { type: "application/pdf" });

    for (let page = 1; page <= 5; page++) {
      const pdf = await cache.getDocument("doc-1", file);
      expect(pdf).toBe(mock.pdf);
      const p = await pdf.getPage(page);
      p.cleanup();
    }

    expect(loader).toHaveBeenCalledTimes(1);
    expect(mock.getPage).toHaveBeenCalledTimes(5);
    expect(mock.destroy).not.toHaveBeenCalled();

    await cache.release("doc-1");
    expect(mock.destroy).toHaveBeenCalledTimes(1);
    expect(cache.has("doc-1")).toBe(false);
  });

  it("deduplicates concurrent getDocument calls for the same docId", async () => {
    const mock = makeMockPdf(3);
    let resolveLoad!: (pdf: PDFDocumentProxy) => void;
    const loader = vi.fn(async () => ({
      promise: new Promise<PDFDocumentProxy>((resolve) => {
        resolveLoad = resolve;
      }),
    }));
    const cache = new PdfDocumentCache(loader);
    const file = new File([new Uint8Array([1])], "concurrent.pdf", { type: "application/pdf" });

    const p1 = cache.getDocument("doc-1", file);
    const p2 = cache.getDocument("doc-1", file);
    expect(p1).toBe(p2);
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoad(mock.pdf);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(mock.pdf);
    expect(r2).toBe(mock.pdf);

    await cache.releaseAll();
    expect(mock.destroy).toHaveBeenCalledTimes(1);
  });

  it("destroys the resolved PDFDocumentProxy if released while still loading", async () => {
    const mock = makeMockPdf(2);
    let resolveLoad!: (pdf: PDFDocumentProxy) => void;
    const handleDestroy = vi.fn(async () => {});
    const loader = vi.fn(async () => ({
      promise: new Promise<PDFDocumentProxy>((resolve) => {
        resolveLoad = resolve;
      }),
      destroy: handleDestroy,
    }));
    const cache = new PdfDocumentCache(loader);
    const file = new File([new Uint8Array([1])], "closing.pdf", { type: "application/pdf" });

    const pending = cache.getDocument("doc-closing", file);
    await Promise.resolve();
    await cache.release("doc-closing");
    expect(handleDestroy).toHaveBeenCalledTimes(1);

    resolveLoad(mock.pdf);
    await expect(pending).rejects.toThrow("Document was closed before loading completed.");
    expect(mock.destroy).toHaveBeenCalledTimes(1);
    expect(cache.has("doc-closing")).toBe(false);
  });

  it("enforces LIMITS.pages and destroys oversized PDFs", async () => {
    const mock = makeMockPdf(LIMITS.pages + 1);
    const loader = vi.fn(async () => ({ promise: Promise.resolve(mock.pdf) }));
    const cache = new PdfDocumentCache(loader);
    const file = new File([new Uint8Array([1])], "huge.pdf", { type: "application/pdf" });

    await expect(cache.getDocument("doc-huge", file)).rejects.toThrow(
      `This PDF exceeds ${LIMITS.pages} pages`
    );
    expect(mock.destroy).toHaveBeenCalledTimes(1);
    expect(cache.has("doc-huge")).toBe(false);
  });
});

describe("PreparedCanvasEntry cache reuse and cleanup", () => {
  it("reuses cached entry on unchanged rotation (blurBoost / notebookMode / Rescan) and misses on rotation change", () => {
    const cache = new Map<string, PreparedCanvasEntry>();
    const canvas0 = makeFakeCanvas(1200, 1600);
    storePreparedCanvasEntry(cache, "doc-1", 1, {
      canvas: canvas0,
      imageUrl: "blob:page-1-rot-0",
      w: 1200,
      h: 1600,
      pageCount: 3,
      rotation: 0,
      deskewAngle: 4.2,
      deskewed: true,
      toPage: [],
    });

    // Matching docId + pageNum + rotation -> cache hit (no PDF decode or deskew needed)
    const hit = getMatchingPreparedCanvas(cache, "doc-1", 1, 0);
    expect(hit).not.toBeNull();
    expect(hit?.canvas).toBe(canvas0);
    expect(hit?.deskewAngle).toBe(4.2);
    expect(hit?.deskewed).toBe(true);

    // Rotation changed via handleRotatePage -> cache miss
    expect(getMatchingPreparedCanvas(cache, "doc-1", 1, 90)).toBeNull();

    // Storing rotated canvas zeroes out replaced canvas dimensions
    const canvas90 = makeFakeCanvas(1600, 1200);
    storePreparedCanvasEntry(cache, "doc-1", 1, {
      canvas: canvas90,
      imageUrl: "blob:page-1-rot-90",
      w: 1600,
      h: 1200,
      pageCount: 3,
      rotation: 90,
      deskewAngle: 0,
      deskewed: false,
      toPage: [],
    });
    expect(canvas0.width).toBe(0);
    expect(canvas0.height).toBe(0);
    expect(getMatchingPreparedCanvas(cache, "doc-1", 1, 90)?.canvas).toBe(canvas90);
  });

  it("zeroes out and removes only the target document canvases on releasePreparedDocCanvases", () => {
    const cache = new Map<string, PreparedCanvasEntry>();
    const c1 = makeFakeCanvas(800, 1000);
    const c2 = makeFakeCanvas(800, 1000);
    const other = makeFakeCanvas(900, 1100);

    storePreparedCanvasEntry(cache, "doc-a", 1, {
      canvas: c1,
      imageUrl: "blob:a1",
      w: 800,
      h: 1000,
      pageCount: 2,
      rotation: 0,
      deskewAngle: 0,
      deskewed: true,
      toPage: [],
    });
    storePreparedCanvasEntry(cache, "doc-a", 2, {
      canvas: c2,
      imageUrl: "blob:a2",
      w: 800,
      h: 1000,
      pageCount: 2,
      rotation: 0,
      deskewAngle: 0,
      deskewed: true,
      toPage: [],
    });
    storePreparedCanvasEntry(cache, "doc-b", 1, {
      canvas: other,
      imageUrl: "blob:b1",
      w: 900,
      h: 1100,
      pageCount: 1,
      rotation: 0,
      deskewAngle: 0,
      deskewed: true,
      toPage: [],
    });

    releasePreparedDocCanvases(cache, "doc-a");
    expect(c1.width).toBe(0);
    expect(c2.width).toBe(0);
    expect(cache.has(preparedCanvasKey("doc-a", 1))).toBe(false);
    expect(cache.has(preparedCanvasKey("doc-a", 2))).toBe(false);
    expect(other.width).toBe(900);
    expect(cache.has(preparedCanvasKey("doc-b", 1))).toBe(true);

    releaseAllPreparedCanvases(cache);
    expect(other.width).toBe(0);
    expect(cache.size).toBe(0);
  });
});
