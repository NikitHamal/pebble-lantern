import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CharLMPayload } from "../lm";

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
    create: async () => ({
      inputNames: ["image"],
      outputNames: ["logits"],
      run: async () => ({ logits: recLogitsFactory() }),
    }),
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
});

afterEach(() => {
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
});
