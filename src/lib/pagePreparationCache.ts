import type { Affine } from "./affine";
import type { PageRotation } from "./preprocess";

export {
  DEFAULT_MAX_CACHED_PDF_DOCUMENTS,
  PdfDocumentCache,
  type PdfDocumentLoader,
  type PdfLoadHandle,
} from "./pdfDocumentCache";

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
