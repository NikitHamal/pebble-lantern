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
    const MODEL_DELAY_MS = 100;
    const DET_DELAY_MS = 25;

    let runStart = 0;
    let detFetchStart = 0;
    let detSessionReady = 0;
    let modelCreateEnd = 0;
    let detectBoxesStart = 0;

    const detSession = makeFakeDetSession(() => {
      detectBoxesStart = performance.now();
    });
    const recSession = makeFakeRecSession();

    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("det.onnx")) {
          detFetchStart = performance.now();
          await new Promise((r) => setTimeout(r, DET_DELAY_MS));
          return new Response(new Uint8Array([2]));
        }
        if (url.endsWith("glyph-core.int8.onnx")) {
          await new Promise((r) => setTimeout(r, MODEL_DELAY_MS));
          return new Response(new Uint8Array([1]));
        }
        return new Response(CHARSET_JSON);
      })
    );

    createSessionImpl = async (buffer) => {
      const tag = new Uint8Array(buffer)[0];
      if (tag === 2) {
        detSessionReady = performance.now();
        return detSession;
      }
      modelCreateEnd = performance.now();
      return recSession;
    };

    const { posted, dispatch } = await loadWorker();
    runStart = performance.now();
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

    expect(detFetchStart).toBeGreaterThan(0);
    expect(detFetchStart).toBeLessThan(modelCreateEnd);
    expect(detSessionReady).toBeGreaterThan(0);
    expect(detSessionReady).toBeLessThan(modelCreateEnd);
    expect(detectBoxesStart).toBeGreaterThan(0);
    expect(detectBoxesStart).toBeLessThan(modelCreateEnd);
    // Cold-start latency from run start to detectBoxes start must beat serial baseline (MODEL_DELAY_MS + DET_DELAY_MS)
    expect(detSessionReady - runStart).toBeLessThan(MODEL_DELAY_MS);

    const done = posted.find((m) => m.type === "done");
    expect(done).toBeDefined();
    expect(done?.cached).toBe(true);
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
