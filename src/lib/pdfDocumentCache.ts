import type { PDFDocumentProxy } from "pdfjs-dist";
import { LIMITS } from "./limits";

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

export const DEFAULT_MAX_CACHED_PDF_DOCUMENTS = 12;

interface PdfFileEntry {
  file: File;
  promise: Promise<PDFDocumentProxy>;
  pdf: PDFDocumentProxy | null;
  destroyHandle?: () => Promise<unknown> | void;
  refs: Set<string>;
  released: boolean;
  inFlight: boolean;
}

/**
 * Caches one open PDFDocumentProxy per File object identity with per-docId reference tracking
 * and bounded LRU eviction. Deduplicates concurrent opens for the same File, validates
 * LIMITS.pages once on open, and destroys the PDFDocumentProxy only when its last referencing
 * docId calls release, on releaseAll, on load failure, or when LRU evicts an idle entry.
 */
export class PdfDocumentCache {
  private readonly fileEntries = new Map<File, PdfFileEntry>();
  private readonly docToFile = new Map<string, File>();
  private readonly loader: PdfDocumentLoader;
  private readonly maxEntries: number;

  constructor(
    loader: PdfDocumentLoader = defaultPdfLoader,
    maxEntries = DEFAULT_MAX_CACHED_PDF_DOCUMENTS
  ) {
    this.loader = loader;
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  private attach(docId: string, entry: PdfFileEntry): void {
    entry.refs.add(docId);
    this.docToFile.set(docId, entry.file);
    this.fileEntries.delete(entry.file);
    this.fileEntries.set(entry.file, entry);
  }

  private dropEntry(entry: PdfFileEntry): void {
    if (this.fileEntries.get(entry.file) === entry) {
      this.fileEntries.delete(entry.file);
    }
    for (const id of entry.refs) {
      if (this.docToFile.get(id) === entry.file) {
        this.docToFile.delete(id);
      }
    }
    entry.refs.clear();
  }

  private destroyEntry(entry: PdfFileEntry): Promise<void> {
    const pdf = entry.pdf;
    if (pdf) {
      entry.pdf = null;
      return pdf.destroy().then(() => undefined, () => undefined);
    }
    const destroy = entry.destroyHandle;
    if (destroy) {
      entry.destroyHandle = undefined;
      return Promise.resolve(destroy()).then(() => undefined, () => undefined);
    }
    return Promise.resolve();
  }

  private evictIdle(preserve?: File): void {
    while (this.fileEntries.size > this.maxEntries) {
      let oldest: PdfFileEntry | undefined;
      for (const entry of this.fileEntries.values()) {
        if (entry.file !== preserve && !entry.inFlight) {
          oldest = entry;
          break;
        }
      }
      if (!oldest) break;
      oldest.released = true;
      this.dropEntry(oldest);
      void this.destroyEntry(oldest);
    }
  }

  /** Associates another docId with an already-cached File without opening a new PDF. */
  retain(docId: string, file: File): boolean {
    const prev = this.docToFile.get(docId);
    if (prev && prev !== file) void this.release(docId);
    const existing = this.fileEntries.get(file);
    if (!existing || existing.released) return false;
    this.attach(docId, existing);
    return true;
  }

  getDocument(docId: string, file: File): Promise<PDFDocumentProxy> {
    if (this.retain(docId, file)) {
      return this.fileEntries.get(file)!.promise;
    }

    const entry: PdfFileEntry = {
      file,
      promise: Promise.resolve(null as unknown as PDFDocumentProxy),
      pdf: null,
      refs: new Set([docId]),
      released: false,
      inFlight: true,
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
        entry.inFlight = false;
        this.evictIdle(file);
        return pdf;
      } catch (err) {
        entry.inFlight = false;
        this.dropEntry(entry);
        if (!pdf && handle?.destroy) {
          await Promise.resolve(handle.destroy()).catch(() => {});
        }
        throw err;
      }
    })();

    // Prevent unhandled rejections if a released document's load rejects after removal
    entry.promise.catch(() => {});
    this.attach(docId, entry);
    this.evictIdle(file);
    return entry.promise;
  }

  has(docId: string): boolean {
    const file = this.docToFile.get(docId);
    const entry = file ? this.fileEntries.get(file) : undefined;
    return Boolean(entry && !entry.released && entry.refs.has(docId));
  }

  async release(docId: string): Promise<void> {
    const file = this.docToFile.get(docId);
    if (!file) return;
    this.docToFile.delete(docId);
    const entry = this.fileEntries.get(file);
    if (!entry) return;
    entry.refs.delete(docId);
    if (entry.refs.size > 0) return;
    entry.released = true;
    this.fileEntries.delete(file);
    await this.destroyEntry(entry);
  }

  async releaseAll(): Promise<void> {
    const entries = Array.from(this.fileEntries.values());
    this.fileEntries.clear();
    this.docToFile.clear();
    await Promise.all(
      entries.map((entry) => {
        entry.released = true;
        entry.refs.clear();
        return this.destroyEntry(entry);
      })
    );
  }
}
