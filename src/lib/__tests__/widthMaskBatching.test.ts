import { describe, expect, it, vi } from "vitest";
import * as ort from "onnxruntime-web/wasm";
import {
  detectCoarseOrientationForWorker,
  infer,
  inferBatch,
  ORIENTATION_PROBE_MAX_WIDTH,
  recognizeBoxes,
} from "../ocr.worker";
import {
  BATCH_MAX_SIZE,
  BATCH_MAX_WIDTH_RATIO,
  BATCH_MAX_WIDTH_SUM,
  SINGLE_THREAD_MAX_BATCH_WIDTH,
  SINGLE_THREAD_MAX_WIDTH_RATIO,
  groupWidthBucketsWithPolicy,
  makeGroups,
  resolveBatchPolicy,
  UNPADDED_CROP,
} from "../recognition";
import { rotateRgbaOrthogonal, type Box } from "../detect";

function makeLogits(B: number, T: number, K: number, tokenIdx: number, confidenceHigh = true): Float32Array {
  const data = new Float32Array(B * T * K);
  const hi = confidenceHigh ? 6 : 0.3;
  const lo = confidenceHigh ? -6 : 0.0;
  data.fill(lo);
  for (let b = 0; b < B; b++) {
    for (let t = 0; t < T; t++) {
      const base = (b * T + t) * K;
      // Emit tokenIdx on step 0, blank on remaining steps
      data[base + (t === 0 ? tokenIdx : 0)] = hi;
    }
  }
  return data;
}

function makeBlankPage(W: number, H: number): Uint8Array {
  return new Uint8Array(W * H).fill(245);
}

