import { describe, expect, it, vi } from "vitest";
import * as ort from "onnxruntime-web/wasm";
import { infer, inferBatch, recognizeBoxes } from "../ocr.worker";
import { makeGroups, UNPADDED_CROP } from "../recognition";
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

  it("batches width-bucketed crops with widths in recognizeBoxes for dual-input sessions (primary + retry)", async () => {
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
