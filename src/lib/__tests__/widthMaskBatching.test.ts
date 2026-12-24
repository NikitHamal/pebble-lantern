import { describe, expect, it, vi } from "vitest";
import * as ort from "onnxruntime-web/wasm";
import { infer, inferBatch, recognizeBoxes } from "../ocr.worker";
import {
  BATCH_MAX_SIZE,
  BATCH_MAX_WIDTH_RATIO,
  SINGLE_THREAD_MAX_BATCH_WIDTH,
  SINGLE_THREAD_MAX_WIDTH_RATIO,
  groupWidthBucketsWithPolicy,
  makeGroups,
  resolveBatchPolicy,
  UNPADDED_CROP,
} from "../recognition";
import type { Box } from "../detect";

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
      expect(recorded[0].widths).toEqual([146n, 159n, 173n]);
      expect(recorded[0].dims[3]).toBe(173);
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
        // Primary outWs: 213, 219, 226; Retry outWs: 203, 208, 213 (all > 160)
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
        expect(recorded.slice(0, 3).map((c) => c.dims[3])).toEqual([213, 219, 226]);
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
      // Primary outWs: 113, 115 (batched), 133 (more than 5% wider -> separate bucket)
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
      expect(recorded[0].widths).toEqual([113n, 115n]);
      expect(recorded[1].widths).toEqual([133n]);
      expect(recorded[2].widths).toEqual([123n, 125n]);
      expect(recorded[3].widths).toEqual([139n]);
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("shows the model a little of the page above, below and beside a line, but only the cell's own part of a table", async () => {
    const seen: number[] = [];
    const session = {
      inputNames: ["image", "widths"],
      outputNames: ["logits"],
      run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
        const [B, , , W] = feeds.image.dims;
        seen.push(Math.min(...(feeds.image.data as Float32Array)));
        const T = Math.ceil(W / 4);
        return {
          logits: { dims: [B, T, chars.length + 1], data: makeLogits(B, T, chars.length + 1, 2, true), dispose: vi.fn() } as unknown as ort.Tensor,
        };
      }),
    } as unknown as ort.InferenceSession;
    const page = makeBlankPage(400, 200);
    // A vowel sign two pixels above the box.
    for (let x = 40; x < 80; x++) for (let y = 47; y < 49; y++) page[y * 400 + x] = 0;
    for (const isTableCell of [false, true]) {
      await recognizeBoxes({ session, chars, groups, geo }, page, 400, 200, [{ box: [20, 50, 120, 40], isTableCell, padding: UNPADDED_CROP }], 0);
    }
    expect(seen[0]).toBeLessThan(0.5);
    expect(seen[1]).toBeGreaterThan(0.9);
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
    expect(recorded.slice(0, 3).map((c) => c.dims[3])).toEqual([146, 159, 173]);
  });
});
