import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CHARSET_JSON = JSON.stringify({
  chars: "abc",
  geometry: { height: 64, wstretch: 1, wmax: 896 },
});
const CHARSET_BYTES = new TextEncoder().encode(CHARSET_JSON);
const DEFAULT_MODEL_BYTES = new Uint8Array([1]);
const DEFAULT_DET_BYTES = new Uint8Array([2]);

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeManifest(modelBytes: Uint8Array, detBytes: Uint8Array) {
  return {
    release: "test",
    assets: [
      {
        name: "glyph-core.int8.onnx",
        url: "https://example.test/models/glyph-core.int8.onnx",
        bytes: modelBytes.byteLength,
        sha256: sha256Hex(modelBytes),
      },
      {
        name: "charset.json",
        url: "https://example.test/models/charset.json",
        bytes: CHARSET_BYTES.byteLength,
        sha256: sha256Hex(CHARSET_BYTES),
      },
      {
        name: "det.onnx",
        url: "https://example.test/models/det.onnx",
        bytes: detBytes.byteLength,
        sha256: sha256Hex(detBytes),
      },
    ],
  };
}

const testManifest = makeManifest(DEFAULT_MODEL_BYTES, DEFAULT_DET_BYTES);

function setTestManifest(modelBytes: Uint8Array, detBytes: Uint8Array) {
  const next = makeManifest(modelBytes, detBytes);
  testManifest.assets = next.assets;
}

vi.mock("../../../models.lock.json", () => ({
  default: testManifest,
}));

type CreateSessionHandler = (buffer: ArrayBuffer, options?: unknown) => Promise<unknown>;
let createSessionImpl: CreateSessionHandler;

vi.mock("onnxruntime-web/wasm", () => ({
  env: { wasm: { wasmPaths: "", numThreads: 1, simd: false } },
  Tensor: class FakeTensor {
    constructor(
      public type: string,
      public data: Float32Array,
      public dims: number[]
    ) {}
  },
  InferenceSession: {
    create: (buffer: ArrayBuffer, options?: unknown) => createSessionImpl(buffer, options),
  },
}));

function makeFakeRecSession(onRun?: () => void) {
  return {
    inputNames: ["input"],
    outputNames: ["output"],
    run: vi.fn(async () => {
      onRun?.();
      const data = new Float32Array([-5, 5, -5, -5, 5, -5, -5, -5]);
      return { output: { dims: [1, 2, 4], data } };
    }),
  };
}

function makeFakeDetSession(onRun?: () => void) {
  return {
    inputNames: ["x"],
    outputNames: ["prob"],
    run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
      onRun?.();
      const [, , nh, nw] = feeds.x.dims;
      const prob = new Float32Array(nh * nw);
      for (let y = Math.floor(nh * 0.3); y < Math.floor(nh * 0.5); y++) {
        for (let x = Math.floor(nw * 0.2); x < Math.floor(nw * 0.8); x++) {
          prob[y * nw + x] = 0.9;
        }
      }
      return { prob: { dims: [1, 1, nh, nw], data: prob } };
    }),
  };
}

function makePageRgba(width: number, height: number): ArrayBuffer {
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);
  const y0 = Math.floor(height * 0.35);
  const y1 = Math.min(height, y0 + Math.max(12, Math.floor(height * 0.15)));
  const x0 = Math.floor(width * 0.15);
  const x1 = Math.floor(width * 0.85);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 20;
      rgba[idx + 1] = 20;
      rgba[idx + 2] = 20;
    }
  }
  return rgba.buffer;
}

function makeFakeCaches(initial: Record<string, Response> = {}) {
  const store = new Map<string, Response>();
  for (const [url, res] of Object.entries(initial)) {
    store.set(url, res);
  }
  const cache = {
    match: vi.fn(async (url: string) => {
      const hit = store.get(url);
      return hit ? hit.clone() : undefined;
    }),
    put: vi.fn(async (url: string, res: Response) => {
      store.set(url, res.clone());
    }),
    delete: vi.fn(async (url: string) => store.delete(url)),
  };
  return {
    store,
    cache,
    cachesApi: { open: vi.fn(async () => cache) },
  };
}

async function loadWorker() {
  vi.resetModules();
  const posted: Array<Record<string, unknown>> = [];
  const fakeSelf: Record<string, unknown> = {
    crossOriginIsolated: false,
    postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
    onmessage: null,
  };
  vi.stubGlobal("self", fakeSelf);
  await import("../ocr.worker");
  const dispatch = async (msg: Record<string, unknown>) => {
    const handler = fakeSelf.onmessage as ((ev: { data: Record<string, unknown> }) => Promise<void>) | null;
    if (!handler) throw new Error("Worker onmessage handler not registered");
    await handler({ data: msg });
  };
  return { posted, dispatch };
}

