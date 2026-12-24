import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CharLM, ctcAlignSummary, type CharLMPayload } from "../lm";
import {
  decodeAndSummarize,
  decodeAndSummarizeWithProbs,
  evaluateDevanagariScriptGate,
  makeGroups,
  REVIEW_CONFIDENCE_THRESHOLD,
  selectRetryResult,
} from "../recognition";

const CHARS = " नेपालरस\u094d\u0902";
const CHARSET_JSON = JSON.stringify({
  chars: CHARS,
  geometry: { height: 64, wstretch: 1, wmax: 896 },
});
const CHARSET_BYTES = new TextEncoder().encode(CHARSET_JSON);
const MODEL_BYTES = new Uint8Array([1, 2, 3, 4]);
const DET_BYTES = new Uint8Array([5, 6, 7, 8]);

const LM_PAYLOAD: CharLMPayload = {
  order: 4,
  counts: {
    "न": 16, "\u0002न": 12, "\u0002\u0002न": 12, "\u0002\u0002\u0002न": 12,
    "े": 12, "ने": 12, "\u0002ने": 12, "\u0002\u0002ने": 12,
    "प": 12, "ेप": 12, "नेप": 12, "\u0002नेप": 12,
    "ा": 20, "पा": 12, "ेपा": 12, "नेपा": 12,
    "ल": 12, "ाल": 12, "पाल": 12, "ेपाल": 12,
    "र": 2,
  },
  ctx_tot: {
    "": 86, "\u0002": 12, "\u0002\u0002": 12, "\u0002\u0002\u0002": 12,
    "न": 16, "\u0002न": 12, "\u0002\u0002न": 12,
    "े": 12, "ने": 12, "\u0002ने": 12,
    "प": 12, "ेप": 12, "नेप": 12,
    "ा": 20, "पा": 12, "ेपा": 12,
    "ल": 12, "ाल": 12, "पाल": 12,
  },
  ctx_typ: {
    "": 6, "\u0002": 1, "\u0002\u0002": 1, "\u0002\u0002\u0002": 1,
    "न": 1, "\u0002न": 1, "\u0002\u0002न": 1,
    "े": 1, "ने": 1, "\u0002ने": 1,
    "प": 1, "ेप": 1, "नेप": 1,
    "ा": 1, "पा": 1, "ेपा": 1,
    "ल": 1, "ाल": 1, "पाल": 1,
  },
  vocab: ["न", "प", "र", "ल", "ा", "े"],
  d: 0.75,
};
const LM_GZIP_BYTES = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(LM_PAYLOAD), "utf8")));

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const testManifest = {
  release: "test",
  assets: [
    {
      name: "glyph-core.int8.onnx",
      url: "https://example.test/models/glyph-core.int8.onnx",
      bytes: MODEL_BYTES.byteLength,
      sha256: sha256Hex(MODEL_BYTES),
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
      bytes: DET_BYTES.byteLength,
      sha256: sha256Hex(DET_BYTES),
    },
    {
      name: "ne-char5.lm",
      url: "https://example.test/models/ne-char5.lm",
      bytes: LM_GZIP_BYTES.byteLength,
      sha256: sha256Hex(LM_GZIP_BYTES),
      optional: true,
    },
  ],
};

vi.mock("../../../models.lock.json", () => ({
  default: testManifest,
}));

let recLogitsFactory: () => { dims: number[]; data: Float32Array };
let detSessionFactory: (() => unknown) | null = null;
let createSessionHook: ((buffer: ArrayBuffer) => Promise<unknown> | unknown) | null = null;

vi.mock("onnxruntime-web/wasm", () => ({
  env: { wasm: { wasmPaths: "", numThreads: 1, simd: false } },
  Tensor: class FakeTensor {
    constructor(
      public type: string,
      public data: Float32Array | BigInt64Array,
      public dims: number[]
    ) {}
  },
  InferenceSession: {
    create: async (buffer: ArrayBuffer) => {
      if (createSessionHook) {
        return await createSessionHook(buffer);
      }
      const bytes = new Uint8Array(buffer);
      if (bytes.length === DET_BYTES.length && bytes[0] === DET_BYTES[0] && detSessionFactory) {
        return detSessionFactory();
      }
      return {
        inputNames: ["image"],
        outputNames: ["logits"],
        run: async () => ({ logits: recLogitsFactory() }),
      };
    },
  },
}));

function makeRow(pairs: Array<[number, number]>): number[] {
  const K = Array.from(CHARS).length + 1;
  const r = new Array<number>(K).fill(-6.0);
  for (const [idx, val] of pairs) r[idx] = val;
  return r;
}