describe("ocr.worker width-masked dual-input batching and legacy fallback", () => {
  const chars = "abc";
  const groups = makeGroups(chars);
  const geo = { height: 64, wstretch: 1, wmax: 896 };

  it("passes 1D int64 widths tensor in infer and inferBatch for dual-input sessions", async () => {
    const calls: { keys: string[]; imageDims: readonly number[]; widthsType: string; widthsDims: readonly number[]; widthsData: bigint[] }[] = [];
    const session = {
      inputNames: ["image", "widths"],
      outputNames: ["logits"],
      run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
        calls.push({
          keys: Object.keys(feeds).sort(),
          imageDims: [...feeds.image.dims],
          widthsType: feeds.widths.type,
          widthsDims: [...feeds.widths.dims],
          widthsData: Array.from(feeds.widths.data as BigInt64Array),
        });
        const [B, , , bucketW] = feeds.image.dims;
        const T = Math.ceil(bucketW / 4);
        const K = chars.length + 1;
        return {
          logits: {
            dims: [B, T, K],
            data: makeLogits(B, T, K, 1),
            dispose: vi.fn(),
          } as unknown as ort.Tensor,
        };
      }),
    } as unknown as ort.InferenceSession;

    const model = { session, chars, groups, geo };

    // Single-line infer
    const single = await infer(model, new Float32Array(64 * 100).fill(0.5), 100, false);
    expect(single.text).toBe("a");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      keys: ["image", "widths"],
      imageDims: [1, 1, 64, 100],
      widthsType: "int64",
      widthsDims: [1],
      widthsData: [100n],
    });

    // Multi-line inferBatch with right-padding
    const crops = [
      { data: new Float32Array(64 * 96).fill(0.4), outW: 96, relaxOrtho: false },
      { data: new Float32Array(64 * 108).fill(0.5), outW: 108, relaxOrtho: false },
      { data: new Float32Array(64 * 120).fill(0.6), outW: 120, relaxOrtho: true },
    ];
    const batchRes = await inferBatch(model, crops, 120);
    expect(batchRes).toHaveLength(3);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({
      keys: ["image", "widths"],
      imageDims: [3, 1, 64, 120],
      widthsType: "int64",
      widthsDims: [3],
      widthsData: [96n, 108n, 120n],
    });
  });

  it("batches width-bucketed crops with widths in recognizeBoxes for dual-input sessions when numThreads > 1 (primary + retry)", async () => {
    const prevThreads = ort.env.wasm.numThreads;
    ort.env.wasm.numThreads = 4;
    try {
      const recorded: { dims: readonly number[]; widths: bigint[] }[] = [];
      const session = {
        inputNames: ["image", "widths"],
        outputNames: ["logits"],
        run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
          recorded.push({
            dims: [...feeds.image.dims],
            widths: Array.from(feeds.widths.data as BigInt64Array),
          });
          const [B, , , bucketW] = feeds.image.dims;
          const T = Math.ceil(bucketW / 4);
          const K = chars.length + 1;
          // Return low confidence on primary pass so padded retry pass also triggers
          const highConf = recorded.length > 1;
          return {
            logits: {
              dims: [B, T, K],
              data: makeLogits(B, T, K, 2, highConf),
              dispose: vi.fn(),
            } as unknown as ort.Tensor,
          };
        }),
      } as unknown as ort.InferenceSession;

      const model = { session, chars, groups, geo };
      const page = makeBlankPage(400, 200);
      // Three boxes with similar aspect ratios (within 1.25x width ratio) -> single width bucket of size 3
      const boxes: Box[] = [
        [10, 10, 100, 40],
        [10, 60, 110, 40],
        [10, 110, 120, 40],
      ];
      const results = await recognizeBoxes(
        model,
        page,
        400,
        200,
        boxes.map((box) => ({ box, isTableCell: false, padding: UNPADDED_CROP })),
        0
      );

      expect(results).not.toBeNull();
      expect(results).toHaveLength(3);
      // Primary pass: 1 batched call of size 3; Retry pass: 1 batched call of size 3
      expect(recorded).toHaveLength(2);
      expect(recorded[0].dims[0]).toBe(3);
      expect(recorded[0].widths).toEqual([160n, 176n, 192n]);
      expect(recorded[0].dims[3]).toBe(192);
      expect(recorded[1].dims[0]).toBe(3);
      expect(recorded[1].widths.length).toBe(3);
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("resolveBatchPolicy and groupWidthBucketsWithPolicy gate on widths support, numThreads, and WebGPU", () => {
    const dualSession = { inputNames: ["image", "widths"] };
    const legacySession = { inputNames: ["image"] };

    const legacyPolicy = resolveBatchPolicy(legacySession, { env: { wasm: { numThreads: 4 } } });
    expect(legacyPolicy.maxBatchSize).toBe(1);
    expect(legacyPolicy.narrowMaxBatchSize).toBe(1);

    const mtPolicy = resolveBatchPolicy(dualSession, { env: { wasm: { numThreads: 4 } } });
    expect(mtPolicy.maxBatchSize).toBe(BATCH_MAX_SIZE);
    expect(mtPolicy.maxWidthRatio).toBe(BATCH_MAX_WIDTH_RATIO);

    const gpuPolicy = resolveBatchPolicy(dualSession, { env: { wasm: { numThreads: 1 } } }, { executionProvider: "webgpu" });
    expect(gpuPolicy.maxBatchSize).toBe(BATCH_MAX_SIZE);
    expect(gpuPolicy.maxWidthRatio).toBe(BATCH_MAX_WIDTH_RATIO);

    const stPolicy = resolveBatchPolicy(dualSession, { env: { wasm: { numThreads: 1 } } });
    expect(stPolicy.maxBatchSize).toBe(1);
    expect(stPolicy.narrowMaxWidth).toBe(SINGLE_THREAD_MAX_BATCH_WIDTH);
    expect(stPolicy.narrowMaxWidthRatio).toBe(SINGLE_THREAD_MAX_WIDTH_RATIO);
    expect(resolveBatchPolicy(dualSession, {})).toEqual(stPolicy);

    const mixed = [
      { id: 0, outW: 120 },
      { id: 1, outW: 124 }, // within 1.05 of 120 -> batched with id 0
      { id: 2, outW: 140 }, // > 120 * 1.05 (126) -> separate narrow bucket
      { id: 3, outW: 240 }, // wide -> batch=1 on numThreads=1
      { id: 4, outW: 244 }, // wide -> batch=1 on numThreads=1
    ];

    expect(groupWidthBucketsWithPolicy(mixed, stPolicy).map((b) => b.items.map((x) => x.id))).toEqual([
      [0, 1],
      [2],
      [3],
      [4],
    ]);
    expect(groupWidthBucketsWithPolicy(mixed, mtPolicy).map((b) => b.items.map((x) => x.id))).toEqual([
      [0, 1, 2],
      [3, 4],
    ]);
    const legacyBuckets = groupWidthBucketsWithPolicy(mixed, legacyPolicy);
    expect(legacyBuckets).toHaveLength(mixed.length);
    expect(legacyBuckets.every((b) => b.items.length === 1)).toBe(true);
  });

  it("keeps wide crops (outW > 160) at batch=1 on primary and pad-TTA retry passes when numThreads <= 1 or omitted", async () => {
    const prevThreads = ort.env.wasm.numThreads;
    try {
      for (const threads of [1, undefined] as const) {
        ort.env.wasm.numThreads = threads;
        const recorded: { dims: readonly number[]; widths: bigint[] }[] = [];
        const session = {
          inputNames: ["image", "widths"],
          outputNames: ["logits"],
          run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
            recorded.push({
              dims: [...feeds.image.dims],
              widths: Array.from(feeds.widths.data as BigInt64Array),
            });
            const [B, , , bucketW] = feeds.image.dims;
            const T = Math.ceil(bucketW / 4);
            const K = chars.length + 1;
            // First 3 calls are primary pass (low confidence) -> trigger 3 retry calls
            const highConf = recorded.length > 3;
            return {
              logits: {
                dims: [B, T, K],
                data: makeLogits(B, T, K, 2, highConf),
                dispose: vi.fn(),
              } as unknown as ort.Tensor,
            };
          }),
        } as unknown as ort.InferenceSession;

        const model = { session, chars, groups, geo };
        const page = makeBlankPage(400, 200);
        // Primary outWs: 240, 248, 256; Retry outWs: 203, 208, 213 (all > 160)
        const boxes: Box[] = [
          [10, 10, 150, 40],
          [10, 60, 155, 40],
          [10, 110, 160, 40],
        ];
        const results = await recognizeBoxes(
          model,
          page,
          400,
          200,
          boxes.map((box) => ({ box, isTableCell: false, padding: UNPADDED_CROP })),
          0
        );

        expect(results).not.toBeNull();
        expect(results).toHaveLength(3);
        expect(recorded).toHaveLength(6);
        for (const call of recorded) {
          expect(call.dims[0]).toBe(1);
          expect(call.widths).toHaveLength(1);
        }
        expect(recorded.slice(0, 3).map((c) => c.dims[3])).toEqual([240, 248, 256]);
        expect(recorded.slice(3, 6).map((c) => c.dims[3])).toEqual([203, 208, 213]);
      }
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("batches narrow crops (outW <= 160) within 1.05 ratio when numThreads = 1 on primary and pad-TTA retry passes", async () => {
    const prevThreads = ort.env.wasm.numThreads;
    ort.env.wasm.numThreads = 1;
    try {
      const recorded: { dims: readonly number[]; widths: bigint[] }[] = [];
      const session = {
        inputNames: ["image", "widths"],
        outputNames: ["logits"],
        run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
          recorded.push({
            dims: [...feeds.image.dims],
            widths: Array.from(feeds.widths.data as BigInt64Array),
          });
          const [B, , , bucketW] = feeds.image.dims;
          const T = Math.ceil(bucketW / 4);
          const K = chars.length + 1;
          // First 2 calls are primary buckets (low confidence) -> trigger 2 retry buckets
          const highConf = recorded.length > 2;
          return {
            logits: {
              dims: [B, T, K],
              data: makeLogits(B, T, K, 2, highConf),
              dispose: vi.fn(),
            } as unknown as ort.Tensor,
          };
        }),
      } as unknown as ort.InferenceSession;

      const model = { session, chars, groups, geo };
      const page = makeBlankPage(400, 200);
      // Primary outWs: 120, 123 (<= 126 -> batched), 144 (> 126 -> separate bucket)
      // Retry outWs: 123, 125 (<= 129.15 -> batched), 139 (> 129.15 -> separate bucket)
      const boxes: Box[] = [
        [10, 10, 75, 40],
        [10, 60, 77, 40],
        [10, 110, 90, 40],
      ];
      const results = await recognizeBoxes(
        model,
        page,
        400,
        200,
        boxes.map((box) => ({ box, isTableCell: false, padding: UNPADDED_CROP })),
        0
      );

      expect(results).not.toBeNull();
      expect(results).toHaveLength(3);
      expect(recorded).toHaveLength(4);
      expect(recorded[0].widths).toEqual([120n, 123n]);
      expect(recorded[1].widths).toEqual([144n]);
      expect(recorded[2].widths).toEqual([123n, 125n]);
      expect(recorded[3].widths).toEqual([139n]);
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("falls back to unpadded batch-1 execution in recognizeBoxes for legacy single-input sessions", async () => {
    const recorded: { keys: string[]; dims: readonly number[] }[] = [];
    const session = {
      inputNames: ["image"],
      outputNames: ["logits"],
      run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
        recorded.push({
          keys: Object.keys(feeds),
          dims: [...feeds.image.dims],
        });
        const [B, , , bucketW] = feeds.image.dims;
        const T = Math.ceil(bucketW / 4);
        const K = chars.length + 1;
        // Return low confidence on primary calls (first 3) so retry pass also executes
        const highConf = recorded.length > 3;
        return {
          logits: {
            dims: [B, T, K],
            data: makeLogits(B, T, K, 1, highConf),
            dispose: vi.fn(),
          } as unknown as ort.Tensor,
        };
      }),
    } as unknown as ort.InferenceSession;

    const model = { session, chars, groups, geo };
    const page = makeBlankPage(400, 200);
    const boxes: Box[] = [
      [10, 10, 100, 40],
      [10, 60, 110, 40],
      [10, 110, 120, 40],
    ];
    const results = await recognizeBoxes(
      model,
      page,
      400,
      200,
      boxes.map((box) => ({ box, isTableCell: false, padding: UNPADDED_CROP })),
      0
    );

    expect(results).not.toBeNull();
    expect(results).toHaveLength(3);
    // 3 primary calls + 3 retry calls = 6 unpadded batch-1 calls
    expect(recorded).toHaveLength(6);
    for (const call of recorded) {
      expect(call.keys).toEqual(["image"]);
      expect(call.dims[0]).toBe(1);
    }
    // Primary widths match exact crop outWs without padding to bucket max
    expect(recorded.slice(0, 3).map((c) => c.dims[3])).toEqual([160, 176, 192]);
  });
});

