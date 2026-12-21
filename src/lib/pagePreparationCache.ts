import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Affine } from "./affine";
import { LIMITS } from "./limits";
import type { PageRotation } from "./preprocess";

export interface PdfLoadHandle {
  promise: Promise<PDFDocumentProxy>;
  destroy?: () => Promise<unknown> | void;
}

export type PdfDocumentLoader = (file: File) => Promise<PdfLoadHandle>;

let pdfWorkerConfigured = false;

async function defaultPdfLoader(file: File): Promise<PdfLoadHandle> {
  const pdfjs = await import("pdfjs-dist");
  if (!pdfWorkerConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();
    pdfWorkerConfigured = true;
  }
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({
    data: buf,
    isEvalSupported: false,
    maxImageSize: LIMITS.sourcePixels,
  });
  return {
    promise: loadingTask.promise,
    destroy: () => loadingTask.destroy(),
  };
}

interface PdfCacheEntry {
  promise: Promise<PDFDocumentProxy>;
  pdf: PDFDocumentProxy | null;
  destroyHandle?: () => Promise<unknown> | void;
  released: boolean;
}

/**
 * Caches one open PDFDocumentProxy per document ID.
 * Deduplicates concurrent opens for the same docId, validates LIMITS.pages once on open,
 * and destroys the PDFDocumentProxy only when explicitly released or on load failure.
 */
export class PdfDocumentCache {
  private readonly entries = new Map<string, PdfCacheEntry>();
  private readonly loader: PdfDocumentLoader;

  constructor(loader: PdfDocumentLoader = defaultPdfLoader) {
    this.loader = loader;
  }

  getDocument(docId: string, file: File): Promise<PDFDocumentProxy> {
    const existing = this.entries.get(docId);
    if (existing && !existing.released) {
      return existing.promise;
    }

    const entry: PdfCacheEntry = {
      promise: Promise.resolve(null as unknown as PDFDocumentProxy),
      pdf: null,
      released: false,
    };

    entry.promise = (async () => {
      let handle: PdfLoadHandle | null = null;
      let pdf: PDFDocumentProxy | null = null;
      try {
        handle = await this.loader(file);
        entry.destroyHandle = handle.destroy;
        if (entry.released) {
          await handle.destroy?.();
          throw new Error("Document was closed before loading completed.");
        }
        pdf = await handle.promise;
        if (entry.released) {
          await pdf.destroy().catch(() => {});
          throw new Error("Document was closed before loading completed.");
        }
        if (pdf.numPages > LIMITS.pages) {
          await pdf.destroy().catch(() => {});
          throw new Error(`This PDF exceeds ${LIMITS.pages} pages. Split it into smaller documents.`);
        }
        entry.pdf = pdf;
        return pdf;
      } catch (err) {
        if (this.entries.get(docId) === entry) {
          this.entries.delete(docId);
        }
        if (!pdf && handle?.destroy) {
          await Promise.resolve(handle.destroy()).catch(() => {});
        }
        throw err;
      }
    })();

    // Prevent unhandled rejections if a released document's load rejects after removal
    entry.promise.catch(() => {});
    this.entries.set(docId, entry);
    return entry.promise;
  }

  has(docId: string): boolean {
    const entry = this.entries.get(docId);
    return Boolean(entry && !entry.released);
  }

  async release(docId: string): Promise<void> {
    const entry = this.entries.get(docId);
    if (!entry) return;
    entry.released = true;
    this.entries.delete(docId);
    if (entry.pdf) {
      const pdf = entry.pdf;
      entry.pdf = null;
      await pdf.destroy().catch(() => {});
    } else if (entry.destroyHandle) {
      await Promise.resolve(entry.destroyHandle()).catch(() => {});
    }
  }

  async releaseAll(): Promise<void> {
    const ids = Array.from(this.entries.keys());
    await Promise.all(ids.map((id) => this.release(id)));
  }
}

export interface PreparedCanvasEntry {
  canvas: HTMLCanvasElement;
  imageUrl: string;
  w: number;
  h: number;
  pageCount: number;
  rotation: PageRotation;
  deskewAngle: number;
  deskewed: boolean;
  /** Steps from canvas pixels to fractions of the page in the file. */
  toPage: readonly Affine[];
}

export function preparedCanvasKey(docId: string, pageNum: number): string {
  return `${docId}:${pageNum}`;
}

export function getMatchingPreparedCanvas(
  cache: ReadonlyMap<string, PreparedCanvasEntry>,
  docId: string,
  pageNum: number,
  rotation: PageRotation
): PreparedCanvasEntry | null {
  const entry = cache.get(preparedCanvasKey(docId, pageNum));
  if (!entry) return null;
  if (entry.rotation !== rotation) return null;
  if (entry.canvas.width <= 0 || entry.canvas.height <= 0) return null;
  return entry;
}

export function storePreparedCanvasEntry(
  cache: Map<string, PreparedCanvasEntry>,
  docId: string,
  pageNum: number,
  entry: PreparedCanvasEntry
): void {
  const key = preparedCanvasKey(docId, pageNum);
  const prev = cache.get(key);
  if (prev && prev.canvas !== entry.canvas) {
    prev.canvas.width = 0;
    prev.canvas.height = 0;
  }
  cache.set(key, entry);
}

export function releasePreparedDocCanvases(
  cache: Map<string, PreparedCanvasEntry>,
  docId: string
): void {
  const prefix = `${docId}:`;
  for (const [key, entry] of cache.entries()) {
    if (key.startsWith(prefix)) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
      cache.delete(key);
    }
  }
}

export function evictOldestPreparedCanvases(
  cache: Map<string, PreparedCanvasEntry>,
  maxSize: number,
  preserveKey?: string
): number {
  const limit = Math.max(0, maxSize);
  let evicted = 0;
  while (cache.size > limit) {
    let oldestKey: string | undefined;
    for (const key of cache.keys()) {
      if (key !== preserveKey) {
        oldestKey = key;
        break;
      }
    }
    if (!oldestKey) break;
    const oldest = cache.get(oldestKey);
    if (oldest) {
      oldest.canvas.width = 0;
      oldest.canvas.height = 0;
    }
    cache.delete(oldestKey);
    evicted++;
  }
  return evicted;
}

export function releaseAllPreparedCanvases(cache: Map<string, PreparedCanvasEntry>): void {
  for (const entry of cache.values()) {
    entry.canvas.width = 0;
    entry.canvas.height = 0;
  }
  cache.clear();
}
