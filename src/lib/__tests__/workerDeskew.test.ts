import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimateRgbaSkew, flatten, MIN_DESKEW_ANGLE_DEG, rotateRgbaBounded } from "../detect";
import { LIMITS } from "../limits";
import { OcrClient } from "../ocrClient";
import { detectTables } from "../table";

const CHARSET_JSON = JSON.stringify({
  chars: "abc",
  geometry: { height: 64, wstretch: 1, wmax: 896 },
});
const CHARSET_BYTES = new TextEncoder().encode(CHARSET_JSON);
const MODEL_BYTES = new Uint8Array([1]);
const DET_BYTES = new Uint8Array([2]);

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
  ],
};

vi.mock("../../../models.lock.json", () => ({
  default: testManifest,
}));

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
    create: async (buffer: ArrayBuffer) => {
      const byte = new Uint8Array(buffer)[0];
      if (byte === 2) {
        return {
          inputNames: ["x"],
          outputNames: ["prob"],
          run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
            const [, , nh, nw] = feeds.x.dims;
            const prob = new Float32Array(nh * nw);
            for (let y = Math.floor(nh * 0.3); y < Math.floor(nh * 0.45); y++) {
              for (let x = Math.floor(nw * 0.2); x < Math.floor(nw * 0.8); x++) {
                prob[y * nw + x] = 0.9;
              }
            }
            return { prob: { dims: [1, 1, nh, nw], data: prob } };
          }),
        };
      }
      return {
        inputNames: ["input"],
        outputNames: ["output"],
        run: vi.fn(async () => ({
          output: { dims: [1, 2, 4], data: new Float32Array([-5, 5, -5, -5, 5, -5, -5, -5]) },
        })),
      };
    },
  },
}));

/** Generates a synthetic RGBA document tilted clockwise by `angleDeg`, with optional half-page shadow and corner markers. */
function makeTiltedRgba(
  w: number,
  h: number,
  angleDeg: number,
  options?: { halfPageShadow?: boolean; cornerMarkers?: boolean }
): { rgba: Uint8ClampedArray; markerCenters: [number, number][] } {
  const data = new Uint8ClampedArray(w * h * 4);
  const halfShadow = options?.halfPageShadow ?? false;
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const bg = halfShadow
        ? x < w * 0.5
          ? Math.round(90 + (60 * x) / (w * 0.5))
          : 245
        : 248;
      const off = (rowOff + x) * 4;
      data[off] = bg;
      data[off + 1] = bg;
      data[off + 2] = bg;
      data[off + 3] = 255;
    }
  }

  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = w * 0.5;
  const cy = h * 0.5;
  const lineSpacing = Math.max(24, Math.round(h / 14));
  const strokeH = Math.max(4, Math.round(h / 160));
  const halfTextW = w * 0.34;
  const halfTextH = h * 0.34;

  for (let ly = -halfTextH; ly <= halfTextH; ly += lineSpacing) {
    for (let dy = 0; dy < strokeH; dy++) {
      for (let lx = -halfTextW; lx <= halfTextW; lx += 1) {
        if (Math.floor((lx + halfTextW) / Math.max(6, Math.round(w / 80))) % 4 === 0) continue;
        const rx = Math.round(cx + lx * cos - (ly + dy) * sin);
        const ry = Math.round(cy + lx * sin + (ly + dy) * cos);
        if (rx >= 0 && rx < w && ry >= 0 && ry < h) {
          const off = (ry * w + rx) * 4;
          const ink = Math.max(10, data[off] - 85);
          data[off] = ink;
          data[off + 1] = ink;
          data[off + 2] = ink;
        }
      }
    }
  }

  const markerSize = Math.max(16, Math.round(Math.min(w, h) * 0.02));
  const inset = Math.max(8, Math.round(markerSize * 0.5));
  const markerCenters: [number, number][] = [
    [inset + markerSize / 2, inset + markerSize / 2],
    [w - inset - markerSize / 2, inset + markerSize / 2],
    [inset + markerSize / 2, h - inset - markerSize / 2],
    [w - inset - markerSize / 2, h - inset - markerSize / 2],
  ];

  if (options?.cornerMarkers) {
    for (const [mx, my] of markerCenters) {
      const x0 = Math.max(0, Math.floor(mx - markerSize / 2));
      const y0 = Math.max(0, Math.floor(my - markerSize / 2));
      const x1 = Math.min(w, Math.ceil(mx + markerSize / 2));
      const y1 = Math.min(h, Math.ceil(my + markerSize / 2));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * w + x) * 4;
          data[off] = 15;
          data[off + 1] = 15;
          data[off + 2] = 15;
        }
      }
    }
  }

  return { rgba: data, markerCenters };
}