beforeEach(() => {
  setTestManifest(DEFAULT_MODEL_BYTES, DEFAULT_DET_BYTES);
  createSessionImpl = async () => makeFakeRecSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("pebble-lantern ocr.worker overlapped model loading", () => {
  it("overlaps det.onnx fetch and detectBoxes with getModel on cold-start auto runs", async () => {
    const events: string[] = [];
    let releaseModelFetch!: () => void;
    let modelFetchReleased = false;
    const modelFetchGate = new Promise<void>((resolve) => {
      releaseModelFetch = () => {
        if (modelFetchReleased) return;
        modelFetchReleased = true;
        resolve();
      };
    });
    // Safety valve so a serial regression fails assertions instead of hanging until test timeout.
    const fallbackTimer = setTimeout(releaseModelFetch, 1000);

    try {
      const detSession = makeFakeDetSession(() => {
        events.push("detectBoxes:start");
        // Release the recognition model fetch only after detectBoxes has already started,
        // proving det.onnx fetch, detector session creation, and detectBoxes all overlap getModel.
        releaseModelFetch();
      });
      const recSession = makeFakeRecSession();

      const { cachesApi } = makeFakeCaches();
      vi.stubGlobal("caches", cachesApi);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("det.onnx")) {
            events.push("det:fetch-start");
            return new Response(new Uint8Array([2]));
          }
          if (url.endsWith("glyph-core.int8.onnx")) {
            events.push("model:fetch-start");
            await modelFetchGate;
            return new Response(new Uint8Array([1]));
          }
          return new Response(CHARSET_JSON);
        })
      );

      createSessionImpl = async (buffer) => {
        const tag = new Uint8Array(buffer)[0];
        if (tag === 2) {
          events.push("det:session-ready");
          return detSession;
        }
        events.push("model:session-ready");
        return recSession;
      };

      const { posted, dispatch } = await loadWorker();
      await dispatch({
        type: "run",
        jobId: 1,
        baseUrl: "https://example.test/",
        rgba: makePageRgba(64, 64),
        width: 64,
        height: 64,
        mode: "auto",
        options: { deskew: false, denoise: false },
      });

      const modelFetchIdx = events.indexOf("model:fetch-start");
      const detFetchIdx = events.indexOf("det:fetch-start");
      const detSessionIdx = events.indexOf("det:session-ready");
      const detectBoxesIdx = events.indexOf("detectBoxes:start");
      const modelSessionIdx = events.indexOf("model:session-ready");

      expect(modelFetchIdx).toBeGreaterThanOrEqual(0);
      expect(detFetchIdx).toBeGreaterThanOrEqual(0);
      expect(detSessionIdx).toBeGreaterThan(detFetchIdx);
      expect(detectBoxesIdx).toBeGreaterThan(detSessionIdx);
      expect(modelSessionIdx).toBeGreaterThan(detectBoxesIdx);

      const done = posted.find((m) => m.type === "done");
      expect(done).toBeDefined();
      expect(done?.cached).toBe(true);
    } finally {
      clearTimeout(fallbackTimer);
    }
  });

  it("does not fetch det.onnx in line mode", async () => {
    const fetchedUrls: string[] = [];
    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetchedUrls.push(url);
        if (url.endsWith("charset.json")) return new Response(CHARSET_JSON);
        return new Response(new Uint8Array([1]));
      })
    );
    createSessionImpl = async () => makeFakeRecSession();

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: makePageRgba(120, 40),
      width: 120,
      height: 40,
      mode: "line",
    });

    expect(fetchedUrls.some((u) => u.endsWith("det.onnx"))).toBe(false);
    expect(posted.some((m) => m.type === "done")).toBe(true);
  });

  it("reports checkCached as false when det.onnx is missing and true only when all three files are cached", async () => {
    const base = "https://example.test/";
    const modelSha = sha256Hex(DEFAULT_MODEL_BYTES);
    const charsetSha = sha256Hex(CHARSET_BYTES);
    const detSha = sha256Hex(DEFAULT_DET_BYTES);
    const { cachesApi, store } = makeFakeCaches({
      [base + "models/glyph-core.int8.onnx"]: new Response(DEFAULT_MODEL_BYTES, {
        headers: { "X-Glyph-SHA256": modelSha },
      }),
      [base + "models/charset.json"]: new Response(CHARSET_BYTES, {
        headers: { "X-Glyph-SHA256": charsetSha },
      }),
    });
    vi.stubGlobal("caches", cachesApi);

    const { posted, dispatch } = await loadWorker();
    await dispatch({ type: "init", baseUrl: base });
    expect(posted[0]).toEqual({ type: "cache-status", cached: false });

    store.set(
      base + "models/det.onnx",
      new Response(DEFAULT_DET_BYTES, { headers: { "X-Glyph-SHA256": detSha } })
    );
    await dispatch({ type: "init", baseUrl: base });
    expect(posted[1]).toEqual({ type: "cache-status", cached: true });
  });

  it("emits monotonic combined downloadPct across concurrent streamed fetches", async () => {
    const streamModel = new Uint8Array(1000);
    streamModel[0] = 1;
    const streamDet = new Uint8Array(500);
    streamDet[0] = 2;
    setTestManifest(streamModel, streamDet);

    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);

    const makeStreamResponse = (payload: Uint8Array, chunkDelays: number[], chunkSizes: number[]) => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let offset = 0;
          for (let i = 0; i < chunkSizes.length; i++) {
            await new Promise((r) => setTimeout(r, chunkDelays[i]));
            const chunk = payload.slice(offset, offset + chunkSizes[i]);
            offset += chunkSizes[i];
            controller.enqueue(chunk);
          }
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { "content-length": String(payload.byteLength) },
      });
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("glyph-core.int8.onnx")) {
          return makeStreamResponse(streamModel, [10, 90, 90], [100, 100, 800]);
        }
        if (url.endsWith("det.onnx")) {
          return makeStreamResponse(streamDet, [5, 90], [100, 400]);
        }
        return new Response(CHARSET_JSON);
      })
    );

    const detSession = makeFakeDetSession();
    const recSession = makeFakeRecSession();
    createSessionImpl = async (buffer) => {
      const tag = new Uint8Array(buffer)[0];
      return tag === 2 ? detSession : recSession;
    };

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: makePageRgba(120, 120),
      width: 120,
      height: 120,
      mode: "notebook",
      options: { deskew: false },
    });

    const pcts = posted
      .filter((m) => m.type === "status" && typeof m.downloadPct === "number")
      .map((m) => m.downloadPct as number);

    expect(pcts.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < pcts.length; i++) {
      expect(pcts[i]).toBeGreaterThanOrEqual(pcts[i - 1]);
    }
    expect(pcts[pcts.length - 1]).toBe(100);
  });

  it("exits cancelled jobs cleanly at await boundaries without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const { cachesApi } = makeFakeCaches();
      vi.stubGlobal("caches", cachesApi);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("det.onnx")) {
            await new Promise((r) => setTimeout(r, 30));
            return new Response(new Uint8Array([2]));
          }
          if (url.endsWith("glyph-core.int8.onnx")) {
            await new Promise((r) => setTimeout(r, 50));
            return new Response(new Uint8Array([1]));
          }
          return new Response(CHARSET_JSON);
        })
      );
      createSessionImpl = async (buffer) =>
        new Uint8Array(buffer)[0] === 2 ? makeFakeDetSession() : makeFakeRecSession();

      const { posted, dispatch } = await loadWorker();
      const runPromise = dispatch({
        type: "run",
        jobId: 1,
        baseUrl: "https://example.test/",
        rgba: makePageRgba(64, 64),
        width: 64,
        height: 64,
        mode: "notebook",
        options: { deskew: false, denoise: false },
      });

      await new Promise((r) => setTimeout(r, 10));
      await dispatch({ type: "cancel", jobId: 1 });
      await runPromise;
      await new Promise((r) => setTimeout(r, 10));

      expect(unhandled).toHaveLength(0);
      expect(posted.some((m) => m.type === "done")).toBe(false);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("unions segment recognitionBox bounds with pad-TTA margins on multi-segment wide lines in recognizeBoxes", async () => {
    const WIDE_W = 1800;
    const WIDE_H = 600;
    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("det.onnx")) return new Response(DEFAULT_DET_BYTES);
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(DEFAULT_MODEL_BYTES);
        return new Response(CHARSET_JSON);
      })
    );

    // Build a wide single-line RGBA page with ink spanning x=160..1640, y=290..308 (h=18 -> aspect > 25 even after DB unclip)
    const rgba = new Uint8ClampedArray(WIDE_W * WIDE_H * 4);
    rgba.fill(255);
    for (let y = 290; y < 308; y++) {
      for (let x = 160; x < 1640; x++) {
        const idx = (y * WIDE_W + x) * 4;
        rgba[idx] = 20;
        rgba[idx + 1] = 20;
        rgba[idx + 2] = 20;
      }
    }

    const detSession = {
      inputNames: ["x"],
      outputNames: ["prob"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        const [, , nh, nw] = feeds.x.dims;
        const prob = new Float32Array(nh * nw);
        const y0 = Math.floor(nh * (290 / WIDE_H));
        const y1 = Math.ceil(nh * (308 / WIDE_H));
        const x0 = Math.floor(nw * (160 / WIDE_W));
        const x1 = Math.ceil(nw * (1640 / WIDE_W));
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            prob[y * nw + x] = 0.95;
          }
        }
        return { prob: { dims: [1, 1, nh, nw], data: prob } };
      }),
    };

    // First pass returns low-confidence logits so shouldRetryPadded triggers; retry pass returns high-confidence logits.
    let callCount = 0;
    const seenBatches: number[] = [];
    const recSession = {
      inputNames: ["input", "widths"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        callCount++;
        const batch = feeds.input.dims[0];
        seenBatches.push(batch);
        const steps = 2;
        const classes = 4;
        const data = new Float32Array(batch * steps * classes);
        const isFirstPass = callCount <= 2;
        for (let b = 0; b < batch; b++) {
          const base = b * steps * classes;
          if (isFirstPass) {
            // Near-uniform logits -> low confidence (~0.40) triggers pad-TTA retry
            data[base + 0] = 0.1;
            data[base + 1] = 0.4;
            data[base + 2] = 0.2;
            data[base + 3] = 0.1;
            data[base + 4] = 0.4;
            data[base + 5] = 0.1;
            data[base + 6] = 0.1;
            data[base + 7] = 0.1;
          } else {
            // High-confidence logits -> pad-TTA retry wins
            data[base + 0] = -5;
            data[base + 1] = 6;
            data[base + 2] = -5;
            data[base + 3] = -5;
            data[base + 4] = 6;
            data[base + 5] = -5;
            data[base + 6] = -5;
            data[base + 7] = -5;
          }
        }
        return { output: { dims: [batch, steps, classes], data } };
      }),
    };

    createSessionImpl = async (buffer) =>
      new Uint8Array(buffer)[0] === 2 ? detSession : recSession;

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: WIDE_W,
      height: WIDE_H,
      mode: "scene",
      options: { deskew: false, denoise: false },
    });

    const done = posted.find((m) => m.type === "done") as
      | { lines?: Array<{ box: number[]; recognitionBox?: number[]; usedPadTta?: boolean }> }
      | undefined;
    expect(done).toBeDefined();
    expect(done?.lines?.length).toBeGreaterThanOrEqual(1);
    // Verify the wide line was split into >= 2 segments in recognizeBoxes and stayed at batch=1 under numThreads=1
    expect(seenBatches.length).toBeGreaterThanOrEqual(4);
    expect(seenBatches.every((b) => b === 1)).toBe(true);

    const wideLine = done!.lines![0];
    expect(wideLine.usedPadTta).toBe(true);
    expect(wideLine.recognitionBox).toBeDefined();
    const [bx, by, bw, bh] = wideLine.box;
    const [rx, ry, rw, rh] = wideLine.recognitionBox!;
    // Clipped border-fill pad-TTA keeps recognitionBox strictly within parent.box (no bleed onto neighboring lines)
    expect(rx).toBeGreaterThanOrEqual(bx);
    expect(ry).toBeGreaterThanOrEqual(by);
    expect(rx + rw).toBeLessThanOrEqual(bx + bw);
    expect(ry + rh).toBeLessThanOrEqual(by + bh);
  });
});

