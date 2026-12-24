import { describe, expect, it } from "vitest";
import { resizeRegion, type Box } from "../detect";
import {
  BATCH_MAX_WIDTH_SUM,
  borderMedianGrey,
  computeRetryCrop,
  computeSegmentOverlaps,
  decodeAndSummarize,
  decodeAndSummarizeWithProbs,
  DEFAULT_BORDER_FILL,
  DEFAULT_LM_DEVANAGARI_THRESHOLD,
  evaluateDevanagariScriptGate,
  groupWidthBuckets,
  groupWidthBucketsWithPolicy,
  keepLine,
  makeGroups,
  PAD_PIXEL_VALUE,
  packBatchTensor,
  resolveBatchPolicy,
  REVIEW_CONFIDENCE_THRESHOLD,
  scriptDecode,
  selectRetryResult,
  shouldRetryPadded,
  shouldUseBeamSearch,
  stitchWideSegments,
  summarizePath,
  UNPADDED_CROP,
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

  it("normalizes retry score by non-blank emission steps so blank-heavy padded crops do not win unfairly", () => {
    const chars = "०८";
    // Unpadded crop: 2 non-blank steps with moderately strong logits
    const unpaddedLogits = new Float32Array([
      0, 3, 0, // token 1 ('०')
      0, 0, 3, // token 2 ('८')
    ]);
    const unpadded = summarizePath(unpaddedLogits, 2, 3, new Int32Array([1, 2]), chars);

    // Padded crop: 6 extra high-confidence blank frames around 2 slightly WORSE text frames
    const blankFrame = [12, 0, 0];
    const worsePaddedLogits = new Float32Array([
      ...blankFrame,
      ...blankFrame,
      ...blankFrame,
      0, 1.5, 0, // worse token 1 ('०')
      0, 0, 1.5, // worse token 2 ('८')
      ...blankFrame,
      ...blankFrame,
      ...blankFrame,
    ]);
    const worsePadded = summarizePath(
      worsePaddedLogits,
      8,
      3,
      new Int32Array([0, 0, 0, 1, 2, 0, 0, 0]),
      chars
    );

    // Same text quality with high-confidence blank padding should score nearly identically
    const equalPaddedLogits = new Float32Array([
      ...blankFrame,
      ...blankFrame,
      0, 3, 0,
      0, 0, 3,
      ...blankFrame,
      ...blankFrame,
    ]);
    const equalPadded = summarizePath(
      equalPaddedLogits,
      6,
      3,
      new Int32Array([0, 0, 1, 2, 0, 0]),
      chars
    );

    expect(unpadded.text).toBe("०८");
    expect(worsePadded.text).toBe("०८");
    expect(equalPadded.text).toBe("०८");
    expect(unpadded.score).toBeGreaterThan(worsePadded.score);
    expect(equalPadded.score).toBeCloseTo(unpadded.score, 3);
  });

  it("returns -Infinity score and 0 confidence for an all-blank path", () => {
    const chars = "०८";
    const logits = new Float32Array([
      10, 0, 0,
      10, 0, 0,
      10, 0, 0,
    ]);
    const blankOnly = summarizePath(logits, 3, 3, new Int32Array([0, 0, 0]), chars);

    expect(blankOnly.text).toBe("");
    expect(blankOnly.conf).toBe(0);
    expect(blankOnly.score).toBe(-Infinity);
  });

  it("decodes multi-code-unit Unicode characters without UTF-16 corruption via Array.from", () => {
    // '𑐀' (U+11400, Newa Letter A) is a surrogate pair (2 UTF-16 code units)
    const chars = "क𑐀ख \u094d";
    const K = Array.from(chars).length + 1; // 5 code points + blank = 6 classes
    const makeStep = (winner: number) => {
      const row = new Array(K).fill(0);
      row[winner] = 6;
      return row;
    };
    const logits = new Float32Array([
      ...makeStep(1), // 'क'
      ...makeStep(2), // '𑐀'
      ...makeStep(3), // 'ख'
    ]);
    const res = summarizePath(logits, 3, K, new Int32Array([1, 2, 3]), chars);
    const groups = makeGroups(chars);

    expect(res.text).toBe("क𑐀ख");
    expect(groups.space).toBe(4);
    expect(groups.halanta).toBe(5);
  });
});