/** Draws synthetic Devanagari-like horizontal text lines (heavy top shirorekha + lighter lower stems)
 *  on a clean paper RGBA page for coarse orientation worker tests. */
function makeShirorekhaRgba(w: number, h: number, lineCount = 8): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    rgba[off] = 246;
    rgba[off + 1] = 246;
    rgba[off + 2] = 246;
    rgba[off + 3] = 255;
  }
  const padX = Math.round(w * 0.08);
  const padY = Math.round(h * 0.08);
  const usableH = h - 2 * padY;
  const linePitch = Math.max(24, Math.floor(usableH / lineCount));
  const lineH = Math.max(12, Math.floor(linePitch * 0.45));
  const barH = Math.max(4, Math.floor(lineH * 0.3));

  for (let li = 0; li < lineCount; li++) {
    const ly = padY + li * linePitch;
    if (ly + lineH >= h - padY) break;
    for (let x = padX; x < w - padX; x++) {
      const rel = x - padX + li * 17;
      if (rel % 52 >= 40) continue;
      for (let dy = 0; dy < barH; dy++) {
        const y = ly + dy;
        const off = (y * w + x) * 4;
        rgba[off] = 25;
        rgba[off + 1] = 25;
        rgba[off + 2] = 25;
      }
      if (rel % 11 < 2) {
        for (let dy = barH; dy < lineH; dy++) {
          const y = ly + dy;
          const off = (y * w + x) * 4;
          rgba[off] = 40;
          rgba[off + 1] = 40;
          rgba[off + 2] = 40;
        }
      }
    }
  }
  return rgba;
}