describe("finalizeDocumentOrder under worker deskew", () => {
  it("keeps orderedLines and plainText in identical row-by-row order while unrotating returned boxes", async () => {
    const { finalizeDocumentOrder } = await import("../ocr.worker");
    const { unrotateBox } = await import("../detect");
    const width = 800;
    const height = 600;
    const appliedDeskew = 8; // non-zero deskew angle where unrotating tilts right column upward

    const mapBox = (box: [number, number, number, number]) =>
      unrotateBox(box, width, height, appliedDeskew);
    const mapLine = <T extends { box: [number, number, number, number]; recognitionBox?: [number, number, number, number] }>(
      rawLine: T
    ): T => ({
      ...rawLine,
      box: mapBox(rawLine.box),
      recognitionBox: rawLine.recognitionBox ? mapBox(rawLine.recognitionBox) : undefined,
    });

    const mkLine = (text: string, box: [number, number, number, number]) => ({
      box,
      recognitionBox: box,
      text,
      confidence: 0.95,
      ms: 5,
    });

    // Deskewed coordinates of a 3-row two-column Nepali form
    const rawLines = [
      mkLine("काठमाडौँ", [420, 152, 200, 34]),
      mkLine("नाम :", [60, 100, 110, 20]),
      mkLine("२०५०-०५-१२", [420, 212, 180, 34]),
      mkLine("ठेगाना :", [60, 160, 110, 20]),
      mkLine("राम बहादुर", [420, 92, 220, 34]),
      mkLine("जन्म मिति :", [60, 220, 120, 20]),
    ];
    const docBlocks = rawLines.map((l) => ({ box: l.box, text: l.text }));

    const { orderedLines, plainText } = finalizeDocumentOrder(rawLines, docBlocks, false, mapLine);

    const expectedTexts = [
      "नाम :",
      "राम बहादुर",
      "ठेगाना :",
      "काठमाडौँ",
      "जन्म मिति :",
      "२०५०-०५-१२",
    ];
    expect(orderedLines.map((l) => l.text)).toEqual(expectedTexts);
    expect(plainText).toBe(expectedTexts.join("\n\n"));

    // Returned boxes must be mapped back to original image space via unrotateBox
    const nameLine = orderedLines[0];
    const rawNameBox: [number, number, number, number] = [60, 100, 110, 20];
    expect(nameLine.box).toEqual(unrotateBox(rawNameBox, width, height, appliedDeskew));
    expect(nameLine.box).not.toEqual(rawNameBox);
    expect(nameLine.recognitionBox).toEqual(unrotateBox(rawNameBox, width, height, appliedDeskew));
  });

  it("preserves mixed non-table lines and table block ordering in deskewed coordinates", async () => {
    const { finalizeDocumentOrder } = await import("../ocr.worker");
    const { unrotateBox } = await import("../detect");
    const width = 800;
    const height = 600;
    const appliedDeskew = -6;

    const mapBox = (box: [number, number, number, number]) =>
      unrotateBox(box, width, height, appliedDeskew);
    const mapLine = <T extends { box: [number, number, number, number]; recognitionBox?: [number, number, number, number] }>(
      rawLine: T
    ): T => ({
      ...rawLine,
      box: mapBox(rawLine.box),
      recognitionBox: rawLine.recognitionBox ? mapBox(rawLine.recognitionBox) : undefined,
    });

    const mkLine = (text: string, box: [number, number, number, number], isTableCell = false) => ({
      box,
      recognitionBox: box,
      text,
      confidence: 0.95,
      ms: 5,
      isTableCell,
    });

    const left1 = mkLine("Left 1", [20, 50, 200, 20]);
    const left2 = mkLine("Left 2", [20, 110, 200, 20]);
    const left3 = mkLine("Left 3", [20, 150, 200, 20]);
    const rightHeading = mkLine("Right Heading", [340, 50, 200, 22]);
    const tableCell = mkLine("Cell A", [350, 110, 80, 20], true);
    const tableBox: [number, number, number, number] = [340, 100, 200, 80];

    const rawLines = [tableCell, left2, rightHeading, left1, left3];
    const docBlocks = [
      { box: tableBox, text: "| Cell A |" },
      { box: left2.box, text: left2.text },
      { box: rightHeading.box, text: rightHeading.text },
      { box: left1.box, text: left1.text },
      { box: left3.box, text: left3.text },
    ];

    const { orderedLines, plainText } = finalizeDocumentOrder(rawLines, docBlocks, true, mapLine);

    expect(orderedLines.map((l) => l.text)).toEqual([
      "Left 1",
      "Left 2",
      "Left 3",
      "Right Heading",
      "Cell A",
    ]);
    expect(plainText).toBe(["Left 1", "Left 2", "Left 3", "Right Heading", "| Cell A |"].join("\n\n"));
    expect(orderedLines[0].box).toEqual(unrotateBox(left1.box, width, height, appliedDeskew));
  });
});