describe("selectRetryResult TTA guarding", () => {
  it("rejects an empty padded retry even when its raw score is higher than the unpadded crop", () => {
    const primary = { text: "०८", conf: 0.72, score: -0.45, ms: 12 };
    const emptyRetry = { text: "   ", conf: 0, score: -0.01, ms: 15 };

    const chosen = selectRetryResult(primary, emptyRetry);
    expect(chosen.text).toBe("०८");
    expect(chosen.score).toBe(-0.45);
    expect(chosen.ms).toBe(27);
  });

  it("accepts a non-empty padded retry when the primary result is empty", () => {
    const emptyPrimary = { text: "", conf: 0, score: -0.02, ms: 10 };
    const retry = { text: "५", conf: 0.64, score: -0.6, ms: 14 };

    const chosen = selectRetryResult(emptyPrimary, retry);
    expect(chosen.text).toBe("५");
    expect(chosen.ms).toBe(24);
  });

  it("accepts a non-empty padded retry only when its score beats the non-empty primary", () => {
    const primary = { text: "पुरुष", conf: 0.78, score: -0.35, ms: 11 };
    const betterRetry = { text: "पुरुष", conf: 0.91, score: -0.12, ms: 13 };
    const worseRetry = { text: "पुरु", conf: 0.7, score: -0.5, ms: 13 };

    expect(selectRetryResult(primary, betterRetry)).toEqual({ ...betterRetry, ms: 24 });
    expect(selectRetryResult(primary, worseRetry)).toEqual({ ...primary, ms: 24 });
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
    expect(keepLine(makeLine("०८", 0.89, 6))).toBe(true);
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

  it("caps bucket.items.length * bucket.width at maxBatchWidthSum across 384, 768, and 1536 px crops", () => {
    expect(BATCH_MAX_WIDTH_SUM).toBe(3072);
    const mtPolicy = resolveBatchPolicy({ inputNames: ["image", "widths"] }, { env: { wasm: { numThreads: 4 } } });
    const gpuPolicy = resolveBatchPolicy(
      { inputNames: ["image", "widths"] },
      { env: { wasm: { numThreads: 1 } } },
      { executionProvider: "webgpu" }
    );
    expect(mtPolicy.maxBatchWidthSum).toBe(3072);
    expect(gpuPolicy.maxBatchWidthSum).toBe(3072);

    // 8 crops at 384 px -> 1 bucket of 8 (8 * 384 = 3072)
    const narrow384 = Array.from({ length: 8 }, (_, i) => ({ id: i, outW: 384 }));
    for (const buckets of [groupWidthBuckets(narrow384), groupWidthBucketsWithPolicy(narrow384, mtPolicy)]) {
      expect(buckets.map((b) => b.items.length)).toEqual([8]);
      expect(buckets[0].width).toBe(384);
      expect(buckets[0].items.length * buckets[0].width).toBeLessThanOrEqual(BATCH_MAX_WIDTH_SUM);
    }

    // 8 crops at 768 px -> 2 buckets of 4 (4 * 768 = 3072)
    const medium768 = Array.from({ length: 8 }, (_, i) => ({ id: i, outW: 768 }));
    for (const buckets of [groupWidthBuckets(medium768), groupWidthBucketsWithPolicy(medium768, mtPolicy)]) {
      expect(buckets.map((b) => b.items.length)).toEqual([4, 4]);
      for (const b of buckets) {
        expect(b.width).toBe(768);
        expect(b.items.length * b.width).toBeLessThanOrEqual(BATCH_MAX_WIDTH_SUM);
      }
    }

    // 6 crops at 1536 px -> 3 buckets of 2 (2 * 1536 = 3072)
    const wide1536 = Array.from({ length: 6 }, (_, i) => ({ id: i, outW: 1536 }));
    for (const buckets of [groupWidthBuckets(wide1536), groupWidthBucketsWithPolicy(wide1536, mtPolicy)]) {
      expect(buckets.map((b) => b.items.length)).toEqual([2, 2, 2]);
      for (const b of buckets) {
        expect(b.width).toBe(1536);
        expect(b.items.length * b.width).toBeLessThanOrEqual(BATCH_MAX_WIDTH_SUM);
      }
    }
  });

  it("still yields a valid single-item bucket when a single crop outW exceeds maxBatchWidthSum", () => {
    const oversized = [{ id: "huge", outW: 3500 }];
    const buckets = groupWidthBuckets(oversized, 8, 1.25, 3072);
    expect(buckets).toHaveLength(1);
    expect(buckets[0].width).toBe(3500);
    expect(buckets[0].items).toEqual(oversized);

    const mixedWithOversized = [
      { id: "a", outW: 1200 },
      { id: "b", outW: 1200 },
      { id: "huge1", outW: 3200 },
      { id: "huge2", outW: 3400 },
    ];
    const mtPolicy = resolveBatchPolicy({ inputNames: ["image", "widths"] }, { env: { wasm: { numThreads: 4 } } });
    const mixedBuckets = groupWidthBucketsWithPolicy(mixedWithOversized, mtPolicy);
    expect(mixedBuckets.map((b) => b.items.map((x) => x.id))).toEqual([["a", "b"], ["huge1"], ["huge2"]]);
    expect(mixedBuckets[1].width).toBe(3200);
    expect(mixedBuckets[2].width).toBe(3400);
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
    expect(shouldRetryPadded("नेपाल", 0.93, UNPADDED_CROP)).toBe(false);
    expect(shouldRetryPadded("नेपाल", 0.85, UNPADDED_CROP)).toBe(false);
    expect(shouldRetryPadded("नेपाल", 0.84, UNPADDED_CROP)).toBe(true);
  });

  it("allows vertical retry on low-confidence non-empty crops when horizontal padding is present but vertical padding is not full", () => {
    const horizOnly = { prePaddedX: true, prePaddedY: false };
    expect(shouldRetryPadded("नेपाल", 0.72, horizOnly)).toBe(true);
    expect(shouldRetryPadded("नेपाल", 0.84, horizOnly)).toBe(true);
    expect(shouldRetryPadded("नेपाल", 0.85, horizOnly)).toBe(false);
    expect(shouldRetryPadded("नेपाल", 0.95, horizOnly)).toBe(false);
  });

  it("skips redundant re-padding on non-empty crops that already have full horizontal and vertical padding", () => {
    const fullPad = { prePaddedX: true, prePaddedY: true };
    expect(shouldRetryPadded("०८", 0.62, fullPad)).toBe(false);
    expect(shouldRetryPadded("पुरुष", 0.51, fullPad)).toBe(false);
  });

  it("still allows padded retry on empty fully pre-padded crops below threshold", () => {
    const fullPad = { prePaddedX: true, prePaddedY: true };
    expect(shouldRetryPadded("", 0.0, fullPad)).toBe(true);
    expect(shouldRetryPadded("   ", 0.4, fullPad)).toBe(true);
  });
});

describe("computeRetryCrop per-axis expansion and clamping", () => {
  it("expands both axes for unpadded crops and clamps paddedBox to image bounds", () => {
    const spec = computeRetryCrop([10, 5, 100, 40], 120, 60, UNPADDED_CROP);
    expect(spec.bx).toBe(-10);
    expect(spec.by).toBe(-5);
    expect(spec.bw).toBe(140);
    expect(spec.bh).toBe(60);
    expect(spec.paddedBox).toEqual([0, 0, 120, 55]);
    expect(spec.clipBounds).toBeUndefined();
  });

  it("expands only vertically when horizontal pre-padding is already present", () => {
    const spec = computeRetryCrop([40, 50, 120, 40], 300, 200, {
      prePaddedX: true,
      prePaddedY: false,
    });
    expect(spec.bx).toBe(40);
    expect(spec.bw).toBe(120);
    expect(spec.by).toBe(40);
    expect(spec.bh).toBe(60);
    expect(spec.paddedBox).toEqual([40, 40, 120, 60]);
    expect(spec.clipBounds).toBeUndefined();
  });

  it("bounds paddedBox and clipBounds to cellBox for vertically clamped table cells", () => {
    const cellBox: [number, number, number, number] = [30, 80, 100, 24];
    const spec = computeRetryCrop(
      [40, 81, 80, 22],
      300,
      200,
      { prePaddedX: true, prePaddedY: false },
      cellBox
    );
    expect(spec.bx).toBe(40);
    expect(spec.bw).toBe(80);
    expect(spec.by).toBeCloseTo(75.5);
    expect(spec.bh).toBeCloseTo(33);
    expect(spec.paddedBox).toEqual([40, 80, 80, 24]);
    expect(spec.clipBounds).toEqual([30, 80, 100, 24]);
  });

  it("clips non-table retry sampling to the source box and fills outer margins with border median grey", () => {
    const W = 120;
    const H = 80;
    // Neighboring dark lines above/below/beside the source box (intensity 15)
    const gray = new Uint8Array(W * H).fill(15);
    const box: Box = [30, 30, 40, 20];
    // Fill source box interior with shaded paper background (196) and a dark ink bar in the middle
    for (let y = 30; y < 50; y++) {
      for (let x = 30; x < 70; x++) {
        gray[y * W + x] = 196;
      }
    }
    for (let y = 36; y < 44; y++) {
      for (let x = 40; x < 60; x++) {
        gray[y * W + x] = 20;
      }
    }

    const spec = computeRetryCrop(box, W, H, UNPADDED_CROP, box);
    expect(spec.clipBounds).toEqual(box);
    expect(spec.paddedBox).toEqual(box);

    const fill = borderMedianGrey(gray, W, H, spec.clipBounds!);
    expect(fill).toBe(196);

    const outW = 60;
    const outH = 30;
    const resized = resizeRegion(gray, W, H, spec.bx, spec.by, spec.bw, spec.bh, outW, outH, fill, spec.clipBounds);
    // Outer top, bottom, left, and right padded margins must reflect border median grey (196/255),
    // never sampling the dark 15/255 neighboring lines outside `box`.
    for (let u = 0; u < outW; u++) {
      expect(resized[u]).toBeCloseTo(196 / 255, 2);
      expect(resized[(outH - 1) * outW + u]).toBeCloseTo(196 / 255, 2);
    }
    for (let v = 0; v < outH; v++) {
      expect(resized[v * outW]).toBeCloseTo(196 / 255, 2);
      expect(resized[v * outW + (outW - 1)]).toBeCloseTo(196 / 255, 2);
    }
  });

  it("falls back to 250 in borderMedianGrey for degenerate or out-of-bounds crops", () => {
    const gray = new Uint8Array(20 * 20).fill(180);
    expect(borderMedianGrey(gray, 20, 20, [5, 5, 0, 10])).toBe(DEFAULT_BORDER_FILL);
    expect(borderMedianGrey(gray, 20, 20, [5, 5, 10, 0])).toBe(DEFAULT_BORDER_FILL);
    expect(borderMedianGrey(gray, 20, 20, [25, 25, 10, 10])).toBe(DEFAULT_BORDER_FILL);
    expect(borderMedianGrey(gray, 0, 20, [0, 0, 5, 5])).toBe(DEFAULT_BORDER_FILL);
  });
});

describe("unbiased blank-padding scoring for short tokens", () => {
  const chars = "०८क";
  const groups = makeGroups(chars);
  const K = Array.from(chars).length + 1;

  it("does not decrease decodeAndSummarize or summarizePath score when adding uniform blank padding to 1-char and 2-char tokens", () => {
    // Moderate-confidence blank frame (logit 3 vs 0 -> p_blank ≈ 0.87, lp_blank ≈ -0.14)
    // Under the old total-logp / nonBlank formula, adding 8 blanks penalized a 1-char token by -1.12!
    const blank = [3, 0, 0, 0];
    const tok1 = [0, 3.2, 0, 0]; // '०'
    const tok2 = [0, 0, 3.2, 0]; // '८'

    // 1-character token: unpadded (1 blank + 1 char + 1 blank) vs padded (5 blanks + 1 char + 5 blanks)
    const unpadded1 = new Float32Array([...blank, ...tok1, ...blank]);
    const padded1 = new Float32Array([
      ...blank, ...blank, ...blank, ...blank, ...blank,
      ...tok1,
      ...blank, ...blank, ...blank, ...blank, ...blank,
    ]);
    const u1Dec = decodeAndSummarize(unpadded1, 3, K, groups, chars, false);
    const p1Dec = decodeAndSummarize(padded1, 11, K, groups, chars, false);
    const u1Sum = summarizePath(unpadded1, 3, K, new Int32Array([0, 1, 0]), chars);
    const p1Sum = summarizePath(padded1, 11, K, new Int32Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]), chars);

    expect(u1Dec.text).toBe("०");
    expect(p1Dec.text).toBe("०");
    expect(p1Dec.score).toBeGreaterThanOrEqual(u1Dec.score - 1e-6);
    expect(p1Sum.score).toBeGreaterThanOrEqual(u1Sum.score - 1e-6);
    expect(p1Dec.score).toBeCloseTo(u1Dec.score, 6);

    // 2-character token: unpadded vs padded with identical emissions
    const unpadded2 = new Float32Array([...blank, ...tok1, ...tok2, ...blank]);
    const padded2 = new Float32Array([
      ...blank, ...blank, ...blank, ...blank,
      ...tok1, ...tok2,
      ...blank, ...blank, ...blank, ...blank,
    ]);
    const u2Dec = decodeAndSummarize(unpadded2, 4, K, groups, chars, false);
    const p2Dec = decodeAndSummarize(padded2, 10, K, groups, chars, false);
    const u2Sum = summarizePath(unpadded2, 4, K, new Int32Array([0, 1, 2, 0]), chars);
    const p2Sum = summarizePath(padded2, 10, K, new Int32Array([0, 0, 0, 0, 1, 2, 0, 0, 0, 0]), chars);

    expect(u2Dec.text).toBe("०८");
    expect(p2Dec.text).toBe("०८");
    expect(p2Dec.score).toBeGreaterThanOrEqual(u2Dec.score - 1e-6);
    expect(p2Sum.score).toBeGreaterThanOrEqual(u2Sum.score - 1e-6);
    expect(p2Dec.score).toBeCloseTo(u2Dec.score, 6);

    // Slightly improved padded 1-char token must beat unpadded primary in selectRetryResult
    const improvedTok1 = [0, 3.6, 0, 0];
    const improvedPadded1 = new Float32Array([
      ...blank, ...blank, ...blank, ...blank, ...blank,
      ...improvedTok1,
      ...blank, ...blank, ...blank, ...blank, ...blank,
    ]);
    const improved = decodeAndSummarize(improvedPadded1, 11, K, groups, chars, false);
    const chosen = selectRetryResult({ ...u1Dec, ms: 5 }, { ...improved, ms: 6 });
    expect(chosen.score).toBeCloseTo(improved.score, 6);
  });
});

