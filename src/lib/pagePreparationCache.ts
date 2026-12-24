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
  file: File;
  owners: Set<string>;
  promise: Promise<PDFDocumentProxy>;
  pdf: PDFDocumentProxy | null;
  destroyHandle?: () => Promise<unknown> | void;
  released: boolean;
}

const CLOSED_ERROR = "Document was closed before loading completed.";

function findEntryByDoc(entries: Map<File, PdfCacheEntry>, docId: string): PdfCacheEntry | undefined {
  for (const entry of entries.values()) {
    if (!entry.released && entry.owners.has(docId)) return entry;
  }
  return undefined;
}

async function destroyCacheEntry(entries: Map<File, PdfCacheEntry>, entry: PdfCacheEntry): Promise<void> {
  entry.released = true;
  entry.owners.clear();
  if (entries.get(entry.file) === entry) entries.delete(entry.file);
  if (entry.pdf) {
    const pdf = entry.pdf;
    entry.pdf = null;
    await pdf.destroy().catch(() => {});
  } else if (entry.destroyHandle) {
    const destroy = entry.destroyHandle;
    entry.destroyHandle = undefined;
    await Promise.resolve(destroy()).catch(() => {});
  }
}

/**
 * Caches one open PDFDocumentProxy per File object identity, reference-counted by docId.
 * Deduplicates opens across docIds sharing the same File, validates LIMITS.pages once on open,
 * and destroys the PDFDocumentProxy only when the last owning docId releases or on load failure.
 */
export class PdfDocumentCache {
  private readonly entries = new Map<File, PdfCacheEntry>();
  private readonly loader: PdfDocumentLoader;

  constructor(loader: PdfDocumentLoader = defaultPdfLoader) {
    this.loader = loader;
  }

  getDocument(docId: string, file: File): Promise<PDFDocumentProxy> {
    const existing = this.entries.get(file);
    if (existing) {
      existing.owners.add(docId);
      return existing.promise;
    }

    const entry: PdfCacheEntry = {
      file,
      owners: new Set([docId]),
      promise: undefined as unknown as Promise<PDFDocumentProxy>,
      pdf: null,
      released: false,
    };

    entry.promise = (async () => {
      try {
        const handle = await this.loader(file);
        entry.destroyHandle = handle.destroy;
        if (entry.released) throw new Error(CLOSED_ERROR);
        const pdf = await handle.promise;
        entry.destroyHandle = undefined;
        if (entry.released || pdf.numPages > LIMITS.pages) {
          await pdf.destroy().catch(() => {});
          throw new Error(
            entry.released
              ? CLOSED_ERROR
              : `This PDF exceeds ${LIMITS.pages} pages. Split it into smaller documents.`
          );
        }
        entry.pdf = pdf;
        return pdf;
      } catch (err) {
        await destroyCacheEntry(this.entries, entry);
        throw err;
      }
    })();

    // Prevent unhandled rejections if a released document's load rejects after removal
    entry.promise.catch(() => {});
    this.entries.set(file, entry);
    return entry.promise;
  }

  /** Attaches additional docIds to an active cached File entry before an existing owner releases it. */
  retain(file: File, docIds: Iterable<string>): boolean {
    const entry = this.entries.get(file);
    if (!entry) return false;
    for (const id of docIds) entry.owners.add(id);
    return true;
  }

  has(docId: string): boolean {
    return Boolean(findEntryByDoc(this.entries, docId));
  }

  async release(docId: string): Promise<void> {
    const entry = findEntryByDoc(this.entries, docId);
    if (!entry) return;
    entry.owners.delete(docId);
    if (entry.owners.size === 0) await destroyCacheEntry(this.entries, entry);
  }

  async releaseAll(): Promise<void> {
    await Promise.all(Array.from(this.entries.values(), (entry) => destroyCacheEntry(this.entries, entry)));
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
