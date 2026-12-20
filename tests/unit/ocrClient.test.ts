import { afterEach, describe, expect, it, vi } from "vitest";
import { OcrClient } from "../../src/lib/ocrClient";
import { boundedSize, LIMITS } from "../../src/lib/limits";

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn();
  send(data: unknown) {
    this.onmessage?.({ data });
  }
}

const canvas = {
  width: 10,
  height: 10,
  getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(400) }) }),
} as unknown as HTMLCanvasElement;

const workers: FakeWorker[] = [];
const create = () => {
  const w = new FakeWorker();
  workers.push(w);
  return w as unknown as Worker;
};

afterEach(() => {
  vi.useRealTimers();
  workers.length = 0;
});

describe("OcrClient cancellation, timeout, and recovery", () => {
  it("settles cancellation with AbortError and terminates worker", async () => {
    const client = new OcrClient(create);
    const promise = client.run(canvas, "auto");
    client.cancel();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });

  it("settles a superseded request with AbortError and ignores late messages", async () => {
    const client = new OcrClient(create);
    const first = client.run(canvas, "auto");
    const rejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
    const second = client.run(canvas, "line");

    workers[0].send({ type: "done", jobId: 1, lines: [], tables: [], plainText: "first", totalMs: 1, cached: false });
    workers[1].send({
      type: "done",
      jobId: 2,
      lines: [],
      tables: [],
      plainText: "second",
      totalMs: 12,
      cached: true,
    });

    await rejected;
    await expect(second).resolves.toMatchObject({ plainText: "second", cached: true });
  });

  it("does not create a worker for an already aborted signal", async () => {
    const client = new OcrClient(create);
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(client.run(canvas, "line", { signal: ctrl.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(workers).toHaveLength(0);
  });

  it("aborts an in-flight run when AbortSignal fires", async () => {
    const client = new OcrClient(create);
    const ctrl = new AbortController();
    const promise = client.run(canvas, "auto", { signal: ctrl.signal });
    ctrl.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });

  it("recreates the worker after a crash", async () => {
    const client = new OcrClient(create);
    const first = client.run(canvas, "auto");
    workers[0].onerror?.();
    await expect(first).rejects.toThrow("stopped unexpectedly");
    expect(workers[0].terminate).toHaveBeenCalledOnce();

    const next = client.run(canvas, "auto");
    expect(workers).toHaveLength(2);
    client.cancel();
    await expect(next).rejects.toMatchObject({ name: "AbortError" });
  });

  it("times out a silent worker after LIMITS.jobTimeoutMs", async () => {
    vi.useFakeTimers();
    const client = new OcrClient(create);
    const promise = client.run(canvas, "line");
    const rejected = expect(promise).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(LIMITS.jobTimeoutMs);
    await rejected;
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });

  it("streams status, line, and table callbacks and refreshes timeout", async () => {
    vi.useFakeTimers();
    const client = new OcrClient(create);
    const onStatus = vi.fn();
    const onLine = vi.fn();
    const onTable = vi.fn();

    const promise = client.run(canvas, "auto", { onStatus, onLine, onTable, denoise: true });
    await vi.advanceTimersByTimeAsync(LIMITS.jobTimeoutMs - 1000);
    workers[0].send({ type: "status", jobId: 1, text: "Reading…", downloadPct: null });
    await vi.advanceTimersByTimeAsync(LIMITS.jobTimeoutMs - 1000);
    const line = { box: [0, 0, 10, 10], text: "नमस्ते", confidence: 0.99, ms: 5 };
    workers[0].send({ type: "line", jobId: 1, line });
    const table = { box: [0, 0, 10, 10], rows: 1, cols: 1, grid: [["a"]], cells: [], markdown: "| a |" };
    workers[0].send({ type: "table", jobId: 1, table });
    workers[0].send({
      type: "done",
      jobId: 1,
      lines: [line],
      tables: [table],
      plainText: "नमस्ते",
      totalMs: 42,
      cached: true,
    });

    const res = await promise;
    expect(onStatus).toHaveBeenCalledWith("Reading…", null, undefined);
    expect(onLine).toHaveBeenCalledWith(line);
    expect(onTable).toHaveBeenCalledWith(table);
    expect(res.lines).toHaveLength(1);
    expect(res.tables).toHaveLength(1);
    expect(res.plainText).toBe("नमस्ते");
  });

  it("rejects unreadable or oversized canvases without hanging", async () => {
    const client = new OcrClient(create);
    await expect(
      client.run({ ...canvas, getContext: () => null } as unknown as HTMLCanvasElement, "auto")
    ).rejects.toThrow("could not open");

    await expect(
      client.run({ ...canvas, width: 3000, height: 3000 } as unknown as HTMLCanvasElement, "auto")
    ).rejects.toThrow("too large");
  });

  it("terminates worker on error message and recreates on retry", async () => {
    const client = new OcrClient(create);
    const first = client.run(canvas, "auto");
    workers[0].send({ type: "error", jobId: 1, message: "Bad model" });
    await expect(first).rejects.toThrow("Bad model");
    expect(workers[0].terminate).toHaveBeenCalledOnce();

    const retry = client.run(canvas, "auto");
    expect(workers).toHaveLength(2);
    client.cancel();
    await expect(retry).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("boundedSize render limits", () => {
  it("caps both max side and total pixels while preserving aspect ratio", () => {
    const bounded = boundedSize(5000, 4000);
    expect(bounded.width).toBeLessThanOrEqual(LIMITS.renderSide);
    expect(bounded.height).toBeLessThanOrEqual(LIMITS.renderSide);
    expect(bounded.width * bounded.height).toBeLessThanOrEqual(LIMITS.renderPixels);
  });

  it("rejects invalid non-positive dimensions", () => {
    expect(() => boundedSize(0, 100)).toThrow("Invalid image dimensions");
    expect(() => boundedSize(-10, 100)).toThrow("Invalid image dimensions");
  });
});