function makeLowConfNepalLogits() {
  // Ambiguous low-confidence logits (< 0.85): greedy picks 'नेपार' (र=1.2 > ल=1.0), LM beam rescues 'नेपाल'
  const K = Array.from(CHARS).length + 1;
  const data = new Float32Array([
    ...makeRow([[2, 1.5], [0, 0.5]]), // न
    ...makeRow([[0, 2.0]]),
    ...makeRow([[3, 1.5], [0, 0.5]]), // े
    ...makeRow([[0, 2.0]]),
    ...makeRow([[4, 1.5], [0, 0.5]]), // प
    ...makeRow([[0, 2.0]]),
    ...makeRow([[5, 1.5], [0, 0.5]]), // ा
    ...makeRow([[0, 2.0]]),
    ...makeRow([[7, 1.2], [6, 1.0], [0, 0.4]]), // र vs ल
  ]);
  return { dims: [1, 9, K], data };
}

function makeHighConfNepalLogits() {
  // Very high-confidence logits (>= 0.99): greedy picks 'नेपार' with conf > 0.95 -> beam search must NOT trigger by default
  const K = Array.from(CHARS).length + 1;
  const data = new Float32Array([
    ...makeRow([[2, 8.0]]),
    ...makeRow([[0, 8.0]]),
    ...makeRow([[3, 8.0]]),
    ...makeRow([[0, 8.0]]),
    ...makeRow([[4, 8.0]]),
    ...makeRow([[0, 8.0]]),
    ...makeRow([[5, 8.0]]),
    ...makeRow([[0, 8.0]]),
    ...makeRow([[7, 8.0], [6, 1.0]]),
  ]);
  return { dims: [1, 9, K], data };
}

function makeFakeCaches() {
  const store = new Map<string, Response>();
  const cache = {
    match: vi.fn(async (url: string) => store.get(url)?.clone()),
    put: vi.fn(async (url: string, res: Response) => {
      store.set(url, res.clone());
    }),
    delete: vi.fn(async (url: string) => store.delete(url)),
  };
  return { store, cache, cachesApi: { open: vi.fn(async () => cache) } };
}