function hasDarkInkNear(rgba: Uint8ClampedArray, w: number, h: number, cx: number, cy: number, radius = 8): boolean {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const x1 = Math.min(w - 1, Math.ceil(cx + radius));
  const y1 = Math.min(h - 1, Math.ceil(cy + radius));
  let darkCount = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (rgba[(y * w + x) * 4] < 80) darkCount++;
    }
  }
  return darkCount >= 10;
}

describe("worker RGBA deskew helpers (estimateRgbaSkew & rotateRgbaBounded)", () => {
  it("recovers skew and preserves all 4 corner markers within LIMITS on a 1600x2200 skewed page", () => {
    const { rgba, markerCenters } = makeTiltedRgba(1600, 2200, 10, { cornerMarkers: true });
    const skew = estimateRgbaSkew(rgba, 1600, 2200, 15);
    expect(Math.abs(skew - 10)).toBeLessThan(0.75);

    const out = rotateRgbaBounded(rgba, 1600, 2200, -skew, 255);
    expect(out.width).toBeGreaterThan(1600);
    expect(out.width).toBeLessThanOrEqual(LIMITS.renderSide);
    expect(out.height).toBeLessThanOrEqual(LIMITS.renderSide);
    expect(out.width * out.height).toBeLessThanOrEqual(LIMITS.renderPixels);

    const rad = (-skew * Math.PI) / 180;
    const rotW = Math.ceil(1600 * Math.abs(Math.cos(rad)) + 2200 * Math.abs(Math.sin(rad)));
    const rotH = Math.ceil(1600 * Math.abs(Math.sin(rad)) + 2200 * Math.abs(Math.cos(rad)));
    const drawScale = Math.min(1, out.width / rotW, out.height / rotH);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    for (const [mx, my] of markerCenters) {
      const dx = mx - 800;
      const dy = my - 1100;
      const px = out.width / 2 + drawScale * (dx * cos - dy * sin);
      const py = out.height / 2 + drawScale * (dx * sin + dy * cos);
      expect(hasDarkInkNear(out.rgba, out.width, out.height, px, py)).toBe(true);
    }
  });

  it("recovers skew within 0.5° under a strong half-page shadow gradient", () => {
    const { rgba } = makeTiltedRgba(800, 600, 8.5, { halfPageShadow: true });
    const skew = estimateRgbaSkew(rgba, 800, 600, 15);
    expect(Math.abs(skew - 8.5)).toBeLessThanOrEqual(0.5);
  });

  function makeSyntheticTableRgba(
    W: number,
    H: number,
    rows: number,
    cols: number,
    borderPx: number,
    angleDeg: number
  ): { rgba: Uint8ClampedArray; width: number; height: number } {
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      rgba[i * 4] = 248;
      rgba[i * 4 + 1] = 248;
      rgba[i * 4 + 2] = 248;
      rgba[i * 4 + 3] = 255;
    }
    const x0 = 150;
    const x1 = W - 150;
    const y0 = 120;
    const y1 = H - 120;
    const xs = Array.from({ length: cols + 1 }, (_, c) => Math.round(x0 + (c * (x1 - x0)) / cols));
    const ys = Array.from({ length: rows + 1 }, (_, r) => Math.round(y0 + (r * (y1 - y0)) / rows));
    const drawRect = (rx0: number, ry0: number, rx1: number, ry1: number, val: number) => {
      for (let y = Math.max(0, ry0); y <= Math.min(H - 1, ry1); y++) {
        for (let x = Math.max(0, rx0); x <= Math.min(W - 1, rx1); x++) {
          const off = (y * W + x) * 4;
          rgba[off] = val;
          rgba[off + 1] = val;
          rgba[off + 2] = val;
        }
      }
    };
    for (const y of ys) drawRect(xs[0], y, xs[cols] + borderPx - 1, y + borderPx - 1, 25);
    for (const x of xs) drawRect(x, ys[0], x + borderPx - 1, ys[rows] + borderPx - 1, 25);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = Math.round((xs[c] + xs[c + 1]) / 2);
        const cy = Math.round((ys[r] + ys[r + 1]) / 2);
        drawRect(cx - 50, cy - 10, cx + 50, cy + 10, 35);
      }
    }
    if (angleDeg === 0) return { rgba, width: W, height: H };
    return rotateRgbaBounded(rgba, W, H, angleDeg, 248);
  }

  it("recovers 2000x1200 4x4 bordered tables with 1px and 2px rules at 0.25°, 0.35°, and 0.45° without bogus merges or clamped crops", () => {
    for (const borderPx of [1, 2]) {
      for (const deg of [0.25, 0.35, 0.45]) {
        const img = makeSyntheticTableRgba(2000, 1200, 4, 4, borderPx, deg);
        const skew = estimateRgbaSkew(img.rgba, img.width, img.height, 15);
        expect(Math.abs(skew)).toBeGreaterThanOrEqual(MIN_DESKEW_ANGLE_DEG);
        expect(Math.abs(skew - deg)).toBeLessThanOrEqual(0.15);

        const deskewed = rotateRgbaBounded(img.rgba, img.width, img.height, -skew, 255);
        const lum = new Float32Array(deskewed.width * deskewed.height);
        for (let i = 0; i < lum.length; i++) lum[i] = deskewed.rgba[i * 4];
        const { fl } = flatten(lum, deskewed.width, deskewed.height);
        const { tables } = detectTables(fl, deskewed.width, deskewed.height);

        expect(tables).toHaveLength(1);
        expect(tables[0].rows).toBe(4);
        expect(tables[0].cols).toBe(4);
        expect(tables[0].cells).toHaveLength(16);
        for (const cell of tables[0].cells) {
          expect(cell.rowSpan).toBe(1);
          expect(cell.colSpan).toBe(1);
          expect(cell.cropBoxes).toHaveLength(1);
          expect(cell.cropClampedX).toEqual([false]);
          expect(cell.cropClampedY).toEqual([false]);
        }
      }
    }
  });

  it("returns 0 on an upright 0.0° 2000x1200 page", () => {
    const img = makeSyntheticTableRgba(2000, 1200, 4, 4, 2, 0);
    expect(estimateRgbaSkew(img.rgba, img.width, img.height, 15)).toBe(0);
  });
});

