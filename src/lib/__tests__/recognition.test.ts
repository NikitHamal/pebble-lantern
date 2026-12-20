import { describe, expect, it } from "vitest";
import {
  decodeAndSummarize,
  groupWidthBuckets,
  keepLine,
  makeGroups,
  PAD_PIXEL_VALUE,
  packBatchTensor,
  REVIEW_CONFIDENCE_THRESHOLD,
  scriptDecode,
  shouldRetryPadded,
  stitchWideSegments,
  summarizePath,
  validTimesteps,
  type LineResult,
} from "../recognition";

describe("CTC summarizePath scoring", () => {
  it("computes true average selected-token log-probability rather than -mean(log(Z))", () => {
    // 2 timesteps, 3 classes (0 = blank, 1 = 'क', 2 = 'ख')
    // Timestep 0: logits [0, 4, 0] -> softmax prob of class 1 is e^4 / (1 + e^4 + 1)
    // Timestep 1: logits [0, 4, 0] -> if scriptDecode picks class 2 (non-argmax), its log-prob must be much lower!
    const chars = "कख";
    const logits = new Float32Array([
      0, 4, 0,
      0, 4, 0,
    ]);

    const argmaxPath = summarizePath(logits, 2, 3, new Int32Array([1, 0]), chars);
    const nonArgmaxPath = summarizePath(logits, 2, 3, new Int32Array([1, 2]), chars);

    // Both paths share the exact same Z at every timestep, yet argmaxPath selects token 0 (logit 0)
    // at t=1 while nonArgmaxPath selects token 2 (logit 0); wait — let's compare picking class 1 vs class 2!
    const highProbPath = summarizePath(logits, 2, 3, new Int32Array([1, 1]), chars);

    const z = Math.exp(-4) + 1 + Math.exp(-4);
    const expectedHighScore = (0 - Math.log(z) + (0 - Math.log(z))) / 2;
    const expectedLowScore = (0 - Math.log(z) + (-4 - Math.log(z))) / 2;

    expect(highProbPath.text).toBe("क");
    expect(highProbPath.score).toBeCloseTo(expectedHighScore, 5);
    expect(nonArgmaxPath.text).toBe("कख");
    expect(nonArgmaxPath.score).toBeCloseTo(expectedLowScore, 5);
    expect(highProbPath.score).toBeGreaterThan(nonArgmaxPath.score);
    expect(highProbPath.score).toBeGreaterThan(argmaxPath.score);
  });

  it("prefers higher-probability pad-TTA candidate even when normalization constant Z is identical", () => {
    const chars = "०८";
    // Same logit spread, but candidate A has selected token at logit 0 (suboptimal), candidate B at logit 3 (argmax)
    const logitsA = new Float32Array([3, 0, 0]);
    const logitsB = new Float32Array([0, 3, 0]);
    const resA = summarizePath(logitsA, 1, 3, new Int32Array([1]), chars);
    const resB = summarizePath(logitsB, 1, 3, new Int32Array([1]), chars);

    expect(resB.score).toBeGreaterThan(resA.score);
    expect(resB.conf).toBeGreaterThan(0.9);
    expect(resA.conf).toBeLessThan(0.1);
  });
});

describe("keepLine filtering", () => {
  const makeLine = (text: string, confidence: number, h = 20): LineResult => ({
    box: [10, 10, 80, h],
    text,
    confidence,
    ms: 5,
    review: confidence < 0.85,
  });

  it("preserves short ward numbers, sex codes, and low-confidence handwritten names", () => {
    expect(keepLine(makeLine("०८", 0.62))).toBe(true);
    expect(keepLine(makeLine("५", 0.48))).toBe(true);
    expect(keepLine(makeLine("पुरुष", 0.52))).toBe(true);
    expect(keepLine(makeLine("आभास", 0.41))).toBe(true);
    expect(keepLine(makeLine("12", 0.35, 6))).toBe(true);
  });

  it("drops empty/whitespace lines or degenerate boxes with height < 6", () => {
    expect(keepLine(makeLine("", 0.99))).toBe(false);
    expect(keepLine(makeLine("   ", 0.99))).toBe(false);
    expect(keepLine(makeLine("०८", 0.99, 5))).toBe(false);
  });
});

