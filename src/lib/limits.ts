/** Bounds apply before expensive parsing, rendering, and inference. */
export const LIMITS = Object.freeze({
  fileBytes: 50 * 1024 * 1024,
  archiveBytes: 150 * 1024 * 1024,
  archiveEntries: 2000,
  xmlBytes: 10 * 1024 * 1024,
  blocks: 20_000,
  pages: 300,
  sourcePixels: 50_000_000,
  renderPixels: 4_000_000,
  renderSide: 2400,
  cells: 20_000,
  jobTimeoutMs: 180_000,
});

export function validateFile(file: Pick<File, "size">): void {
  if (!file.size) throw new Error("This file is empty. Choose another document.");
  if (file.size > LIMITS.fileBytes)
    throw new Error("This file exceeds 50 MB. Split it into smaller documents.");
}

export function boundedSize(
  width: number,
  height: number,
  maxSide = LIMITS.renderSide,
  maxPixels = LIMITS.renderPixels
) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    throw new Error("Invalid image dimensions.");
  const scale = Math.min(1, maxSide / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

export function throwIfAborted(signal?: AbortSignal) {
  signal?.throwIfAborted();
}

export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