describe("ocr.worker prepared deskew message protocol", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
      if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
      if (url.endsWith("det.onnx")) return new Response(DET_BYTES);
      return new Response(null, { status: 404 });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function loadWorker() {
    vi.resetModules();
    const posted: Array<{ msg: Record<string, unknown>; transfer?: Transferable[] }> = [];
    const fakeSelf: Record<string, unknown> = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>, transfer?: Transferable[]) => {
        posted.push({ msg, transfer });
      }),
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

  it("posts a transferable prepared message before lines when deskew is enabled on a skewed page", async () => {
    const { posted, dispatch } = await loadWorker();
    const { rgba } = makeTiltedRgba(600, 800, 9);

    await dispatch({
      type: "run",
      jobId: 1,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: 600,
      height: 800,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    const preparedIdx = posted.findIndex((p) => p.msg.type === "prepared");
    const doneIdx = posted.findIndex((p) => p.msg.type === "done");
    expect(preparedIdx).toBeGreaterThanOrEqual(0);
    expect(doneIdx).toBeGreaterThan(preparedIdx);

    const prepared = posted[preparedIdx];
    expect(prepared.msg.jobId).toBe(1);
    expect(Math.abs((prepared.msg.deskewAngle as number) - 9)).toBeLessThan(0.75);
    expect(prepared.msg.width as number).toBeGreaterThan(600);
    expect(prepared.msg.height as number).toBeGreaterThan(800);
    expect((prepared.msg.rgba as ArrayBuffer).byteLength).toBe(
      (prepared.msg.width as number) * (prepared.msg.height as number) * 4
    );
    expect(prepared.transfer).toEqual([prepared.msg.rgba]);
  });

  it("skips deskew and does not post prepared when deskew is false", async () => {
    const { posted, dispatch } = await loadWorker();
    const { rgba } = makeTiltedRgba(600, 800, 9);

    await dispatch({
      type: "run",
      jobId: 2,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: 600,
      height: 800,
      mode: "auto",
      options: { deskew: false, denoise: true },
    });

    expect(posted.some((p) => p.msg.type === "prepared")).toBe(false);
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });

  it("skips deskew and does not post prepared on an upright 0.0° page when deskew is true", async () => {
    const { posted, dispatch } = await loadWorker();
    const { rgba } = makeTiltedRgba(800, 600, 0);

    await dispatch({
      type: "run",
      jobId: 3,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: 800,
      height: 600,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    expect(posted.some((p) => p.msg.type === "prepared")).toBe(false);
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });

  it("deskews and posts prepared with toSource on a sub-0.5° tilted page", async () => {
    const { posted, dispatch } = await loadWorker();
    const { rgba } = makeTiltedRgba(1600, 1000, 0.35);

    await dispatch({
      type: "run",
      jobId: 4,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: 1600,
      height: 1000,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    const prepared = posted.find((p) => p.msg.type === "prepared");
    expect(prepared).toBeDefined();
    expect(Math.abs((prepared!.msg.deskewAngle as number) - 0.35)).toBeLessThanOrEqual(0.15);
    expect(prepared!.msg.toSource).toBeDefined();
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });
});

describe("OcrClient onPrepared routing and stale jobId filtering", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("delivers prepared messages for active jobId and discards stale jobIds", () => {
    let workerInstance: { onmessage: ((ev: MessageEvent) => void) | null; postMessage: ReturnType<typeof vi.fn> } | null = null;
    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage = vi.fn();
      constructor() {
        workerInstance = this;
      }
    }
    vi.stubGlobal("Worker", MockWorker);

    const client = new OcrClient();
    const onPrepared1 = vi.fn();
    const onPrepared2 = vi.fn();

    const job1 = client.run(
      { rgba: new ArrayBuffer(16), width: 2, height: 2 },
      "auto",
      {
        onStatus: () => {},
        onPrepared: onPrepared1,
        onLine: () => {},
        onTable: () => {},
        onDone: () => {},
        onError: () => {},
      },
      { deskew: true }
    );

    const job2 = client.run(
      { rgba: new ArrayBuffer(16), width: 2, height: 2 },
      "auto",
      {
        onStatus: () => {},
        onPrepared: onPrepared2,
        onLine: () => {},
        onTable: () => {},
        onDone: () => {},
        onError: () => {},
      },
      { deskew: true }
    );

    const buf1 = new ArrayBuffer(16);
    const buf2 = new ArrayBuffer(32);
    workerInstance!.onmessage!({
      data: { type: "prepared", jobId: job1, deskewAngle: 5, width: 2, height: 2, rgba: buf1 },
    } as MessageEvent);
    workerInstance!.onmessage!({
      data: { type: "prepared", jobId: job2, deskewAngle: -4.2, width: 4, height: 2, rgba: buf2 },
    } as MessageEvent);

    expect(onPrepared1).not.toHaveBeenCalled();
    expect(onPrepared2).toHaveBeenCalledTimes(1);
    expect(onPrepared2).toHaveBeenCalledWith({
      deskewAngle: -4.2,
      width: 4,
      height: 2,
      rgba: buf2,
    });
  });
});