describe("computeSegmentOverlaps for wide-line stitching", () => {
  it("recomputes overlap flags from final recognition boxes so overlapping pieces deduplicate seams", () => {
    const nonOverlapping: Box[] = [
      [10, 20, 200, 24],
      [220, 20, 200, 24],
    ];
    expect(computeSegmentOverlaps(nonOverlapping)).toEqual([false, false]);

    const overlappingAfterRetry: Box[] = [
      [10, 20, 215, 24],
      [210, 20, 200, 24],
    ];
    const overlaps = computeSegmentOverlaps(overlappingAfterRetry);
    expect(overlaps).toEqual([false, true]);
    expect(stitchWideSegments(["नेपाली नागरिक", "रिकता"], overlaps)).toBe("नेपाली नागरिकता");
  });
});

describe("Unicode NFC normalization and beam search gating", () => {
  it("normalizes decomposed NFD output to NFC in both decodeAndSummarize and summarizePath", () => {
    // न + ़ (U+0928 U+093C -> NFC U+0929 ऩ) and e + combining acute (U+0065 U+0301 -> NFC U+00E9 é)
    const chars = "\u0928\u093c \u0065\u0301";
    const groups = makeGroups(chars);
    const K = Array.from(chars).length + 1;
    const logits = new Float32Array(5 * K).fill(-10);
    logits[0 * K + 1] = 8; // न
    logits[1 * K + 2] = 8; // ़
    logits[2 * K + 3] = 8; // space
    logits[3 * K + 4] = 8; // e
    logits[4 * K + 5] = 8; // combining acute

    const unified = decodeAndSummarize(logits, 5, K, groups, chars, false);
    const summary = summarizePath(logits, 5, K, new Int32Array([1, 2, 3, 4, 5]), chars);

    expect(unified.text).toBe("\u0929 \u00e9");
    expect(unified.text).toBe(unified.text.normalize("NFC"));
    expect(summary.text).toBe("\u0929 \u00e9");
    expect(summary.text).toBe(summary.text.normalize("NFC"));
  });

  it("gates beam search by REVIEW_CONFIDENCE_THRESHOLD (0.85) unless explicitly overridden", () => {
    expect(shouldUseBeamSearch(0.95)).toBe(false);
    expect(shouldUseBeamSearch(REVIEW_CONFIDENCE_THRESHOLD)).toBe(false);
    expect(shouldUseBeamSearch(0.84)).toBe(true);
    expect(shouldUseBeamSearch(0.95, true)).toBe(true);
    expect(shouldUseBeamSearch(0.40, false)).toBe(false);
  });
});