describe("DBNet grayscale input (grayToDbTensor, detectBoxes, and cleanGray worker feed)", () => {
  const MEAN = [0.485, 0.456, 0.406];
  const STD = [0.229, 0.224, 0.225];

  function decodeChannelGray(tensor: Float32Array, nh: number, nw: number, x: number, y: number) {
    const plane = nh * nw;
    const idx = y * nw + x;
    const c0 = tensor[idx] * STD[0] + MEAN[0];
    const c1 = tensor[plane + idx] * STD[1] + MEAN[1];
    const c2 = tensor[2 * plane + idx] * STD[2] + MEAN[2];
    return { c0, c1, c2 };
  }

  it("replicates normalized grayscale across all 3 channels in detectBoxes", async () => {
    const { detectBoxes, grayToDbTensor } = await import("../ocr.worker");
    const W = 64;
    const H = 64;
    const gray = new Uint8Array(W * H).fill(200);
    for (let y = 16; y < 48; y++) {
      for (let x = 16; x < 48; x++) gray[y * W + x] = 40;
    }

    let capturedData: Float32Array | null = null;
    let capturedDims: number[] = [];
    const detSession = {
      inputNames: ["x"],
      outputNames: ["prob"],
      run: vi.fn(async (feeds: Record<string, { data: Float32Array; dims: number[] }>) => {
        capturedData = feeds.x.data;
        capturedDims = feeds.x.dims;
        const [, , nh, nw] = feeds.x.dims;
        return { prob: { dims: [1, 1, nh, nw], data: new Float32Array(nh * nw) } };
      }),
    };

    await detectBoxes(detSession as never, gray, W, H);
    expect(capturedData).not.toBeNull();
    const [, c, nh, nw] = capturedDims;
    expect(c).toBe(3);

    // Direct tensor match with grayToDbTensor
    const expected = grayToDbTensor(gray, W, H, nw, nh);
    expect(capturedData!.length).toBe(expected.length);
    expect(capturedData![0]).toBeCloseTo(expected[0], 6);

    // Bright corner pixel (~200/255) and dark center pixel (~40/255) replicated across all 3 channels
    const corner = decodeChannelGray(capturedData!, nh, nw, 2, 2);
    expect(corner.c0).toBeCloseTo(200 / 255, 2);
    expect(corner.c1).toBeCloseTo(200 / 255, 2);
    expect(corner.c2).toBeCloseTo(200 / 255, 2);

    const center = decodeChannelGray(capturedData!, nh, nw, Math.floor(nw / 2), Math.floor(nh / 2));
    expect(center.c0).toBeCloseTo(40 / 255, 2);
    expect(center.c1).toBeCloseTo(40 / 255, 2);
    expect(center.c2).toBeCloseTo(40 / 255, 2);
  });

  it("feeds flattened, stamp-suppressed cleanGray to DBNet in notebook and auto modes by default while preserving crimson headers when suppressStamps is false", async () => {
    const W = 160;
    const H = 160;
    const buildPage = () => {
      const rgba = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          // Left half dark shadow (140), right half bright paper (245)
          const bg = x < W / 2 ? 140 : 245;
          rgba[i] = bg;
          rgba[i + 1] = bg;
          rgba[i + 2] = bg;
          rgba[i + 3] = 255;
        }
      }
      // Red horizontal stripe (crimson header / red stamp) across y=30..36, x=90..150 (~1.6% coverage)
      for (let y = 30; y <= 36; y++) {
        for (let x = 90; x < 150; x++) {
          const i = (y * W + x) * 4;
          rgba[i] = 190;
          rgba[i + 1] = 30;
          rgba[i + 2] = 30;
        }
      }
      // Blue/violet stamp patch across y=90..96, x=90..150 (~1.6% coverage; total ~3.3% < 12%)
      for (let y = 90; y <= 96; y++) {
        for (let x = 90; x < 150; x++) {
          const i = (y * W + x) * 4;
          rgba[i] = 95;
          rgba[i + 1] = 55;
          rgba[i + 2] = 195;
        }
      }
      return rgba.buffer;
    };

    const runAndCaptureDbTensor = async (
      mode: "notebook" | "auto",
      extraOptions: { suppressStamps?: boolean } = {}
    ) => {
      const { cachesApi } = makeFakeCaches();
      vi.stubGlobal("caches", cachesApi);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("det.onnx")) return new Response(new Uint8Array([2]));
          if (url.endsWith("glyph-core.int8.onnx")) return new Response(new Uint8Array([1]));
          return new Response(CHARSET_JSON);
        })
      );

      let captured: { data: Float32Array; dims: number[] } | null = null;
      const detSession = {
        inputNames: ["x"],
        outputNames: ["prob"],
        run: vi.fn(async (feeds: Record<string, { data: Float32Array; dims: number[] }>) => {
          captured = { data: new Float32Array(feeds.x.data), dims: [...feeds.x.dims] };
          const [, , nh, nw] = feeds.x.dims;
          return { prob: { dims: [1, 1, nh, nw], data: new Float32Array(nh * nw) } };
        }),
      };
      createSessionImpl = async (buffer) =>
        new Uint8Array(buffer)[0] === 2 ? detSession : makeFakeRecSession();

      const { dispatch } = await loadWorker();
      await dispatch({
        type: "run",
        jobId: 1,
        baseUrl: "https://example.test/",
        rgba: buildPage(),
        width: W,
        height: H,
        mode,
        options: { deskew: false, denoise: true, ...extraOptions },
      });
      return captured!;
    };

    const nbTensor = await runAndCaptureDbTensor("notebook");
    const [, , nh, nw] = nbTensor.dims;
    const sx = (x: number) => Math.floor((x / W) * nw);
    const sy = (y: number) => Math.floor((y / H) * nh);

    // Shaded left paper is illumination-flattened near white (>0.85, vs raw 140/255 = 0.55)
    const nbShadow = decodeChannelGray(nbTensor.data, nh, nw, sx(25), sy(100));
    expect(nbShadow.c0).toBeGreaterThan(0.85);
    expect(nbShadow.c0).toBeCloseTo(nbShadow.c1, 4);
    expect(nbShadow.c0).toBeCloseTo(nbShadow.c2, 4);

    // Red and blue/violet stamp stripes are suppressed in notebook mode (>0.70) and equal across all 3 channels
    const nbRed = decodeChannelGray(nbTensor.data, nh, nw, sx(120), sy(33));
    expect(nbRed.c0).toBeGreaterThan(0.7);
    expect(nbRed.c0).toBeCloseTo(nbRed.c1, 4);
    expect(nbRed.c0).toBeCloseTo(nbRed.c2, 4);

    const nbViolet = decodeChannelGray(nbTensor.data, nh, nw, sx(120), sy(93));
    expect(nbViolet.c0).toBeGreaterThan(0.7);

    // In default auto mode, both red and blue/violet stamps are suppressed (>0.70) while shadow is flattened
    const autoDefaultTensor = await runAndCaptureDbTensor("auto");
    const autoShadow = decodeChannelGray(autoDefaultTensor.data, nh, nw, sx(25), sy(100));
    expect(autoShadow.c0).toBeGreaterThan(0.85);

    const autoDefaultRed = decodeChannelGray(autoDefaultTensor.data, nh, nw, sx(120), sy(33));
    expect(autoDefaultRed.c0).toBeGreaterThan(0.7);
    const autoDefaultViolet = decodeChannelGray(autoDefaultTensor.data, nh, nw, sx(120), sy(93));
    expect(autoDefaultViolet.c0).toBeGreaterThan(0.7);

    // When the user opts out (suppressStamps: false), crimson header and blue/violet stamp stay dark ink (<0.45)
    const autoOptOutTensor = await runAndCaptureDbTensor("auto", { suppressStamps: false });
    const autoCrimson = decodeChannelGray(autoOptOutTensor.data, nh, nw, sx(120), sy(33));
    expect(autoCrimson.c0).toBeLessThan(0.45);
    expect(autoCrimson.c0).toBeCloseTo(autoCrimson.c1, 4);
    expect(autoCrimson.c0).toBeCloseTo(autoCrimson.c2, 4);

    const autoVioletOptOut = decodeChannelGray(autoOptOutTensor.data, nh, nw, sx(120), sy(93));
    expect(autoVioletOptOut.c0).toBeLessThan(0.45);
  });

  it("preserves thin crimson citizenship headers and whitens yellow security print in default auto and notebook modes while suppressing broad rubber stamps", async () => {
    const W = 200;
    const H = 160;
    const buildCitizenshipPage = () => {
      const rgba = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < W * H; i++) {
        rgba[i * 4] = 248;
        rgba[i * 4 + 1] = 248;
        rgba[i * 4 + 2] = 245;
        rgba[i * 4 + 3] = 255;
      }
      const paintRect = (x0: number, y0: number, rw: number, rh: number, r: number, g: number, b: number) => {
        for (let y = y0; y < y0 + rh; y++) {
          for (let x = x0; x < x0 + rw; x++) {
            const p = (y * W + x) * 4;
            rgba[p] = r;
            rgba[p + 1] = g;
            rgba[p + 2] = b;
          }
        }
      };
      // Yellow security print (~10% coverage) so whitenYellowPrint triggers
      paintRect(10, 120, 180, 18, 240, 220, 60);
      // Thin 2px crimson citizenship header stroke (190, 30, 30)
      paintRect(20, 24, 120, 2, 190, 30, 30);
      // Thin 2px vermilion header stroke (210, 45, 40)
      paintRect(20, 48, 120, 2, 210, 45, 40);
      // Thin 2px blue ballpoint stroke (30, 60, 180)
      paintRect(20, 72, 120, 2, 30, 60, 180);
      // Broad 16x16 blue rubber stamp blob
      paintRect(156, 30, 16, 16, 40, 70, 200);
      return rgba.buffer;
    };

    const runAndCaptureDbTensor = async (
      mode: "notebook" | "auto",
      extraOptions: { suppressStamps?: boolean } = {}
    ) => {
      const { cachesApi } = makeFakeCaches();
      vi.stubGlobal("caches", cachesApi);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("det.onnx")) return new Response(new Uint8Array([2]));
          if (url.endsWith("glyph-core.int8.onnx")) return new Response(new Uint8Array([1]));
          return new Response(CHARSET_JSON);
        })
      );

      let captured: { data: Float32Array; dims: number[] } | null = null;
      const detSession = {
        inputNames: ["x"],
        outputNames: ["prob"],
        run: vi.fn(async (feeds: Record<string, { data: Float32Array; dims: number[] }>) => {
          captured = { data: new Float32Array(feeds.x.data), dims: [...feeds.x.dims] };
          const [, , nh, nw] = feeds.x.dims;
          return { prob: { dims: [1, 1, nh, nw], data: new Float32Array(nh * nw) } };
        }),
      };
      createSessionImpl = async (buffer) =>
        new Uint8Array(buffer)[0] === 2 ? detSession : makeFakeRecSession();

      const { dispatch } = await loadWorker();
      await dispatch({
        type: "run",
        jobId: 1,
        baseUrl: "https://example.test/",
        rgba: buildCitizenshipPage(),
        width: W,
        height: H,
        mode,
        options: { deskew: false, denoise: true, ...extraOptions },
      });
      return captured!;
    };

    for (const mode of ["auto", "notebook"] as const) {
      const tensor = await runAndCaptureDbTensor(mode);
      const [, , nh, nw] = tensor.dims;
      const sx = (x: number) => Math.floor((x / W) * nw);
      const sy = (y: number) => Math.floor((y / H) * nh);

      // Thin crimson, vermilion, and blue strokes stay dark (< 120/255 ≈ 0.47)
      expect(decodeChannelGray(tensor.data, nh, nw, sx(80), sy(25)).c0).toBeLessThan(120 / 255);
      expect(decodeChannelGray(tensor.data, nh, nw, sx(80), sy(49)).c0).toBeLessThan(120 / 255);
      expect(decodeChannelGray(tensor.data, nh, nw, sx(80), sy(73)).c0).toBeLessThan(120 / 255);

      // Broad rubber stamp is suppressed (> 200/255 ≈ 0.78)
      expect(decodeChannelGray(tensor.data, nh, nw, sx(164), sy(38)).c0).toBeGreaterThan(200 / 255);

      // Yellow security print is whitened (> 0.90)
      expect(decodeChannelGray(tensor.data, nh, nw, sx(100), sy(129)).c0).toBeGreaterThan(0.9);
    }

    // Even when suppressStamps is false, yellow security print is still whitened while crimson stays dark
    const optOutTensor = await runAndCaptureDbTensor("auto", { suppressStamps: false });
    const [, , nh, nw] = optOutTensor.dims;
    const sx = (x: number) => Math.floor((x / W) * nw);
    const sy = (y: number) => Math.floor((y / H) * nh);
    expect(decodeChannelGray(optOutTensor.data, nh, nw, sx(100), sy(129)).c0).toBeGreaterThan(0.9);
    expect(decodeChannelGray(optOutTensor.data, nh, nw, sx(80), sy(25)).c0).toBeLessThan(120 / 255);
    expect(decodeChannelGray(optOutTensor.data, nh, nw, sx(80), sy(49)).c0).toBeLessThan(120 / 255);
  });

  it("feeds table-gridline-erased cleanGray to DBNet when bordered tables are detected", async () => {
    const W = 240;
    const H = 200;
    const rgba = new Uint8ClampedArray(W * H * 4);
    rgba.fill(255);
    // Draw a crisp 2x2 bordered table from x=20..220, y=20..180
    const drawHLine = (y: number) => {
      for (let dy = -1; dy <= 1; dy++) {
        for (let x = 20; x <= 220; x++) {
          const i = ((y + dy) * W + x) * 4;
          rgba[i] = 20;
          rgba[i + 1] = 20;
          rgba[i + 2] = 20;
        }
      }
    };
    const drawVLine = (x: number) => {
      for (let y = 20; y <= 180; y++) {
        for (let dx = -1; dx <= 1; dx++) {
          const i = (y * W + (x + dx)) * 4;
          rgba[i] = 20;
          rgba[i + 1] = 20;
          rgba[i + 2] = 20;
        }
      }
    };
    drawHLine(20);
    drawHLine(100);
    drawHLine(180);
    drawVLine(20);
    drawVLine(120);
    drawVLine(220);

    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("det.onnx")) return new Response(new Uint8Array([2]));
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(new Uint8Array([1]));
        return new Response(CHARSET_JSON);
      })
    );

    let captured: { data: Float32Array; dims: number[] } | null = null;
    const detSession = {
      inputNames: ["x"],
      outputNames: ["prob"],
      run: vi.fn(async (feeds: Record<string, { data: Float32Array; dims: number[] }>) => {
        captured = { data: new Float32Array(feeds.x.data), dims: [...feeds.x.dims] };
        const [, , nh, nw] = feeds.x.dims;
        return { prob: { dims: [1, 1, nh, nw], data: new Float32Array(nh * nw) } };
      }),
    };
    createSessionImpl = async (buffer) =>
      new Uint8Array(buffer)[0] === 2 ? detSession : makeFakeRecSession();

    const { dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: W,
      height: H,
      mode: "notebook",
      options: { deskew: false, denoise: true },
    });

    expect(captured).not.toBeNull();
    const [, , nh, nw] = captured!.dims;
    // Sample midpoint of the inner horizontal table gridline (x=70, y=100):
    // cleanGray erases the gridline to paper (>0.80), whereas raw workRgba had dark ink (20/255 = 0.08)
    const tx = Math.floor((70 / W) * nw);
    const ty = Math.floor((100 / H) * nh);
    const gridPx = decodeChannelGray(captured!.data, nh, nw, tx, ty);
    expect(gridPx.c0).toBeGreaterThan(0.8);
    expect(gridPx.c0).toBeCloseTo(gridPx.c1, 4);
    expect(gridPx.c0).toBeCloseTo(gridPx.c2, 4);
  });

  it("preserves a 1px dark stroke across a ~1.88x downscale in grayToDbTensor and rgbaToDbTensor without dropping it between bilinear sample points", async () => {
    const { grayToDbTensor, rgbaToDbTensor } = await import("../ocr.worker");
    // Exact A4 horizontal downscale ratio: 1681 -> 896 (~1.876x)
    const W = 1681;
    const H = 64;
    const nw = 896;
    const nh = 34;

    // Test multiple 1px stroke column positions, including x=7 where 2x2 bilinear sample centers (6.066 and 7.942)
    // almost completely miss pixel 7 (<7% contrast), whereas area-averaging integrates the full stroke width.
    for (const strokeX of [7, 15, 42, 840]) {
      const gray = new Uint8Array(W * H).fill(255);
      const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
      for (let y = 0; y < H; y++) {
        gray[y * W + strokeX] = 0;
        const off = (y * W + strokeX) * 4;
        rgba[off] = 0;
        rgba[off + 1] = 0;
        rgba[off + 2] = 0;
      }

      const grayTensor = grayToDbTensor(gray, W, H, nw, nh);
      const rgbaTensor = rgbaToDbTensor(rgba, W, H, nw, nh);
      const midY = Math.floor(nh / 2);

      let minGrayVal = 1;
      let minRgbaVal = 1;
      let integratedDarkness = 0;
      const expectedOutX = Math.floor((strokeX / W) * nw);
      const scanX0 = Math.max(0, expectedOutX - 2);
      const scanX1 = Math.min(nw - 1, expectedOutX + 2);
      for (let x = scanX0; x <= scanX1; x++) {
        const gDecoded = decodeChannelGray(grayTensor, nh, nw, x, midY);
        const rDecoded = decodeChannelGray(rgbaTensor, nh, nw, x, midY);
        minGrayVal = Math.min(minGrayVal, gDecoded.c0);
        minRgbaVal = Math.min(minRgbaVal, rDecoded.c0);
        integratedDarkness += 1 - gDecoded.c0;
        expect(gDecoded.c0).toBeCloseTo(rDecoded.c0, 5);
        expect(gDecoded.c0).toBeCloseTo(gDecoded.c1, 5);
        expect(gDecoded.c0).toBeCloseTo(gDecoded.c2, 5);
      }

      // Peak darkness must stay strong (>= 0.25, i.e. decoded <= 0.75, vs <0.07 under bilinear at x=7)
      expect(minGrayVal).toBeLessThan(0.75);
      expect(minRgbaVal).toBeLessThan(0.75);
      // Total integrated darkness across output columns equals 1 / (W / nw) = nw / W ≈ 0.533
      expect(integratedDarkness).toBeCloseTo(nw / W, 2);
    }
  });
});

