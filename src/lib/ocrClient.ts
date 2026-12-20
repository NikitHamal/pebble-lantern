import { LIMITS } from "./limits";
import type { LayoutMode, LineResult, RunOptions, TableCellResult, TableResult } from "./ocr.worker";

export type { LayoutMode, LineResult, RunOptions, TableCellResult, TableResult };

export interface OcrResult {
  lines: LineResult[];
  tables: TableResult[];
  plainText: string;
  totalMs: number;
  cached: boolean;
}

export interface ClientRunOptions extends RunOptions {
  signal?: AbortSignal;
  onStatus?: (text: string, downloadPct?: number | null, cached?: boolean) => void;
  onLine?: (line: LineResult) => void;
  onTable?: (table: TableResult) => void;
}

/** One active request, one terminal outcome. Cancellation terminates inference immediately. */
export class OcrClient {
  private worker: Worker | null = null;
  private jobCounter = 0;
  private active: {
    id: number;
    resolve: (result: OcrResult) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
    onStatus?: ClientRunOptions["onStatus"];
    onLine?: ClientRunOptions["onLine"];
    onTable?: ClientRunOptions["onTable"];
    refresh: () => void;
  } | null = null;
  private cacheListeners = new Set<(cached: boolean) => void>();
  private cachedState = false;

  constructor(
    private createWorker = () => new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" })
  ) {}

  private setCached(value: boolean) {
    this.cachedState = value;
    this.cacheListeners.forEach((fn) => fn(value));
  }

  private resetWorker() {
    this.worker?.terminate();
    this.worker = null;
  }

  private finish(error?: Error, result?: OcrResult) {
    const active = this.active;
    this.active = null;
    active?.cleanup();
    if (error) active?.reject(error);
    else if (result) active?.resolve(result);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    this.worker = worker;
    worker.onmessage = (ev: MessageEvent) => {
      if (worker !== this.worker) return;
      const msg = ev.data;
      if (msg.type === "cache-status") {
        this.setCached(Boolean(msg.cached));
        return;
      }
      if (!this.active || msg.jobId !== this.active.id) return;
      this.active.refresh();
      if (msg.type === "status") {
        if (msg.cached !== undefined) this.setCached(Boolean(msg.cached));
        this.active.onStatus?.(msg.text, msg.downloadPct, msg.cached);
      } else if (msg.type === "line") {
        this.active.onLine?.(msg.line);
      } else if (msg.type === "table") {
        this.active.onTable?.(msg.table);
      } else if (msg.type === "done") {
        this.setCached(Boolean(msg.cached));
        this.finish(undefined, {
          lines: msg.lines ?? [],
          tables: msg.tables ?? [],
          plainText: msg.plainText ?? "",
          totalMs: msg.totalMs ?? 0,
          cached: Boolean(msg.cached),
        });
      } else if (msg.type === "error") {
        this.resetWorker();
        this.finish(new Error(msg.message || "OCR worker encountered an error."));
      }
    };
    const fail = () => {
      if (worker !== this.worker) return;
      this.resetWorker();
      this.finish(new Error("The OCR worker stopped unexpectedly. Your document is still here; try again."));
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage({ type: "init", baseUrl: document.baseURI });
    return worker;
  }

  subscribeCache(fn: (cached: boolean) => void): () => void {
    this.cacheListeners.add(fn);
    fn(this.cachedState);
    return () => {
      this.cacheListeners.delete(fn);
    };
  }

  run(canvas: HTMLCanvasElement, mode: LayoutMode, options: ClientRunOptions = {}): Promise<OcrResult> {
    if (options.signal?.aborted) {
      return Promise.reject(options.signal.reason ?? new DOMException("Cancelled", "AbortError"));
    }
    this.cancel();
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const abort = () => this.cancel();
      const refresh = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          this.resetWorker();
          this.finish(new Error("OCR timed out. Try a smaller crop or another layout mode."));
        }, LIMITS.jobTimeoutMs);
      };
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
      };
      const id = ++this.jobCounter;
      this.active = {
        id,
        resolve,
        reject,
        cleanup,
        onStatus: options.onStatus,
        onLine: options.onLine,
        onTable: options.onTable,
        refresh,
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      refresh();
      try {
        if (!canvas.width || !canvas.height || canvas.width * canvas.height > LIMITS.renderPixels) {
          throw new Error("Page is too large to process. Crop it or choose a smaller image.");
        }
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("Your browser could not open this image.");
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const rgba = imgData.data.buffer as ArrayBuffer;
        const workerOptions: RunOptions = {
          denoise: options.denoise,
          suppressRed: options.suppressRed,
          deskew: options.deskew,
        };
        this.ensureWorker().postMessage(
          {
            type: "run",
            jobId: id,
            baseUrl: document.baseURI,
            rgba,
            width: canvas.width,
            height: canvas.height,
            mode,
            options: workerOptions,
          },
          [rgba]
        );
      } catch (error) {
        this.resetWorker();
        this.finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  cancel() {
    if (!this.active) return;
    this.resetWorker();
    this.finish(new DOMException("Cancelled", "AbortError"));
  }
}

export const ocrClient = new OcrClient();