describe("evaluateDevanagariScriptGate", () => {
  const chars = " नेपालरस०१२३४५६७८९ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-/:";
  const vocab = Array.from(chars);
  const groups = makeGroups(chars);
  const K = vocab.length + 1;
  const idxOf = (ch: string) => {
    const i = vocab.indexOf(ch);
    if (i < 0) throw new Error(`Missing char '${ch}' in test vocab`);
    return i + 1;
  };

  function buildLowConfLogits(text: string): Float32Array {
    const tokens = Array.from(text);
    const T = tokens.length * 2 - 1;
    const out = new Float32Array(T * K).fill(-6.0);
    for (let i = 0; i < tokens.length; i++) {
      const t = i * 2;
      out[t * K + idxOf(tokens[i])] = 1.4;
      out[t * K + 0] = 0.6; // low confidence (< 0.85)
      if (t + 1 < T) {
        out[(t + 1) * K + 0] = 2.0;
      }
    }
    return out;
  }

  it("blocks low-confidence Latin, numeric, date, and code lines from Nepali CharLM", () => {
    const nonDevanagariSamples = [
      { text: "Kathmandu", expectedScript: "lat" },
      { text: "9841234567", expectedScript: "num" },
      { text: "२०८१", expectedScript: "num" },
      { text: "2024-05-12", expectedScript: "num" },
      { text: "२०८१-०५-१२", expectedScript: "num" },
      { text: "NP-04-1234", expectedScript: "num" },
      { text: "AB-12", expectedScript: "lat" },
    ] as const;

    for (const { text, expectedScript } of nonDevanagariSamples) {
      const logits = buildLowConfLogits(text);
      const T = logits.length / K;
      const decoded = decodeAndSummarizeWithProbs(logits, T, K, groups, chars, false);
      expect(decoded.conf).toBeLessThan(REVIEW_CONFIDENCE_THRESHOLD);
      expect(decoded.text).toBe(text);

      const gate = evaluateDevanagariScriptGate(
        decoded.probs,
        decoded.ids,
        T,
        K,
        groups,
        DEFAULT_LM_DEVANAGARI_THRESHOLD
      );
      expect(gate.allowLm).toBe(false);
      expect(gate.script).toBe(expectedScript);
      expect(gate.devanagariMass).toBeLessThan(0.1);
    }
  });

  it("allows low-confidence Devanagari lines and respects configurable threshold", () => {
    const logits = buildLowConfLogits("नेपार");
    const T = logits.length / K;
    const decoded = decodeAndSummarizeWithProbs(logits, T, K, groups, chars, false);
    expect(decoded.conf).toBeLessThan(REVIEW_CONFIDENCE_THRESHOLD);

    const defaultGate = evaluateDevanagariScriptGate(decoded.probs, decoded.ids, T, K, groups);
    expect(defaultGate.allowLm).toBe(true);
    expect(defaultGate.script).toBe("dev");
    expect(defaultGate.devanagariMass).toBeGreaterThan(0.8);

    const strictGate = evaluateDevanagariScriptGate(decoded.probs, decoded.ids, T, K, groups, 0.999);
    expect(strictGate.allowLm).toBe(false);
  });

  it("blocks mixed lines when scriptDecode marks them as Latin or numeric even if threshold is lowered", () => {
    const logits = buildLowConfLogits("ID: 1234 न");
    const T = logits.length / K;
    const decoded = decodeAndSummarizeWithProbs(logits, T, K, groups, chars, false);

    const gate = evaluateDevanagariScriptGate(decoded.probs, decoded.ids, T, K, groups, 0.05);
    expect(gate.script).toBe("num");
    expect(gate.allowLm).toBe(false);
  });
});