describe("pebble-lantern ocr.worker table empty-cell DBNet fallback routing", () => {
  it("clips overlapping DBNet boxes to cell interior and rejects adjacent-cell border slivers", async () => {
    const { collectCellFallbackCrops } = await import("../ocr.worker");
    const cellBox: [number, number, number, number] = [100, 100, 120, 40];

    // Box overhanging left and top borders slightly, center inside cell -> clipped to interior [101..219, 101..139]
    const overhanging: [number, number, number, number] = [96, 98, 60, 22];
    // Adjacent cell box whose unclipped bottom touches 4px into this cell -> rejected
    const adjacentSliver: [number, number, number, number] = [110, 82, 50, 22];
    // Completely outside box -> rejected
    const outside: [number, number, number, number] = [300, 110, 40, 18];

    const fallback = collectCellFallbackCrops(cellBox, [overhanging, adjacentSliver, outside]);
    expect(fallback).toEqual([[101, 101, 55, 19]]);
  });

  it("attaches clipped DBNet fallback box to an empty table cell and does not emit it as duplicate prose", async () => {
    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("det.onnx")) return new Response(DEFAULT_DET_BYTES);
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(DEFAULT_MODEL_BYTES);
        return new Response(CHARSET_JSON);
      })
    );

    const W = 360;
    const H = 260;
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    const paintRect = (x0: number, y0: number, x1: number, y1: number, val = 25) => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const idx = (y * W + x) * 4;
          rgba[idx] = val;
          rgba[idx + 1] = val;
          rgba[idx + 2] = val;
        }
      }
    };

    // Prose line above the table: y=18..34, x=40..180
    paintRect(40, 18, 180, 34, 25);

    // 2x2 bordered table: x=[40, 200, 320], y=[80, 150, 220]
    // All cells intentionally left blank in pixel luminance so extractCellLineCrops returns empty cropBoxes for Row 0 Col 1,
    // while Row 0 Col 0 has normal dark ink.
    const ys = [80, 150, 220];
    const xs = [40, 200, 320];
    for (const y of ys) paintRect(xs[0], y, xs[2], y, 25);
    for (const x of xs) paintRect(x, ys[0], x, ys[2], 25);
    // Row 0, Col 0: normal dark ink
    paintRect(70, 105, 150, 122, 25);

    // DBNet detector returns two boxes:
    // 1. Prose box above table: x=40..180, y=18..34
    // 2. Fallback box inside empty table cell (Row 0, Col 1: x=200..320, y=80..150), slightly overhanging x=196..290, y=104..124
    const detSession = {
      inputNames: ["x"],
      outputNames: ["prob"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        const [, , nh, nw] = feeds.x.dims;
        const prob = new Float32Array(nh * nw);
        const paintProb = (ox0: number, oy0: number, ox1: number, oy1: number) => {
          const x0 = Math.floor((ox0 / W) * nw);
          const x1 = Math.ceil((ox1 / W) * nw);
          const y0 = Math.floor((oy0 / H) * nh);
          const y1 = Math.ceil((oy1 / H) * nh);
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) prob[y * nw + x] = 0.92;
          }
        };
        paintProb(50, 22, 170, 30);
        paintProb(204, 108, 286, 120);
        return { prob: { dims: [1, 1, nh, nw], data: prob } };
      }),
    };

    // Recognition session returns distinct classes: first call (prose) -> 'a', second call (table cells: R0C0 + fallback R0C1) -> 'b'
    let recPass = 0;
    const recSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        recPass++;
        const B = feeds.input.dims[0];
        const data = new Float32Array(B * 2 * 4);
        const cls = recPass === 1 ? 1 : 2; // 1='a' for prose, 2='b' for table cells
        for (let b = 0; b < B; b++) {
          const t0 = [-5, -5, -5, -5];
          t0[cls] = 5;
          data.set([...t0, 5, -5, -5, -5], b * 8);
        }
        return { output: { dims: [B, 2, 4], data } };
      }),
    };

    createSessionImpl = async (buffer) =>
      new Uint8Array(buffer)[0] === 2 ? detSession : recSession;

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: W,
      height: H,
      mode: "notebook",
      options: { deskew: false, denoise: false },
    });

    const done = posted.find((m) => m.type === "done") as {
      lines: Array<{ box: [number, number, number, number]; text: string; isTableCell?: boolean }>;
      tables: Array<{ grid: string[][]; cells: Array<{ row: number; col: number; text: string }> }>;
      proseText?: string;
    };
    expect(done).toBeDefined();
    expect(done.tables).toHaveLength(1);

    // Row 0 Col 0 (ink crop) and Row 0 Col 1 (empty cropBoxes -> DBNet fallback) both recognized in table grid
    expect(done.tables[0].grid[0][0]).toBe("b");
    expect(done.tables[0].grid[0][1]).toBe("b");
    // Truly empty Row 1 cells stay empty
    expect(done.tables[0].grid[1][0]).toBe("");
    expect(done.tables[0].grid[1][1]).toBe("");

    // Prose lines must contain ONLY the non-table prose line ('a'), never the table-interior DBNet box
    const proseLines = done.lines.filter((l) => !l.isTableCell);
    const tableLines = done.lines.filter((l) => l.isTableCell);
    expect(proseLines).toHaveLength(1);
    expect(proseLines[0].text).toBe("a");
    expect(tableLines).toHaveLength(2);

    // Fallback crop in Row 0 Col 1 must be clipped strictly within its cell interior [200..320, 80..150]
    const fallbackLine = tableLines.find((l) => l.box[0] >= 200);
    expect(fallbackLine).toBeDefined();
    expect(fallbackLine!.box[0]).toBeGreaterThanOrEqual(201);
    expect(fallbackLine!.box[1]).toBeGreaterThanOrEqual(81);
    expect(fallbackLine!.box[0] + fallbackLine!.box[2]).toBeLessThanOrEqual(319);
    expect(fallbackLine!.box[1] + fallbackLine!.box[3]).toBeLessThanOrEqual(149);
  });
});