function makeLineRgba(w = 120, h = 24): ArrayBuffer {
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  return rgba.buffer;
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
  recLogitsFactory = makeLowConfNepalLogits;
  detSessionFactory = null;
  createSessionHook = null;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ocr.worker optional SHA-256 LM loading and confidence-gated beam search", () => {
  it("verifies ne-char5.lm SHA-256, caches it, and rescues low-confidence Nepali lines via beam search", async () => {
    const fetchedUrls: string[] = [];
    const { cachesApi, store } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetchedUrls.push(url);
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
        if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
        if (url.endsWith("ne-char5.lm")) return new Response(LM_GZIP_BYTES);
        return new Response(null, { status: 404 });
      })
    );

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: makeLineRgba(),
      width: 120,
      height: 24,
      mode: "line",
    });

    const done = posted.find((m) => m.type === "done") as { lines?: Array<{ text: string }> } | undefined;
    expect(done).toBeDefined();
    expect(done?.lines?.[0]?.text).toBe("नेपाल");
    expect(fetchedUrls.some((u) => u.endsWith("ne-char5.lm"))).toBe(true);
    expect(store.has("https://example.test/models/ne-char5.lm")).toBe(true);
    expect(store.get("https://example.test/models/ne-char5.lm")?.headers.get("X-Glyph-SHA256")).toBe(
      sha256Hex(LM_GZIP_BYTES)
    );
  });

  it("skips LM fetch and beam search on high-confidence lines unless explicitly enabled", async () => {
    recLogitsFactory = makeHighConfNepalLogits;
    const fetchedUrls: string[] = [];
    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetchedUrls.push(url);
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
        if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
        if (url.endsWith("ne-char5.lm")) return new Response(LM_GZIP_BYTES);
        return new Response(null, { status: 404 });
      })
    );

    const { posted, dispatch } = await loadWorker();
    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: makeLineRgba(),
      width: 120,
      height: 24,
      mode: "line",
    });

    const done = posted.find((m) => m.type === "done") as { lines?: Array<{ text: string }> } | undefined;
    expect(done?.lines?.[0]?.text).toBe("नेपार");
    expect(fetchedUrls.some((u) => u.endsWith("ne-char5.lm"))).toBe(false);
  });

  it("falls back silently to greedy decoding when ne-char5.lm is 404 or fails SHA-256 verification", async () => {
    for (const mode of ["missing", "tampered"] as const) {
      const { cachesApi, store } = makeFakeCaches();
      vi.stubGlobal("caches", cachesApi);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
          if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
          if (url.endsWith("ne-char5.lm")) {
            if (mode === "missing") return new Response(null, { status: 404 });
            const tampered = new Uint8Array(LM_GZIP_BYTES);
            tampered[0] ^= 0xff;
            return new Response(tampered);
          }
          return new Response(null, { status: 404 });
        })
      );

      const { posted, dispatch } = await loadWorker();
      await dispatch({
        type: "run",
        jobId: 1,
        baseUrl: "https://example.test/",
        rgba: makeLineRgba(),
        width: 120,
        height: 24,
        mode: "line",
      });

      const err = posted.find((m) => m.type === "error");
      expect(err).toBeUndefined();
      const done = posted.find((m) => m.type === "done") as { lines?: Array<{ text: string }> } | undefined;
      expect(done?.lines?.[0]?.text).toBe("नेपार");
      expect(store.has("https://example.test/models/ne-char5.lm")).toBe(false);
    }
  });

  it("loads gzipped GLM1 binary ne-char5.lm and falls back cleanly to greedy on malformed binary", async () => {
    // 1. Valid gzipped GLM1 binary (same probabilities as LM_PAYLOAD)
    const goldenGlm1 = Uint8Array.from(
      Buffer.from(
        "R0xNMQEAAQAEAAAAAAAAAAAA6D8QAAAAEQAAAE8AAAAQAAAAGQAAABoAAAAaAAAAAQAAABAAAAAYAAAAGAAAAAEACgEAIAMA4KSCAwDgpJUDAOCklwMA4KSoAwDgpKoDAOCkrAMA4KSwAwDgpLIDAOCkuAMA4KS+AwDgpL8DAOClgAMA4KWHAwDgpYgBAAIAAAECAwQFBgcICQoLDA0ODwwAAAAMAAAABAAAAAwAAAAEAAAAEAAAAAwAAAAEAAAADAAAAAwAAAAEAAAAFAAAAAQAAAAEAAAADAAAAAQAAAABBQEHAQoCAwMAAwsECAULBQ4GCwcPCAAIAwgMCQEJDQoICwQLCAsJDAMNAQ4GDwIQBQAABAAAAAQAAAAEAAAABAAAAAgAAAAEAAAABAAAAAQAAAAMAAAADAAAAAQAAAAEAAAABAAAAAQAAAAIAAAABAAAAAQAAAAEAAAABAAAAAwAAAAEAAAABAAAAAwAAAAEAAAADAAAAAEFCwEHDwEKCAIDAAMLCAQIDAULBAUOBgYLCQcPAggDCwgMAwkBBwkBCgkNAQoIAwsECAsIAAsJAQsJDQwDAA0BBQ4GCw8CAxAFDhAQBQAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAwAAAAMAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAACAAAAAQAAAAEAAAABAAAAAwAAAAEAAAADAAAAAwAAAABBQsEAQcPAgEKCAMDCwgABAgMAwULBAgFDgYLBgsJAQYLCQ0HDwIDCAMLCAgMAwAJAQcPCQEKCAkNAQUKCAMLCwQIDAsJAQcLCQEKCwkNAQ0BBQsOBgsJDwIDABAFDgYQEAUOEBAQBQQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAwAAAAIAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAwAAAAEAAAADAAAAAwAAAAMAAAAlAAAABAAAAABAgMEBQYHCAkKCwwNDg8QDAAAAAQAAAAMAAAABAAAABAAAAAMAAAABAAAAAwAAAAMAAAABAAAABQAAAAEAAAABAAAAAwAAAAEAAAADAAAAAMAAAABAAAAAgAAAAEAAAACAAAAAQAAAAEAAAADAAAAAgAAAAEAAAADAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABBQEHAQoCAwMLBAgFCwUOBgsHDwgDCAwJAQkNCggLBAsICwkMAw0BDgYPAhAFEBAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAADAAAAAwAAAAEAAAABAAAAAQAAAAIAAAABAAAAAQAAAAEAAAABAAAAAwAAAAEAAAABAAAAAwAAAAEAAAADAAAAAwAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAACAAAAAQAAAAEAAAABAAAAAQAAAAIAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABBQsBBw8BCggDCwgECAwFCwQFDgYGCwkHDwIIAwsIDAMJAQcJAQoJDQEKCAMLBAgLCQELCQ0NAQUOBgsPAgMQBQ4QEAUQEBAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAMAAAADAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAACAAAAAQAAAAEAAAADAAAAAQAAAAMAAAADAAAAAwAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAgAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAgAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAA=",
        "base64"
      )
    );
    const glm1Gz = new Uint8Array(gzipSync(goldenGlm1));
    const origAsset = { ...testManifest.assets[3] };

    try {
      testManifest.assets[3] = {
        ...origAsset,
        bytes: glm1Gz.byteLength,
        sha256: sha256Hex(glm1Gz),
      };
      const { cachesApi } = makeFakeCaches();
      vi.stubGlobal("caches", cachesApi);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
          if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
          if (url.endsWith("ne-char5.lm")) return new Response(glm1Gz);
          return new Response(null, { status: 404 });
        })
      );

      const { posted, dispatch } = await loadWorker();
      await dispatch({
        type: "run",
        jobId: 1,
        baseUrl: "https://example.test/",
        rgba: makeLineRgba(),
        width: 120,
        height: 24,
        mode: "line",
        useLm: true,
      });

      const done = posted.find((m) => m.type === "done") as { lines?: Array<{ text: string }> } | undefined;
      expect(done?.lines?.[0]?.text).toBe("नेपाल");

      // 2. Malformed GLM1 binary (valid SHA-256, truncated GLM1 payload) -> silent greedy fallback
      const truncatedGlm1Gz = new Uint8Array(gzipSync(goldenGlm1.subarray(0, 40)));
      testManifest.assets[3] = {
        ...origAsset,
        bytes: truncatedGlm1Gz.byteLength,
        sha256: sha256Hex(truncatedGlm1Gz),
      };
      const { cachesApi: cachesApi2 } = makeFakeCaches();
      vi.stubGlobal("caches", cachesApi2);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
          if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
          if (url.endsWith("ne-char5.lm")) return new Response(truncatedGlm1Gz);
          return new Response(null, { status: 404 });
        })
      );

      const { posted: posted2, dispatch: dispatch2 } = await loadWorker();
      await dispatch2({
        type: "run",
        jobId: 2,
        baseUrl: "https://example.test/",
        rgba: makeLineRgba(),
        width: 120,
        height: 24,
        mode: "line",
        useLm: true,
      });

      expect(posted2.find((m) => m.type === "error")).toBeUndefined();
      const done2 = posted2.find((m) => m.type === "done") as { lines?: Array<{ text: string }> } | undefined;
      expect(done2?.lines?.[0]?.text).toBe("नेपार");
    } finally {
      testManifest.assets[3] = origAsset;
    }
  });

  it("bypasses ne-char5.lm for low-confidence Latin, numeric, date, and code lines and keeps scriptDecode output", async () => {
    const bilingualChars = " नेपालरस०१२३४५६७८९ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-/:";
    const vocab = Array.from(bilingualChars);
    const K = vocab.length + 1;
    const idxOf = (ch: string) => vocab.indexOf(ch) + 1;
    const groups = makeGroups(bilingualChars);
    const lm = CharLM.fromJSON(LM_PAYLOAD);

    const buildLowConf = (text: string) => {
      const tokens = Array.from(text);
      const T = tokens.length * 2 - 1;
      const data = new Float32Array(T * K).fill(-6.0);
      for (let i = 0; i < tokens.length; i++) {
        const t = i * 2;
        data[t * K + idxOf(tokens[i])] = 1.4;
        data[t * K + 0] = 0.6;
        // Add small competing Nepali logit that would be boosted if CharLM ran unconditionally
        data[t * K + idxOf("न")] = 0.2;
        if (t + 1 < T) data[(t + 1) * K + 0] = 2.0;
      }
      return { data, T };
    };

    const worker = await import("../ocr.worker");
    for (const sample of ["Nepal", "9841234567", "2024-05-12", "२०८१-०५-१२", "NP-04-1234"]) {
      const { data, T } = buildLowConf(sample);
      const getLm = vi.fn(async () => lm);
      const greedy = decodeAndSummarize(data, T, K, groups, bilingualChars, false);
      const res = await worker.decodeLogitsWithOptionalBeam(
        data,
        T,
        K,
        { chars: bilingualChars, groups },
        false,
        getLm
      );

      expect(getLm).not.toHaveBeenCalled();
      expect(res.text).toBe(greedy.text);
      expect(res.text).toBe(sample);
      expect(res.score).toBeCloseTo(greedy.score, 6);
    }
  });

  it("runs beamDecode on low-confidence Devanagari lines with expected beam parameters and respects relaxOrtho", async () => {
    const worker = await import("../ocr.worker");
    expect(worker.LM_BEAM_ALPHA).toBe(0.2);
    expect(worker.LM_BEAM_BETA).toBe(0.8);
    expect(worker.LM_BEAM_WIDTH).toBe(10);

    const groups = makeGroups(CHARS);
    const lm = CharLM.fromJSON(LM_PAYLOAD);
    const getLm = vi.fn(async () => lm);
    const { dims, data } = makeLowConfNepalLogits();
    const [, T, K] = dims;

    const decoded = await worker.decodeLogitsWithOptionalBeam(
      data,
      T,
      K,
      { chars: CHARS, groups },
      false,
      getLm
    );
    expect(getLm).toHaveBeenCalledTimes(1);
    expect(decoded.text).toBe("नेपाल");

    // Verify relaxOrtho=true allows leading matra (table cells) while relaxOrtho=false prunes it
    const leadingMatraData = new Float32Array([
      ...makeRow([[5, 4.5], [2, 0.2], [0, 2.8]]), // ा strongly beats न acoustically, mean line conf < 0.85
      ...makeRow([[0, 2.0]]),
      ...makeRow([[3, 1.5], [0, 0.4]]), // े
    ]);
    const strict = await worker.decodeLogitsWithOptionalBeam(
      leadingMatraData,
      3,
      K,
      { chars: CHARS, groups },
      false,
      async () => lm
    );
    const relaxed = await worker.decodeLogitsWithOptionalBeam(
      leadingMatraData,
      3,
      K,
      { chars: CHARS, groups },
      true,
      async () => lm
    );
    expect(strict.text.startsWith("\u093e")).toBe(false);
    expect(relaxed.text.startsWith("\u093e")).toBe(true);
  });

  it("returns a beam-aligned score instead of greedy.score so Pad-TTA selectRetryResult picks the stronger beam candidate", async () => {
    const worker = await import("../ocr.worker");
    const groups = makeGroups(CHARS);
    const lm = CharLM.fromJSON(LM_PAYLOAD);
    const K = Array.from(CHARS).length + 1;

    // Candidate A (primary): greedy strongly favors 'र' (2.1) over 'ल' (1.0), so greedy.score is HIGHER,
    // yet beamDecode rescues 'नेपाल' whose aligned acoustic score for 'ल' is WEAKER.
    const primaryData = new Float32Array([
      ...makeRow([[2, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[3, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[4, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[5, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[7, 2.1], [6, 1.0], [0, 0.2]]), // greedy='र' (high prob), beam='ल' (weak prob)
    ]);

    // Candidate B (padded retry): greedy slightly favors 'र' (1.35) over 'ल' (1.30), so greedy.score is LOWER,
    // yet beamDecode rescues 'नेपाल' whose aligned acoustic score for 'ल' is STRONGER.
    const retryData = new Float32Array([
      ...makeRow([[0, 2.0]]),
      ...makeRow([[2, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[3, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[4, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[5, 1.6], [0, 0.5]]),
      ...makeRow([[0, 2.0]]),
      ...makeRow([[7, 1.35], [6, 1.30], [0, 0.2]]), // greedy='र' (lower prob), beam='ल' (stronger prob)
      ...makeRow([[0, 2.0]]),
    ]);

    const primaryGreedy = decodeAndSummarize(primaryData, 9, K, groups, CHARS, false);
    const retryGreedy = decodeAndSummarize(retryData, 11, K, groups, CHARS, false);
    // Confirm the trap: primaryGreedy.score > retryGreedy.score
    expect(primaryGreedy.score).toBeGreaterThan(retryGreedy.score);

    const primaryBeam = await worker.decodeLogitsWithOptionalBeam(
      primaryData,
      9,
      K,
      { chars: CHARS, groups },
      false,
      async () => lm
    );
    const retryBeam = await worker.decodeLogitsWithOptionalBeam(
      retryData,
      11,
      K,
      { chars: CHARS, groups },
      false,
      async () => lm
    );

    expect(primaryBeam.text).toBe("नेपाल");
    expect(retryBeam.text).toBe("नेपाल");
    // Scores must come from the beam hypothesis rather than greedy.score
    expect(primaryBeam.score).not.toBeCloseTo(primaryGreedy.score, 3);
    expect(retryBeam.score).toBeGreaterThan(primaryBeam.score);

    const chosen = selectRetryResult(
      { ...primaryBeam, ms: 10, tag: "primary" },
      { ...retryBeam, ms: 12, tag: "retry" }
    );
    expect(chosen.tag).toBe("retry");
  });

  it("selects the LM-rescued retry 'नेपाल' over an un-rescued primary 'नेपार' via joint acoustic-LM scoring", async () => {
    const worker = await import("../ocr.worker");
    const groups = makeGroups(CHARS);
    const lm = CharLM.fromJSON(LM_PAYLOAD);
    const K = Array.from(CHARS).length + 1;

    // Primary (tight crop): 'र' strongly dominates 'ल' so even beamDecode stays on 'नेपार',
    // with a relatively high acoustic score.
    const primaryData = new Float32Array([
      ...makeRow([[2, 1.8], [0, 0.4]]), // न
      ...makeRow([[0, 2.5]]),
      ...makeRow([[3, 1.8], [0, 0.4]]), // े
      ...makeRow([[0, 2.5]]),
      ...makeRow([[4, 1.8], [0, 0.4]]), // प
      ...makeRow([[0, 2.5]]),
      ...makeRow([[5, 1.8], [0, 0.4]]), // ा
      ...makeRow([[0, 2.5]]),
      ...makeRow([[7, 2.6], [6, -1.5], [0, 0.3]]), // र strongly beats ल -> un-rescued 'नेपार'
    ]);

    // Padded retry: slightly softer acoustic peaks overall, but 'ल' is close enough to 'र'
    // that CharLM beam search rescues 'नेपाल'. Acoustically alone, retry's aligned score is LOWER
    // than primary's acoustic score, so acoustic-only scoring would wrongly drop the LM rescue.
    const retryData = new Float32Array([
      ...makeRow([[0, 2.5]]),
      ...makeRow([[2, 1.5], [0, 0.5]]), // न
      ...makeRow([[0, 2.5]]),
      ...makeRow([[3, 1.5], [0, 0.5]]), // े
      ...makeRow([[0, 2.5]]),
      ...makeRow([[4, 1.5], [0, 0.5]]), // प
      ...makeRow([[0, 2.5]]),
      ...makeRow([[5, 1.5], [0, 0.5]]), // ा
      ...makeRow([[0, 2.5]]),
      ...makeRow([[7, 1.3], [6, 1.1], [0, 0.4]]), // beamDecode rescues 'ल' -> 'नेपाल'
      ...makeRow([[0, 2.5]]),
    ]);

    const primaryGreedy = decodeAndSummarizeWithProbs(primaryData, 9, K, groups, CHARS, false);
    const retryGreedy = decodeAndSummarizeWithProbs(retryData, 11, K, groups, CHARS, false);
    const primaryAcousticOnly = ctcAlignSummary(primaryGreedy.probs, 9, K, "नेपार", CHARS);
    const retryAcousticOnly = ctcAlignSummary(retryGreedy.probs, 11, K, "नेपाल", CHARS);
    // Confirm acoustic-only scoring would have rejected the LM-rescued retry
    expect(retryAcousticOnly.score).toBeLessThan(primaryAcousticOnly.score);

    const primaryDecoded = await worker.decodeLogitsWithOptionalBeam(
      primaryData,
      9,
      K,
      { chars: CHARS, groups },
      false,
      async () => lm
    );
    const retryDecoded = await worker.decodeLogitsWithOptionalBeam(
      retryData,
      11,
      K,
      { chars: CHARS, groups },
      false,
      async () => lm
    );

    expect(primaryDecoded.text).toBe("नेपार");
    expect(retryDecoded.text).toBe("नेपाल");
    expect(retryDecoded.score).toBeGreaterThan(primaryDecoded.score);

    const chosen = selectRetryResult(
      { ...primaryDecoded, ms: 10, tag: "primary" },
      { ...retryDecoded, ms: 12, tag: "retry" }
    );
    expect(chosen.tag).toBe("retry");
    expect(chosen.text).toBe("नेपाल");
  });

  it("keeps first-frame confidence parity across greedy and beam outputs on multi-frame runs below 0.85", async () => {
    const worker = await import("../ocr.worker");
    const groups = makeGroups(CHARS);
    const lm = CharLM.fromJSON(LM_PAYLOAD);
    const K = Array.from(CHARS).length + 1;

    // Multi-frame 'नेपाल' where each run-start frame has ~0.56 prob and 3 continuation frames have ~0.99 prob.
    const lowStart = (cls: number) => makeRow([[cls, 1.3], [0, 1.0]]);
    const highCont = (cls: number) => makeRow([[cls, 6.0], [0, 0.0]]);
    const blankRow = makeRow([[0, 5.0]]);
    const data = new Float32Array([
      ...lowStart(2), ...highCont(2), ...highCont(2), ...highCont(2), ...blankRow, // न
      ...lowStart(3), ...highCont(3), ...highCont(3), ...highCont(3), ...blankRow, // े
      ...lowStart(4), ...highCont(4), ...highCont(4), ...highCont(4), ...blankRow, // प
      ...lowStart(5), ...highCont(5), ...highCont(5), ...highCont(5), ...blankRow, // ा
      ...lowStart(6), ...highCont(6), ...highCont(6), ...highCont(6), // ल
    ]);
    const T = data.length / K;

    const greedy = decodeAndSummarizeWithProbs(data, T, K, groups, CHARS, false);
    const beam = await worker.decodeLogitsWithOptionalBeam(
      data,
      T,
      K,
      { chars: CHARS, groups },
      false,
      async () => lm
    );

    expect(greedy.text).toBe("नेपाल");
    expect(beam.text).toBe("नेपाल");
    expect(greedy.conf).toBeLessThan(REVIEW_CONFIDENCE_THRESHOLD);
    expect(beam.conf).toBeCloseTo(greedy.conf, 6);
    expect(beam.conf < REVIEW_CONFIDENCE_THRESHOLD).toBe(true);
  });

  it("enforces word-level script and digit locking inside beamDecode for mixed Devanagari and ASCII/Latin lines", async () => {
    const worker = await import("../ocr.worker");
    const mixedChars = " नेपालरस०१२३४५६७८९ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const vocab = Array.from(mixedChars);
    const K = vocab.length + 1;
    const idxOf = (ch: string) => vocab.indexOf(ch) + 1;
    const groups = makeGroups(mixedChars);

    // Augment LM so Devanagari digit '५' and Devanagari letters have strong LM support after space/digits,
    // which would corrupt '2054' -> '20५4' if beamDecode ran on unmasked logProbs.
    const mixedLm = CharLM.fromJSON({
      ...LM_PAYLOAD,
      counts: {
        ...LM_PAYLOAD.counts,
        " ": 12,
        "ल ": 12,
        "ाल ": 12,
        "पाल ": 12,
        "५": 20,
        "0": 4,
        "2": 4,
        "0५": 12,
        "20५": 12,
      },
      ctx_tot: {
        ...LM_PAYLOAD.ctx_tot,
        "": 130,
        " ": 12,
        "ल ": 12,
        "ाल ": 12,
        "पाल ": 12,
        "0": 12,
        "20": 12,
      },
      ctx_typ: {
        ...LM_PAYLOAD.ctx_typ,
        "": 8,
        " ": 1,
        "ल ": 1,
        "ाल ": 1,
        "पाल ": 1,
        "0": 1,
        "20": 1,
      },
      vocab: [...LM_PAYLOAD.vocab, " ", "५", "0", "2"],
    });

    const row = (pairs: Array<[number, number]>) => {
      const r = new Array<number>(K).fill(-6.0);
      for (const [idx, val] of pairs) r[idx] = val;
      return r;
    };

    // 1. Mixed Devanagari + ASCII digits: "नेपार 2054" where 'र' vs 'ल' should be rescued to 'नेपाल'
    //    AND '5' has a stronger competing logit for Devanagari '५' (which greedy locks to ASCII '5',
    //    and masked beamDecode must keep as ASCII '5' -> "नेपाल 2054", never "नेपाल 20५4").
    const nepal2054Data = new Float32Array([
      ...row([[idxOf("न"), 2.0], [0, 0.4]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("े"), 2.0], [0, 0.4]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("प"), 2.0], [0, 0.4]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("ा"), 2.0], [0, 0.4]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("र"), 1.5], [idxOf("ल"), 1.35], [idxOf("l"), 0.8], [0, 0.4]]), // beam rescues 'ल', blocks Latin 'l'
      ...row([[idxOf(" "), 2.2], [0, 0.2]]),
      ...row([[idxOf("2"), 1.5], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("0"), 1.5], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("५"), 1.45], [idxOf("5"), 1.35], [0, 0.5]]), // competing '५' > '5' in ASCII-digit span
      ...row([[0, 2.0]]),
      ...row([[idxOf("4"), 1.5], [0, 0.5]]),
    ]);
    const T1 = nepal2054Data.length / K;
    const greedy1 = decodeAndSummarizeWithProbs(nepal2054Data, T1, K, groups, mixedChars, false);
    const gate1 = evaluateDevanagariScriptGate(greedy1.probs, greedy1.ids, T1, K, groups);
    expect(gate1.allowLm).toBe(true);

    const decoded1 = await worker.decodeLogitsWithOptionalBeam(
      nepal2054Data,
      T1,
      K,
      { chars: mixedChars, groups },
      false,
      async () => mixedLm
    );
    expect(decoded1.text).toBe("नेपाल 2054");

    // 2. Mixed Devanagari + Devanagari digits: "नेपाल २०५४" blocks competing ASCII '5'
    const nepalDevDigitsData = new Float32Array([
      ...row([[idxOf("न"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("े"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("प"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("ा"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("ल"), 1.6], [0, 0.5]]),
      ...row([[idxOf(" "), 2.2], [0, 0.2]]),
      ...row([[idxOf("२"), 1.8], [0, 0.4]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("०"), 1.8], [0, 0.4]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("5"), 1.5], [idxOf("५"), 1.35], [0, 0.4]]), // competing ASCII '5' blocked
      ...row([[0, 2.0]]),
      ...row([[idxOf("४"), 1.8], [0, 0.4]]),
    ]);
    const T2 = nepalDevDigitsData.length / K;
    const decoded2 = await worker.decodeLogitsWithOptionalBeam(
      nepalDevDigitsData,
      T2,
      K,
      { chars: mixedChars, groups },
      false,
      async () => mixedLm
    );
    expect(decoded2.text).toBe("नेपाल २०५४");

    // 3. Mixed Devanagari + Latin span: "नेपाल AB" blocks competing Devanagari chars in locked Latin span
    const nepalLatinData = new Float32Array([
      ...row([[idxOf("न"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("े"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("प"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("ा"), 1.6], [0, 0.5]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("ल"), 1.6], [0, 0.5]]),
      ...row([[idxOf(" "), 2.2], [0, 0.2]]),
      ...row([[idxOf("A"), 1.8], [idxOf("न"), 1.4], [0, 0.4]]),
      ...row([[0, 2.0]]),
      ...row([[idxOf("B"), 1.8], [idxOf("प"), 1.4], [0, 0.4]]),
    ]);
    const T3 = nepalLatinData.length / K;
    const decoded3 = await worker.decodeLogitsWithOptionalBeam(
      nepalLatinData,
      T3,
      K,
      { chars: mixedChars, groups },
      false,
      async () => mixedLm
    );
    expect(decoded3.text).toBe("नेपाल AB");
  });

  it("clears lmPromise on transient failure, suppresses immediate retries during backoff, and recovers after backoff expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

    const { cachesApi } = makeFakeCaches();
    vi.stubGlobal("caches", cachesApi);
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("ne-char5.lm")) {
          attempts++;
          if (attempts <= 2) {
            return new Response(null, { status: 503 });
          }
          return new Response(LM_GZIP_BYTES);
        }
        return new Response(null, { status: 404 });
      })
    );

    vi.resetModules();
    const worker = await import("../ocr.worker");

    // Attempt 1 fails -> enters 5s backoff window
    const res1 = await worker.getLanguageModel("https://example.test/");
    expect(res1).toBeNull();
    expect(attempts).toBe(1);

    // Immediate retry within backoff window is suppressed (no extra network request)
    vi.advanceTimersByTime(worker.LM_RETRY_BASE_MS - 100);
    const suppressed1 = await worker.getLanguageModel("https://example.test/");
    expect(suppressed1).toBeNull();
    expect(attempts).toBe(1);

    // After first backoff expires, attempt 2 fails -> exponential backoff doubles to 2 * LM_RETRY_BASE_MS
    vi.advanceTimersByTime(200);
    const res2 = await worker.getLanguageModel("https://example.test/");
    expect(res2).toBeNull();
    expect(attempts).toBe(2);

    // Still suppressed after only 1 * LM_RETRY_BASE_MS (proving exponential growth)
    vi.advanceTimersByTime(worker.LM_RETRY_BASE_MS);
    const suppressed2 = await worker.getLanguageModel("https://example.test/");
    expect(suppressed2).toBeNull();
    expect(attempts).toBe(2);

    // Once 2 * LM_RETRY_BASE_MS expires, attempt 3 succeeds and caches the loaded CharLM
    vi.advanceTimersByTime(worker.LM_RETRY_BASE_MS + 100);
    const recovered = await worker.getLanguageModel("https://example.test/");
    expect(recovered).not.toBeNull();
    expect(attempts).toBe(3);

    // Subsequent calls reuse cached LM without refetching
    const cached = await worker.getLanguageModel("https://example.test/");
    expect(cached).toBe(recovered);
    expect(attempts).toBe(3);
  });

  it("preloads ne-char5.lm in parallel with getModel and getDetector during page preparation when useLm !== false and skips it when useLm === false", async () => {
    const makeDetSession = () => ({
      inputNames: ["x"],
      outputNames: ["prob"],
      run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
        const [, , nh, nw] = feeds.x.dims;
        const prob = new Float32Array(nh * nw);
        for (let y = Math.floor(nh * 0.3); y < Math.floor(nh * 0.5); y++) {
          for (let x = Math.floor(nw * 0.2); x < Math.floor(nw * 0.8); x++) {
            prob[y * nw + x] = 0.9;
          }
        }
        return { prob: { dims: [1, 1, nh, nw], data: prob } };
      }),
    });

    // Case 1: useLm omitted (default) -> ne-char5.lm fetch starts in parallel before model/det resolve
    const events: string[] = [];
    let releaseModel!: () => void;
    const modelGate = new Promise<void>((r) => {
      releaseModel = r;
    });
    const { cachesApi: caches1 } = makeFakeCaches();
    vi.stubGlobal("caches", caches1);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("glyph-core.int8.onnx")) {
          events.push("model:fetch-start");
          await modelGate;
          return new Response(MODEL_BYTES);
        }
        if (url.endsWith("det.onnx")) {
          events.push("det:fetch-start");
          return new Response(DET_BYTES);
        }
        if (url.endsWith("ne-char5.lm")) {
          events.push("lm:fetch-start");
          releaseModel();
          return new Response(LM_GZIP_BYTES);
        }
        if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
        return new Response(null, { status: 404 });
      })
    );
    detSessionFactory = makeDetSession;

    const { posted: posted1, dispatch: dispatch1 } = await loadWorker();
    await dispatch1({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: makeLineRgba(64, 64),
      width: 64,
      height: 64,
      mode: "auto",
      options: { deskew: false, denoise: false },
    });

    expect(events).toContain("model:fetch-start");
    expect(events).toContain("det:fetch-start");
    expect(events).toContain("lm:fetch-start");
    const done1 = posted1.find((m) => m.type === "done") as { lines?: Array<{ text: string }> } | undefined;
    expect(done1?.lines?.[0]?.text).toBe("नेपाल");

    // Case 2: useLm === false -> skips both preloading and beam decoding
    const fetchedWhenDisabled: string[] = [];
    const { cachesApi: caches2 } = makeFakeCaches();
    vi.stubGlobal("caches", caches2);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetchedWhenDisabled.push(url);
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
        if (url.endsWith("det.onnx")) return new Response(DET_BYTES);
        if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
        if (url.endsWith("ne-char5.lm")) return new Response(LM_GZIP_BYTES);
        return new Response(null, { status: 404 });
      })
    );
    detSessionFactory = makeDetSession;

    const { posted: posted2, dispatch: dispatch2 } = await loadWorker();
    await dispatch2({
      type: "run",
      jobId: 2,
      baseUrl: "https://example.test/",
      rgba: makeLineRgba(64, 64),
      width: 64,
      height: 64,
      mode: "auto",
      options: { deskew: false, denoise: false, useLm: false },
    });

    expect(fetchedWhenDisabled.some((u) => u.endsWith("ne-char5.lm"))).toBe(false);
    const done2 = posted2.find((m) => m.type === "done") as { lines?: Array<{ text: string }> } | undefined;
    expect(done2?.lines?.[0]?.text).toBe("नेपार");
  });
});
