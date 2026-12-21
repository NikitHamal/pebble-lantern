import type { Affine } from "./affine";
import type { LayoutMode, LineResult, RunOptions, TableCellResult, TableResult } from "./ocr.worker";
import type { PageRotation } from "./pageRotation";

export type { LayoutMode, LineResult, RunOptions, TableCellResult, TableResult };

export interface PreparedPageResult {
  deskewAngle: number;
  width: number;
  height: number;
  rgba: ArrayBuffer;
  cropped?: boolean;
  coarseRotation?: PageRotation;
  /** From this image's pixels to those of the image that was sent. */
  toSource: Affine;
}

export interface RunCallbacks {
  onStatus: (text: string, downloadPct?: number | null, cached?: boolean) => void;
  onPrepared?: (prepared: PreparedPageResult) => void;
  onLine: (line: LineResult) => void;
  onLines?: (lines: LineResult[]) => void;
  onTable: (table: TableResult) => void;
  onDone: (
    lines: LineResult[],
    tables: TableResult[],
    plainText: string,
    totalMs: number,
    cached: boolean,
    droppedLines: LineResult[],
    proseText?: string
  ) => void;
  onError: (message: string) => void;
}

export interface OcrImageInput {
  rgba: ArrayBuffer;
  width: number;
  height: number;
  blurBoost?: boolean;
}

export class OcrClient {
  private worker: Worker | null = null;
  private jobCounter = 0;
  private activeJobId = 0;
  private activeCallbacks: RunCallbacks | null = null;
  private cacheListeners = new Set<(cached: boolean) => void>();
  private cachedState = false;

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data;
        if (msg.type === "cache-status") {
          this.cachedState = Boolean(msg.cached);
          this.cacheListeners.forEach((fn) => fn(this.cachedState));
          return;
        }
        if (msg.jobId !== this.activeJobId || !this.activeCallbacks) return;
        if (msg.type === "status") {
          if (msg.cached) {
            this.cachedState = true;
            this.cacheListeners.forEach((fn) => fn(true));
          }
          this.activeCallbacks.onStatus(msg.text, msg.downloadPct, msg.cached);
        } else if (msg.type === "prepared") {
          this.activeCallbacks.onPrepared?.({
            deskewAngle: msg.deskewAngle,
            width: msg.width,
            height: msg.height,
            rgba: msg.rgba,
            toSource: msg.toSource,
            ...(msg.cropped !== undefined ? { cropped: Boolean(msg.cropped) } : {}),
            ...(msg.coarseRotation !== undefined ? { coarseRotation: msg.coarseRotation } : {}),
          });
        } else if (msg.type === "line") {
          this.activeCallbacks.onLine(msg.line);
        } else if (msg.type === "lines") {
          if (this.activeCallbacks.onLines) {
            this.activeCallbacks.onLines(msg.lines);
          } else {
            for (const line of msg.lines as LineResult[]) {
              this.activeCallbacks.onLine(line);
            }
          }
        } else if (msg.type === "table") {
          this.activeCallbacks.onTable(msg.table);
        } else if (msg.type === "done") {
          this.cachedState = Boolean(msg.cached);
          this.cacheListeners.forEach((fn) => fn(this.cachedState));
          const cb = this.activeCallbacks;
          this.activeCallbacks = null;
          cb.onDone(
            msg.lines,
            msg.tables ?? [],
            msg.plainText ?? "",
            msg.totalMs,
            msg.cached,
            msg.droppedLines ?? [],
            msg.proseText
          );
        } else if (msg.type === "error") {
          const cb = this.activeCallbacks;
          this.activeCallbacks = null;
          cb.onError(msg.message);
        }
      };
      this.worker.onerror = (e) => {
        const cb = this.activeCallbacks;
        this.activeCallbacks = null;
        cb?.onError(e.message || "OCR worker encountered an error.");
      };
      this.worker.postMessage({
        type: "init",
        baseUrl: typeof document !== "undefined" ? document.baseURI : "",
      });
    }
    return this.worker;
  }

  subscribeCache(fn: (cached: boolean) => void): () => void {
    this.cacheListeners.add(fn);
    this.ensureWorker();
    fn(this.cachedState);
    return () => {
      this.cacheListeners.delete(fn);
    };
  }

  run(
    input: OcrImageInput,
    mode: LayoutMode,
    callbacks: RunCallbacks,
    options?: RunOptions
  ): number {
    const w = this.ensureWorker();
    const jobId = ++this.jobCounter;
    this.activeJobId = jobId;
    this.replaceCallbacks(callbacks);

    w.postMessage(
      {
        type: "run",
        jobId,
        baseUrl: typeof document !== "undefined" ? document.baseURI : "",
        rgba: input.rgba,
        width: input.width,
        height: input.height,
        blurBoost: Boolean(input.blurBoost),
        mode,
        options,
      },
      [input.rgba]
    );
    return jobId;
  }

  cancel() {
    if (this.worker && this.activeJobId) {
      this.worker.postMessage({ type: "cancel", jobId: this.activeJobId });
    }
    this.activeJobId = ++this.jobCounter;
    this.replaceCallbacks(null);
  }

  /** Ends the job in progress, so that whoever is waiting for it can carry on. */
  private replaceCallbacks(next: RunCallbacks | null) {
    const previous = this.activeCallbacks;
    this.activeCallbacks = next;
    previous?.onError("Reading was stopped.");
  }
}

export const ocrClient = new OcrClient();
