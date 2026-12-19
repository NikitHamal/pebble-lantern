import { describe, expect, it } from "vitest";
import { keepLine, stitchWideSegments, summarizePath, type LineResult } from "../recognition";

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
