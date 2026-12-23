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

  it("shares one PDFDocumentProxy per File across N split documents and destroys only after all release", async () => {
    const mock = makeMockPdf(4);
    const loader = vi.fn(async () => ({ promise: Promise.resolve(mock.pdf) }));
    const cache = new PdfDocumentCache(loader);
    const sharedFile = new File([new Uint8Array([1, 2, 3, 4])], "multi-person.pdf", {
      type: "application/pdf",
    });

    const origPdf = await cache.getDocument("doc-orig", sharedFile);
    expect(origPdf).toBe(mock.pdf);
    expect(loader).toHaveBeenCalledTimes(1);

    // Split into 3 person documents sharing the same File before releasing the original
    expect(cache.retain("person-1", sharedFile)).toBe(true);
    expect(cache.retain("person-2", sharedFile)).toBe(true);
    expect(cache.retain("person-3", sharedFile)).toBe(true);

    await cache.release("doc-orig");
    expect(cache.has("doc-orig")).toBe(false);
    expect(cache.has("person-1")).toBe(true);
    expect(cache.has("person-2")).toBe(true);
    expect(cache.has("person-3")).toBe(true);
    expect(mock.destroy).not.toHaveBeenCalled();

    // Person documents fetching the shared PDF reuse the same proxy without calling loader again
    const [p1, p2, p3] = await Promise.all([
      cache.getDocument("person-1", sharedFile),
      cache.getDocument("person-2", sharedFile),
      cache.getDocument("person-3", sharedFile),
    ]);
    expect(p1).toBe(mock.pdf);
    expect(p2).toBe(mock.pdf);
    expect(p3).toBe(mock.pdf);
    expect(loader).toHaveBeenCalledTimes(1);

    await cache.release("person-1");
    await cache.release("person-2");
    expect(mock.destroy).not.toHaveBeenCalled();
    expect(cache.has("person-3")).toBe(true);

    await cache.release("person-3");
    expect(mock.destroy).toHaveBeenCalledTimes(1);
    expect(cache.has("person-3")).toBe(false);
  });

  it("keeps an in-flight load alive when one referencing docId releases while another still awaits it", async () => {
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
    const sharedFile = new File([new Uint8Array([9])], "shared-inflight.pdf", {
      type: "application/pdf",
    });

    const p1 = cache.getDocument("doc-a", sharedFile);
    const p2 = cache.getDocument("doc-b", sharedFile);
    expect(p1).toBe(p2);
    expect(loader).toHaveBeenCalledTimes(1);

    await cache.release("doc-a");
    expect(handleDestroy).not.toHaveBeenCalled();
    expect(cache.has("doc-a")).toBe(false);
    expect(cache.has("doc-b")).toBe(true);

    resolveLoad(mock.pdf);
    expect(await p2).toBe(mock.pdf);
    expect(mock.destroy).not.toHaveBeenCalled();

    await cache.release("doc-b");
    expect(mock.destroy).toHaveBeenCalledTimes(1);
  });

  it("evicts the least-recently-used idle PDFDocumentProxy when exceeding maxEntries", async () => {
    const mocks = [makeMockPdf(2), makeMockPdf(2), makeMockPdf(2)];
    let idx = 0;
    const loader = vi.fn(async () => ({ promise: Promise.resolve(mocks[idx++].pdf) }));
    const cache = new PdfDocumentCache(loader, 2);

    const file1 = new File([new Uint8Array([1])], "one.pdf", { type: "application/pdf" });
    const file2 = new File([new Uint8Array([2])], "two.pdf", { type: "application/pdf" });
    const file3 = new File([new Uint8Array([3])], "three.pdf", { type: "application/pdf" });

    await cache.getDocument("doc-1", file1);
    await cache.getDocument("doc-2", file2);
    // Touch file1 so file2 becomes the least-recently-used entry
    await cache.getDocument("doc-1", file1);

    await cache.getDocument("doc-3", file3);

    expect(mocks[1].destroy).toHaveBeenCalledTimes(1);
    expect(mocks[0].destroy).not.toHaveBeenCalled();
    expect(mocks[2].destroy).not.toHaveBeenCalled();
    expect(cache.has("doc-2")).toBe(false);
    expect(cache.has("doc-1")).toBe(true);
    expect(cache.has("doc-3")).toBe(true);

    await cache.releaseAll();
    expect(mocks[0].destroy).toHaveBeenCalledTimes(1);
    expect(mocks[2].destroy).toHaveBeenCalledTimes(1);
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