describe("stitchWideSegments", () => {
  it("joins non-overlapping gutter splits with spaces", () => {
    expect(stitchWideSegments(["जिल्ला प्रशासन", "कार्यालय काठमाडौं"], [false, false])).toBe(
      "जिल्ला प्रशासन कार्यालय काठमाडौं"
    );
  });

  it("deduplicates overlapping boundary characters when overlap splitting was used", () => {
    expect(stitchWideSegments(["नेपाली नागरिक", "रिकताको प्रमाणपत्र"], [false, true])).toBe(
      "नेपाली नागरिकताको प्रमाणपत्र"
    );
  });
});

describe("decodeAndSummarize single-pass parity", () => {
  const chars = " कखगघ\u093e\u094d०१ab01";
  const groups = makeGroups(chars);
  const K = Array.from(chars).length + 1;

  function makeLogits(T: number, seed: number): Float32Array {
    const out = new Float32Array(T * K);
    let s = seed >>> 0;
    for (let i = 0; i < out.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      out[i] = ((s / 0xffffffff) - 0.5) * 8;
    }
    return out;
  }

  it("matches scriptDecode + summarizePath across normal, mixed-script, and relaxed-ortho passes", () => {
    for (const seed of [1, 42, 1337, 9999]) {
      const T = 24;
      const logits = makeLogits(T, seed);
      for (const relaxOrtho of [false, true]) {
        const ids = scriptDecode(logits, T, K, groups, relaxOrtho);
        const legacy = summarizePath(logits, T, K, ids, chars);
        const unified = decodeAndSummarize(logits, T, K, groups, chars, relaxOrtho);

        expect(unified.text).toBe(legacy.text);
        expect(unified.conf).toBeCloseTo(legacy.conf, 5);
        expect(unified.score).toBeCloseTo(legacy.score, 6);
      }
    }
  });

  it("preserves exact log-probability parity when orthographic repair picks a non-argmax token", () => {
    // Token 6 is matra '\u093e' (illegal at start of word), token 2 is 'क'
    const T = 3;
    const logits = new Float32Array(T * K).fill(-10);
    // t=0: illegal leading matra has highest logit, 'क' is runner-up
    logits[0 * K + 6] = 6;
    logits[0 * K + 2] = 2;
    // t=1: blank
    logits[1 * K + 0] = 5;
    // t=2: 'ख' (token 3)
    logits[2 * K + 3] = 5;

    const ids = scriptDecode(logits, T, K, groups, false);
    const legacy = summarizePath(logits, T, K, ids, chars);
    const unified = decodeAndSummarize(logits, T, K, groups, chars, false);

    expect(unified.text).toBe(legacy.text);
    expect(unified.text).toBe("कख");
    expect(unified.conf).toBeCloseTo(legacy.conf, 5);
    expect(unified.score).toBeCloseTo(legacy.score, 6);
  });
});

