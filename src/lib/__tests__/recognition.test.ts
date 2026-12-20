import { describe, expect, it } from "vitest";
import {
  keepLine,
  makeGroups,
  selectRetryResult,
  stitchWideSegments,
  summarizePath,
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