describe("pebble-lantern ocr.worker vertical-margin retry gating", () => {
  function setupCachedFetch() {
    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("det.onnx")) return new Response(DEFAULT_DET_BYTES);
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(DEFAULT_MODEL_BYTES);
        return new Response(CHARSET_JSON);
      })
    );
  }

  function makeLowConfLogits(batchSize: number): Float32Array {
    // 2 timesteps, 4 classes (0=blank, 1='a', 2='b', 3='c')
    // t=0: class 1 ('a') logit 1.2 vs 0 -> conf = exp(1.2)/(3+exp(1.2)) ≈ 0.525 (< 0.85)
    // t=1: blank logit 5
    const out = new Float32Array(batchSize * 2 * 4);
    for (let b = 0; b < batchSize; b++) {
      out.set([0, 1.2, 0, 0, 5, -5, -5, -5], b * 8);
    }
    return out;
  }

  function makeHighConfLogits(batchSize: number, classIdx = 2): Float32Array {
    // t=0: classIdx logit 5 vs -5 -> conf ≈ 0.9998 (>= 0.85)
    // t=1: blank logit 5
    const out = new Float32Array(batchSize * 2 * 4);
    for (let b = 0; b < batchSize; b++) {
      const t0 = [-5, -5, -5, -5];
      t0[classIdx] = 5;
      out.set([...t0, 5, -5, -5, -5], b * 8);
    }
    return out;
  }

  it("retries low-confidence merged notebook/auto lines vertically without double-padding horizontally", async () => {
    setupCachedFetch();
    const recCalls: { dims: number[]; data: Float32Array }[] = [];
    const recSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[]; data: Float32Array }>) => {
        const input = feeds.input;
        recCalls.push({ dims: [...input.dims], data: new Float32Array(input.data) });
        const B = input.dims[0];
        const data = recCalls.length === 1 ? makeLowConfLogits(B) : makeHighConfLogits(B, 2);
        return { output: { dims: [B, 2, 4], data } };
      }),
    };
    const detSession = makeFakeDetSession();
    createSessionImpl = async (buffer) =>
      new Uint8Array(buffer)[0] === 2 ? detSession : recSession;

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: makePageRgba(200, 200),
      width: 200,
      height: 200,
      mode: "auto",
      options: { deskew: false, denoise: false },
    });

    expect(recCalls).toHaveLength(2);
    const done = posted.find((m) => m.type === "done") as {
      lines: Array<{
        box: [number, number, number, number];
        recognitionBox?: [number, number, number, number];
        text: string;
        confidence: number;
        rawConfidence?: number;
        usedPadTta?: boolean;
      }>;
    };
    expect(done).toBeDefined();
    expect(done.lines).toHaveLength(1);
    const line = done.lines[0];
    expect(line.text).toBe("b");
    expect(line.usedPadTta).toBe(true);
    expect(line.rawConfidence).toBeLessThan(0.85);
    expect(line.confidence).toBeGreaterThanOrEqual(0.85);
    // Horizontal span stays identical (no redundant 0.5*h horizontal expansion), vertical padding shrinks aspect ratio,
    // and recognitionBox stays clipped to line.box so overlays do not highlight neighboring lines.
    expect(line.recognitionBox).toEqual(line.box);
    expect(recCalls[1].dims[3]).toBeLessThan(recCalls[0].dims[3]);
  });

  it("keeps high-confidence merged notebook/auto lines on a single inference pass", async () => {
    setupCachedFetch();
    const recSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        const B = feeds.input.dims[0];
        return { output: { dims: [B, 2, 4], data: makeHighConfLogits(B, 1) } };
      }),
    };
    const detSession = makeFakeDetSession();
    createSessionImpl = async (buffer) =>
      new Uint8Array(buffer)[0] === 2 ? detSession : recSession;

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: makePageRgba(200, 200),
      width: 200,
      height: 200,
      mode: "notebook",
      options: { deskew: false, denoise: false },
    });

    expect(recSession.run).toHaveBeenCalledTimes(1);
    const done = posted.find((m) => m.type === "done") as {
      lines: Array<{ text: string; usedPadTta?: boolean; confidence: number }>;
    };
    expect(done.lines).toHaveLength(1);
    expect(done.lines[0].text).toBe("a");
    expect(done.lines[0].usedPadTta).toBe(false);
    expect(done.lines[0].confidence).toBeGreaterThanOrEqual(0.85);
  });

  it("skips retry on unclamped non-empty table cells while retrying vertically clamped cells within cell bounds", async () => {
    setupCachedFetch();
    const W = 320;
    const H = 200;
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    const paintRect = (x0: number, y0: number, x1: number, y1: number, val = 20) => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const idx = (y * W + x) * 4;
          rgba[idx] = val;
          rgba[idx + 1] = val;
          rgba[idx + 2] = val;
        }
      }
    };
    // 3-row x 2-col table:
    // Row 0: y=20..84 (tall, unclamped)
    // Row 1: y=84..108 (tight 24px row, vertically clamped)
    // Row 2: y=108..148 (adjacent row below with dark ink near top border to verify no bleed)
    const ys = [20, 84, 108, 148];
    const xs = [30, 175, 290];
    for (const y of ys) paintRect(xs[0], y, xs[2], y, 25);
    for (const x of xs) paintRect(x, ys[0], x, ys[3], 25);

    // Row 0, Col 0: unclamped ink (y=46..58, inkH=13, py=3 -> 43..61 inside 21..83)
    paintRect(70, 46, 130, 58, 25);
    // Row 1, Col 0: vertically clamped text-like strokes (top matra y=87..89, shirorekha y=93..95, lower matra y=103..105)
    // inkH=19, py=4 -> 83..109 clamped to 85..107 without forming a solid vertical divider
    paintRect(70, 87, 130, 89, 25);
    paintRect(70, 93, 130, 95, 25);
    paintRect(70, 103, 130, 105, 25);
    // Row 2, Col 0: dark ink just below shared border (y=111..120) — must not bleed into Row 1 retry
    paintRect(70, 111, 130, 120, 25);

    // Empty detector map so only table cells are recognized
    const emptyDetSession = {
      inputNames: ["x"],
      outputNames: ["prob"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        const [, , nh, nw] = feeds.x.dims;
        return { prob: { dims: [1, 1, nh, nw], data: new Float32Array(nh * nw) } };
      }),
    };

    const pass1Calls: { dims: number[]; data: Float32Array }[] = [];
    const retryCalls: { dims: number[]; data: Float32Array }[] = [];
    let pass1Remaining = 3; // 3 populated cells: Row 0 (unclamped), Row 1 (clamped), Row 2 (unclamped)
    const recSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[]; data: Float32Array }>) => {
        const input = feeds.input;
        const B = input.dims[0];
        const call = { dims: [...input.dims], data: new Float32Array(input.data) };
        if (pass1Remaining > 0) {
          pass1Remaining -= B;
          pass1Calls.push(call);
          return { output: { dims: [B, 2, 4], data: makeLowConfLogits(B) } };
        }
        retryCalls.push(call);
        return { output: { dims: [B, 2, 4], data: makeHighConfLogits(B, 2) } };
      }),
    };

    createSessionImpl = async (buffer) =>
      new Uint8Array(buffer)[0] === 2 ? emptyDetSession : recSession;

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: W,
      height: H,
      mode: "notebook",
      options: { deskew: false, denoise: false },
    });

    const done = posted.find((m) => m.type === "done") as {
      lines: Array<{
        box: [number, number, number, number];
        recognitionBox?: [number, number, number, number];
        text: string;
        usedPadTta?: boolean;
        isTableCell?: boolean;
      }>;
    };
    expect(done).toBeDefined();
    expect(pass1Calls.reduce((n, c) => n + c.dims[0], 0)).toBe(3);
    // Unclamped Row 0 and Row 2 skip retry; only the vertically clamped Row 1 cell enters retry
    expect(retryCalls).toHaveLength(1);
    expect(retryCalls[0].dims[0]).toBe(1);

    const row0Line = done.lines.find((l) => l.box[1] >= 20 && l.box[1] < 84);
    const row1Line = done.lines.find((l) => l.box[1] >= 84 && l.box[1] < 108);
    expect(row0Line).toBeDefined();
    expect(row1Line).toBeDefined();

    // Unclamped Row 0 cell skipped retry
    expect(row0Line?.usedPadTta).toBe(false);
    expect(row0Line?.text).toBe("a");

    // Vertically clamped Row 1 cell retried and adopted 'b', bounded inside its cellBox [30, 84, 145, 24]
    expect(row1Line?.usedPadTta).toBe(true);
    expect(row1Line?.text).toBe("b");
    const recBox = row1Line!.recognitionBox!;
    expect(recBox[0]).toBe(row1Line!.box[0]);
    expect(recBox[2]).toBe(row1Line!.box[2]);
    expect(recBox[1]).toBeGreaterThanOrEqual(84);
    expect(recBox[1] + recBox[3]).toBeLessThanOrEqual(108);

    // Check that every retry tensor's top/bottom outer padded row remains paper-white (> 0.9)
    // rather than bleeding dark ink across erased borders from neighboring cells
    for (const retryCall of retryCalls) {
      const [B, , outH, outW] = retryCall.dims;
      for (let b = 0; b < B; b++) {
        const planeOff = b * outH * outW;
        const bottomRowOff = planeOff + (outH - 1) * outW;
        let minTop = 1;
        let minBottom = 1;
        for (let u = 0; u < outW; u++) {
          minTop = Math.min(minTop, retryCall.data[planeOff + u]);
          minBottom = Math.min(minBottom, retryCall.data[bottomRowOff + u]);
        }
        expect(minTop).toBeGreaterThan(0.9);
        expect(minBottom).toBeGreaterThan(0.9);
      }
    }
  });

  it("clips non-table pad-TTA retries to the source line box and fills margins with border median grey", async () => {
    vi.resetModules();
    const { recognizeBoxes } = await import("../ocr.worker");
    const { makeGroups, UNPADDED_CROP } = await import("../recognition");

    const W = 200;
    const H = 120;
    // Fill entire page with dark neighboring-line ink (20) outside the target box
    const gray = new Uint8Array(W * H).fill(20);
    const lineBox: [number, number, number, number] = [40, 45, 100, 24];
    // Target line box has shaded paper border (192) and interior ink (30)
    for (let y = 45; y < 69; y++) {
      for (let x = 40; x < 140; x++) {
        gray[y * W + x] = 192;
      }
    }
    for (let y = 52; y < 62; y++) {
      for (let x = 55; x < 125; x++) {
        gray[y * W + x] = 30;
      }
    }

    const captured: { dims: number[]; data: Float32Array }[] = [];
    const recSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[]; data: Float32Array }>) => {
        const inp = feeds.input;
        captured.push({ dims: [...inp.dims], data: new Float32Array(inp.data) });
        const B = inp.dims[0];
        const data = captured.length === 1 ? makeLowConfLogits(B) : makeHighConfLogits(B, 2);
        return { output: { dims: [B, 2, 4], data } };
      }),
    };

    const model = {
      session: recSession as never,
      chars: "abc",
      geo: { height: 64, wstretch: 1, wmax: 896 },
      groups: makeGroups("abc"),
    };

    const results = await recognizeBoxes(
      model,
      gray,
      W,
      H,
      [{ box: lineBox, isTableCell: false, padding: UNPADDED_CROP }],
      0
    );

    expect(results).toHaveLength(1);
    expect(captured).toHaveLength(2);
    expect(results![0].usedPadTta).toBe(true);
    expect(results![0].text).toBe("b");
    expect(results![0].recognitionBox).toEqual(lineBox);

    // Retry tensor outer margins (top, bottom, left, right) must be filled with border median grey (~192/255),
    // never sampling the surrounding 20/255 dark neighboring lines.
    const retry = captured[1];
    const [, , outH, outW] = retry.dims;
    const expectedBg = 192 / 255;
    for (let u = 0; u < outW; u++) {
      expect(retry.data[u]).toBeCloseTo(expectedBg, 2);
      expect(retry.data[(outH - 1) * outW + u]).toBeCloseTo(expectedBg, 2);
    }
    for (let v = 0; v < outH; v++) {
      expect(retry.data[v * outW]).toBeCloseTo(expectedBg, 2);
      expect(retry.data[v * outW + (outW - 1)]).toBeCloseTo(expectedBg, 2);
    }
  });

  it("retries low-confidence narrow table cells with cropClampedX: true and cropClampedY: false using horizontal padding", async () => {
    setupCachedFetch();
    const W = 320;
    const H = 180;
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    const paintRect = (x0: number, y0: number, x1: number, y1: number, val = 20) => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const idx = (y * W + x) * 4;
          rgba[idx] = val;
          rgba[idx + 1] = val;
          rgba[idx + 2] = val;
        }
      }
    };

    // 2-row x 2-col table: Col 0 is narrow (x=30..54, 24px wide), Col 1 is wide (x=54..290)
    // Row 0 is tall (y=20..100, 80px tall) so vertical padding is unclamped (cropClampedY: false)
    const ys = [20, 100, 150];
    const xs = [30, 54, 290];
    for (const y of ys) paintRect(xs[0], y, xs[2], y, 25);
    for (const x of xs) paintRect(x, ys[0], x, ys[2], 25);

    // Narrow cell (Row 0, Col 0): ink x=36..48, y=50..67 (inkH=18 -> px=8 clamps horizontally, py=4 unclamped vertically)
    paintRect(36, 50, 48, 67, 25);
    // Adjacent cell (Row 0, Col 1) has dark ink right next to shared border (x=57..75, y=50..67) — must not bleed in
    paintRect(57, 50, 75, 67, 25);

    const emptyDetSession = {
      inputNames: ["x"],
      outputNames: ["prob"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        const [, , nh, nw] = feeds.x.dims;
        return { prob: { dims: [1, 1, nh, nw], data: new Float32Array(nh * nw) } };
      }),
    };

    const pass1Calls: { dims: number[]; data: Float32Array }[] = [];
    const retryCalls: { dims: number[]; data: Float32Array }[] = [];
    let pass1Remaining = 2; // Narrow cell (0,0) and adjacent cell (0,1)
    const recSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[]; data: Float32Array }>) => {
        const input = feeds.input;
        const B = input.dims[0];
        const call = { dims: [...input.dims], data: new Float32Array(input.data) };
        if (pass1Remaining > 0) {
          pass1Remaining -= B;
          pass1Calls.push(call);
          return { output: { dims: [B, 2, 4], data: makeLowConfLogits(B) } };
        }
        retryCalls.push(call);
        return { output: { dims: [B, 2, 4], data: makeHighConfLogits(B, 2) } };
      }),
    };

    createSessionImpl = async (buffer) =>
      new Uint8Array(buffer)[0] === 2 ? emptyDetSession : recSession;

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: W,
      height: H,
      mode: "notebook",
      options: { deskew: false, denoise: false },
    });

    const done = posted.find((m) => m.type === "done") as {
      lines: Array<{
        box: [number, number, number, number];
        recognitionBox?: [number, number, number, number];
        text: string;
        usedPadTta?: boolean;
      }>;
    };
    expect(done).toBeDefined();
    // Narrow cell (cropClampedX: true, cropClampedY: false) must enter pad-TTA retry with horizontal padding
    expect(retryCalls.length).toBeGreaterThanOrEqual(1);
    const narrowLine = done.lines.find((l) => l.box[0] < 54);
    expect(narrowLine).toBeDefined();
    expect(narrowLine?.usedPadTta).toBe(true);
    expect(narrowLine?.text).toBe("b");

    // Horizontal padding increases output width relative to the narrow unpadded crop,
    // and outer left/right columns remain paper-bright (> 0.9) without bleeding adjacent cell ink.
    const narrowPass1 = pass1Calls.reduce((min, c) => (c.dims[3] < min.dims[3] ? c : min), pass1Calls[0]);
    const narrowRetry = retryCalls[0];
    expect(narrowRetry.dims[3]).toBeGreaterThan(narrowPass1.dims[3]);
    const [, , outH, outW] = narrowRetry.dims;
    let minLeft = 1;
    let minRight = 1;
    for (let v = 0; v < outH; v++) {
      minLeft = Math.min(minLeft, narrowRetry.data[v * outW]);
      minRight = Math.min(minRight, narrowRetry.data[v * outW + (outW - 1)]);
    }
    expect(minLeft).toBeGreaterThan(0.9);
    expect(minRight).toBeGreaterThan(0.9);
  });

  it("keeps wide-line split pieces isolated during pad-TTA retry and avoids duplicating seam characters", async () => {
    vi.resetModules();
    const { recognizeBoxes } = await import("../ocr.worker");
    const { makeGroups, UNPADDED_CROP } = await import("../recognition");

    const W = 500;
    const H = 80;
    const gray = new Uint8Array(W * H).fill(245);
    // Wide line [20, 26, 460, 20] (aspect = 23). With wmax=896, height=64 -> maxAspect=14,
    // splitWideBox splits into exactly 2 pieces. Leave a clean gutter at x=240..255 so the split has no overlap,
    // with paper background (245) along the box borders and dark ink (25) inside each piece.
    for (let y = 29; y < 43; y++) {
      for (let x = 24; x < 236; x++) gray[y * W + x] = 25;
      for (let x = 258; x < 476; x++) gray[y * W + x] = 25;
    }

    const chars = "abc";
    const groups = makeGroups(chars);
    const seenInputs: { dims: number[]; data: Float32Array }[] = [];

    // 2 pieces in pass 1 (batch=1 since inputNames omits "widths"):
    // - Call 1 (piece 0): low-confidence 'a' -> triggers pad-TTA retry
    // - Call 2 (piece 1): high-confidence 'c' -> no retry
    // - Call 3 (piece 0 retry): high-confidence 'b' -> accepted
    const recSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: vi.fn(async (feeds: Record<string, { dims: number[]; data: Float32Array }>) => {
        const inp = feeds.input;
        seenInputs.push({ dims: [...inp.dims], data: new Float32Array(inp.data) });
        const B = inp.dims[0];
        if (seenInputs.length === 1) {
          return { output: { dims: [B, 2, 4], data: makeLowConfLogits(B) } };
        }
        if (seenInputs.length === 2) {
          return { output: { dims: [B, 2, 4], data: makeHighConfLogits(B, 3) } };
        }
        return { output: { dims: [B, 2, 4], data: makeHighConfLogits(B, 2) } };
      }),
    };

    const model = {
      session: recSession as never,
      chars,
      geo: { height: 64, wstretch: 1, wmax: 896 },
      groups,
    };

    const wideBox: [number, number, number, number] = [20, 26, 460, 20];
    const results = await recognizeBoxes(
      model,
      gray,
      W,
      H,
      [{ box: wideBox, isTableCell: false, padding: UNPADDED_CROP }],
      0
    );

    expect(results).toHaveLength(1);
    expect(seenInputs).toHaveLength(3);
    expect(results![0].usedPadTta).toBe(true);
    expect(results![0].text).toBe("b c");
    // Every piece's retry stays clipped to its own pixel bounds so recognitionBox never exceeds wideBox
    expect(results![0].recognitionBox).toEqual(wideBox);

    // Piece 0's retry tensor has uniform background padding on its right edge (never sampling piece 1's dark ink)
    const retry = seenInputs[2];
    const [, , outH, outW] = retry.dims;
    let minLeft = 1;
    let minRight = 1;
    for (let v = 0; v < outH; v++) {
      minLeft = Math.min(minLeft, retry.data[v * outW]);
      minRight = Math.min(minRight, retry.data[v * outW + (outW - 1)]);
    }
    expect(minLeft).toBeGreaterThan(0.9);
    expect(minRight).toBeGreaterThan(0.9);
  });
});