describe("width-bucket grouping, packing, and timestep truncation", () => {
  it("groups crops into tight <=1.25x width buckets of up to 8 items and isolates wide outliers", () => {
    const items = [
      { id: "w1", outW: 100 },
      { id: "w2", outW: 112 },
      { id: "w3", outW: 120 },
      { id: "w4", outW: 125 },
      { id: "w5", outW: 200 },
      { id: "w6", outW: 210 },
      { id: "w7", outW: 220 },
      { id: "w8", outW: 230 },
      { id: "w9", outW: 235 },
      { id: "w10", outW: 240 },
      { id: "w11", outW: 245 },
      { id: "w12", outW: 248 },
      { id: "w13", outW: 250 },
      { id: "outlier", outW: 720 },
    ];

    const buckets = groupWidthBuckets(items, 8, 1.25);

    // Every bucket respects max batch size (8) and tight width ratio (<= 1.25x)
    expect(buckets.reduce((n, b) => n + b.items.length, 0)).toBe(items.length);
    for (const bucket of buckets) {
      expect(bucket.items.length).toBeLessThanOrEqual(8);
      const minW = Math.min(...bucket.items.map((x) => x.outW));
      const maxW = Math.max(...bucket.items.map((x) => x.outW));
      expect(bucket.width).toBe(maxW);
      expect(bucket.width).toBeLessThanOrEqual(minW * 1.25);
    }

    // Wide outlier is isolated in its own batch=1 bucket
    const outlierBucket = buckets.find((b) => b.items.some((x) => x.id === "outlier"));
    expect(outlierBucket?.items).toHaveLength(1);
    expect(outlierBucket?.width).toBe(720);
  });

  it("packs crops into [B, 1, H, W_bucket] with 250/255 right-padding", () => {
    const H = 2;
    const cropA = new Float32Array([0.1, 0.2, 0.3, 0.4]); // outW=2, H=2
    const cropB = new Float32Array([0.5, 0.6, 0.7, 0.8, 0.9, 1.0]); // outW=3, H=2
    const packed = packBatchTensor(
      [
        { data: cropA, outW: 2 },
        { data: cropB, outW: 3 },
      ],
      H,
      3
    );

    expect(packed.length).toBe(2 * H * 3);
    // Batch item 0 row 0: [0.1, 0.2, PAD]
    expect(packed[0]).toBeCloseTo(0.1, 5);
    expect(packed[1]).toBeCloseTo(0.2, 5);
    expect(packed[2]).toBeCloseTo(PAD_PIXEL_VALUE, 5);
    // Batch item 0 row 1: [0.3, 0.4, PAD]
    expect(packed[3]).toBeCloseTo(0.3, 5);
    expect(packed[4]).toBeCloseTo(0.4, 5);
    expect(packed[5]).toBeCloseTo(PAD_PIXEL_VALUE, 5);
    // Batch item 1: exact copy
    expect(Array.from(packed.subarray(6, 12)).map((v) => Number(v.toFixed(2)))).toEqual([0.5, 0.6, 0.7, 0.8, 0.9, 1.0]);
  });

  it("slices per-item decoded timesteps to Math.min(T, Math.ceil(outW / 4))", () => {
    expect(validTimesteps(40, 100)).toBe(25);
    expect(validTimesteps(40, 101)).toBe(26);
    expect(validTimesteps(20, 100)).toBe(20);
    expect(validTimesteps(0, 100)).toBe(0);

    // Verify slicing ignores garbage logits in right-padded tail timesteps
    const chars = "कख";
    const groups = makeGroups(chars);
    const K = 3;
    const T = 6; // bucketW = 24 -> 6 timesteps
    // Item has outW = 12 -> validTimesteps(6, 12) = 3; timesteps 3..5 are padded tail containing spurious 'ख'
    const batchLogits = new Float32Array(T * K);
    batchLogits.set([0, 5, 0], 0 * K); // t=0: 'क'
    batchLogits.set([5, 0, 0], 1 * K); // t=1: blank
    batchLogits.set([5, 0, 0], 2 * K); // t=2: blank
    batchLogits.set([0, 0, 5], 3 * K); // t=3 (tail): spurious 'ख'
    batchLogits.set([0, 0, 5], 4 * K); // t=4 (tail): spurious 'ख'
    batchLogits.set([0, 0, 5], 5 * K); // t=5 (tail): spurious 'ख'

    const steps = validTimesteps(T, 12);
    expect(steps).toBe(3);
    const sliced = batchLogits.subarray(0, steps * K);
    const decoded = decodeAndSummarize(sliced, steps, K, groups, chars, false);
    expect(decoded.text).toBe("क");
  });
});

describe("shouldRetryPadded gating", () => {
  it("uses REVIEW_CONFIDENCE_THRESHOLD (0.85) instead of 0.94", () => {
    expect(REVIEW_CONFIDENCE_THRESHOLD).toBe(0.85);
    expect(shouldRetryPadded("नेपाल", 0.93, false)).toBe(false);
    expect(shouldRetryPadded("नेपाल", 0.85, false)).toBe(false);
    expect(shouldRetryPadded("नेपाल", 0.84, false)).toBe(true);
  });

  it("skips redundant re-padding on non-empty pre-padded notebook rows and table cells", () => {
    expect(shouldRetryPadded("०८", 0.62, true)).toBe(false);
    expect(shouldRetryPadded("पुरुष", 0.51, true)).toBe(false);
  });

  it("still allows padded retry on empty pre-padded crops below threshold", () => {
    expect(shouldRetryPadded("", 0.0, true)).toBe(true);
    expect(shouldRetryPadded("   ", 0.4, true)).toBe(true);
  });
});
