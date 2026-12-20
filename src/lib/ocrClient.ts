import type { LayoutMode, LineResult, RunOptions, TableCellResult, TableResult } from "./ocr.worker";

export type { LayoutMode, LineResult, RunOptions, TableCellResult, TableResult };

export interface RunCallbacks {
  onStatus: (text: string, downloadPct?: number | null, cached?: boolean) => void;
  onLine: (line: LineResult) => void;
  onTable: (table: TableResult) => void;
  onDone: (
    lines: LineResult[],
    tables: TableResult[],
    plainText: string,
    totalMs: number,
    cached: boolean,
    droppedLines: LineResult[]
  ) => void;
  onError: (message: string) => void;
}

class OcrClient {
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
        } else if (msg.type === "line") {
          this.activeCallbacks.onLine(msg.line);
        } else if (msg.type === "table") {
          this.activeCallbacks.onTable(msg.table);
        } else if (msg.type === "done") {
          this.cachedState = Boolean(msg.cached);
          this.cacheListeners.forEach((fn) => fn(this.cachedState));
          const cb = this.activeCallbacks;
          this.activeCallbacks = null;
          cb.onDone(msg.lines, msg.tables ?? [], msg.plainText ?? "", msg.totalMs, msg.cached, msg.droppedLines ?? []);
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
      this.worker.postMessage({ type: "init", baseUrl: document.baseURI });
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

  run(canvas: HTMLCanvasElement, mode: LayoutMode, callbacks: RunCallbacks, options?: RunOptions): number {
    const w = this.ensureWorker();
    const jobId = ++this.jobCounter;
    this.activeJobId = jobId;
    this.activeCallbacks = callbacks;

    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const buf = imgData.data.buffer.slice(0);
    w.postMessage(
      {
        type: "run",
        jobId,
        baseUrl: document.baseURI,
        rgba: buf,
        width: canvas.width,
        height: canvas.height,
        mode,
        options,
      },
      [buf]
    );
    return jobId;
  }

  cancel() {
    if (this.worker && this.activeJobId) {
      this.worker.postMessage({ type: "cancel", jobId: this.activeJobId });
    }
    this.activeJobId = ++this.jobCounter;
    this.activeCallbacks = null;
  }
}

export const ocrClient = new OcrClient();