describe("detectCoarseOrientationForWorker paired batching, early exit, and probe width cap", () => {
  const chars = "कखगघ";
  const groups = makeGroups(chars);
  const K = chars.length + 1;

  function makeOrientationSession(options: {
    dualInput: boolean;
    decisive: boolean;
  }) {
    const calls: { dims: readonly number[]; widths?: bigint[] }[] = [];
    const session = {
      inputNames: options.dualInput ? ["image", "widths"] : ["image"],
      outputNames: ["logits"],
      run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
        const image = feeds.image;
        const [B, , H, W] = image.dims;
        calls.push({
          dims: [...image.dims],
          widths: feeds.widths ? Array.from(feeds.widths.data as BigInt64Array) : undefined,
        });
        const data = image.data as Float32Array;
        const T = Math.max(4, Math.ceil(W / 4));
        const out = new Float32Array(B * T * K).fill(-6);
        const plane = H * W;
        const mid = H >> 1;

        for (let b = 0; b < B; b++) {
          let topInk = 0;
          let botInk = 0;
          const baseOff = b * plane;
          for (let y = 0; y < H; y++) {
            const rowOff = baseOff + y * W;
            for (let x = 0; x < W; x++) {
              const darkness = Math.max(0, 0.85 - data[rowOff + x]);
              if (y < mid) topInk += darkness;
              else botInk += darkness;
            }
          }
          const upright = topInk > botInk * 1.15;
          for (let t = 0; t < T; t++) {
            const cell = (b * T + t) * K;
            if (t < 4) {
              if (options.decisive) {
                if (upright) {
                  out[cell + (t + 1)] = 6; // high-confidence 4-char "कखगघ"
                } else {
                  out.fill(0.0, cell, cell + K);
                  out[cell + 0] = 0.2;
                  out[cell + (t + 1)] = 0.3; // low-confidence opposite strip
                }
              } else {
                // Ambiguous probe: 4 chars, moderate confidence (below 0.85 early-exit floor),
                // but still favors upright over upside-down for selectCoarseOrientation across 3 probes.
                out.fill(0.0, cell, cell + K);
                if (upright) {
                  out[cell + (t + 1)] = 2.0; // conf ~ 0.65 (< 0.85)
                } else {
                  out[cell + 0] = 0.2;
                  out[cell + (t + 1)] = 0.3; // conf ~ 0.28
                }
              }
            } else {
              out[cell + 0] = 6; // blank tail
            }
          }
        }

        return {
          logits: {
            dims: [B, T, K],
            data: out,
            dispose: vi.fn(),
          } as unknown as ort.Tensor,
        };
      }),
    } as unknown as ort.InferenceSession;

    return { session, calls };
  }

  it("batches [stripA, stripB] via inferBatch and stops after 1 call on decisive upright and rotated pages", async () => {
    const prevThreads = ort.env.wasm.numThreads;
    ort.env.wasm.numThreads = 4;
    try {
      const baseW = 520;
      const baseH = 680;
      const upright = makeShirorekhaRgba(baseW, baseH, 8);
      const geo = { height: 64, wstretch: 1, wmax: 1536 };

      for (const { inputRot, expectedFix } of [
        { inputRot: 0 as const, expectedFix: 0 as const },
        { inputRot: 90 as const, expectedFix: 270 as const },
        { inputRot: 180 as const, expectedFix: 180 as const },
        { inputRot: 270 as const, expectedFix: 90 as const },
      ]) {
        const rotated =
          inputRot === 0
            ? { rgba: upright, width: baseW, height: baseH }
            : rotateRgbaOrthogonal(upright, baseW, baseH, inputRot);
        const { session, calls } = makeOrientationSession({ dualInput: true, decisive: true });
        const model = { session, chars, groups, geo };

        const rot = await detectCoarseOrientationForWorker(
          rotated.rgba,
          rotated.width,
          rotated.height,
          Promise.resolve(model),
          0
        );

        expect(rot).toBe(expectedFix);
        expect(calls).toHaveLength(1);
        expect(calls[0].dims[0]).toBe(2);
        expect(calls[0].dims[3]).toBeLessThanOrEqual(ORIENTATION_PROBE_MAX_WIDTH);
        expect(calls[0].widths).toEqual([BigInt(calls[0].dims[3]), BigInt(calls[0].dims[3])]);
        expect(2 * calls[0].dims[3]).toBeLessThanOrEqual(BATCH_MAX_WIDTH_SUM);
      }
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("evaluates all 3 paired probes when probe 1 is not decisive and delegates to selectCoarseOrientation", async () => {
    const prevThreads = ort.env.wasm.numThreads;
    ort.env.wasm.numThreads = 4;
    try {
      const upright = makeShirorekhaRgba(520, 680, 8);
      const flipped = rotateRgbaOrthogonal(upright, 520, 680, 180);
      const { session, calls } = makeOrientationSession({ dualInput: true, decisive: false });
      const model = { session, chars, groups, geo: { height: 64, wstretch: 1, wmax: 1536 } };

      const rot = await detectCoarseOrientationForWorker(
        flipped.rgba,
        flipped.width,
        flipped.height,
        Promise.resolve(model),
        0
      );

      expect(rot).toBe(180);
      expect(calls).toHaveLength(3);
      for (const call of calls) {
        expect(call.dims[0]).toBe(2);
        expect(call.dims[3]).toBeLessThanOrEqual(ORIENTATION_PROBE_MAX_WIDTH);
      }
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("falls back to sequential batch=1 infer on single-threaded WASM when outW exceeds narrowMaxWidth and caps probe width at 640px", async () => {
    const prevThreads = ort.env.wasm.numThreads;
    ort.env.wasm.numThreads = 1;
    try {
      // Wide landscape page with thin horizontal lines so raw computeOutWidth would exceed 1536px
      const widePage = makeShirorekhaRgba(960, 420, 10);
      const { session, calls } = makeOrientationSession({ dualInput: true, decisive: true });
      const model = { session, chars, groups, geo: { height: 64, wstretch: 1, wmax: 1536 } };

      const rot = await detectCoarseOrientationForWorker(
        widePage,
        960,
        420,
        Promise.resolve(model),
        0
      );

      expect(rot).toBe(0);
      // Early-exit still stops after probe 1, using 2 sequential batch=1 calls (stripA, stripB)
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call.dims[0]).toBe(1);
        expect(call.dims[3]).toBeGreaterThan(SINGLE_THREAD_MAX_BATCH_WIDTH);
        expect(call.dims[3]).toBeLessThanOrEqual(ORIENTATION_PROBE_MAX_WIDTH);
      }
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });
});
