import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  beamDecode,
  CharLM,
  ctcAlignConfidence,
  ctcAlignSummary,
  isIllegalDevaTransition,
  logSoftmax,
  type CharLMPayload,
} from "../lm";
import { summarizePath } from "../recognition";

// Golden fixture trained directly with glyph-ocr/glyph/lm.py::CharLM.train
// on ['नेपाल सरकार', 'नेपाल बैंक', 'नेपाली नागरिक'] * 4 (order=4, prune=1, d=0.75)
const GOLDEN_PAYLOAD: CharLMPayload = {
  order: 4,
  counts: {
    "न": 16, "\u0002न": 12, "\u0002\u0002न": 12, "\u0002\u0002\u0002न": 12,
    "े": 12, "ने": 12, "\u0002ने": 12, "\u0002\u0002ने": 12,
    "प": 12, "ेप": 12, "नेप": 12, "\u0002नेप": 12,
    "ा": 20, "पा": 12, "ेपा": 12, "नेपा": 12,
    "ल": 12, "ाल": 12, "पाल": 12, "ेपाल": 12,
    " ": 12, "ल ": 8, "ाल ": 8, "पाल ": 8,
    "स": 4, " स": 4, "ल स": 4, "ाल स": 4,
    "र": 12, "सर": 4, " सर": 4, "ल सर": 4,
    "क": 12, "रक": 4, "सरक": 4, " सरक": 4,
    "का": 4, "रका": 4, "सरका": 4,
    "ार": 4, "कार": 4, "रकार": 4,
    "\n": 12, "र\n": 4, "ार\n": 4, "कार\n": 4,
    "ब": 4, " ब": 4, "ल ब": 4, "ाल ब": 4,
    "ै": 4, "बै": 4, " बै": 4, "ल बै": 4,
    "ं": 4, "ैं": 4, "बैं": 4, " बैं": 4,
    "ंक": 4, "ैंक": 4, "बैंक": 4,
    "क\n": 8, "ंक\n": 4, "ैंक\n": 4,
    "ी": 4, "ली": 4, "ाली": 4, "पाली": 4,
    "ी ": 4, "ली ": 4, "ाली ": 4,
    " न": 4, "ी न": 4, "ली न": 4,
    "ना": 4, " ना": 4, "ी ना": 4,
    "ग": 4, "ाग": 4, "नाग": 4, " नाग": 4,
    "गर": 4, "ागर": 4, "नागर": 4,
    "ि": 4, "रि": 4, "गरि": 4, "ागरि": 4,
    "िक": 4, "रिक": 4, "गरिक": 4,
    "िक\n": 4, "रिक\n": 4,
  },
  ctx_tot: {
    "": 148, "\u0002": 12, "\u0002\u0002": 12, "\u0002\u0002\u0002": 12,
    "न": 16, "\u0002न": 12, "\u0002\u0002न": 12,
    "े": 12, "ने": 12, "\u0002ने": 12,
    "प": 12, "ेप": 12, "नेप": 12,
    "ा": 20, "पा": 12, "ेपा": 12,
    "ल": 12, "ाल": 12, "पाल": 12,
    " ": 12, "ल ": 8, "ाल ": 8,
    "स": 4, " स": 4, "ल स": 4,
    "र": 12, "सर": 4, " सर": 4,
    "क": 12, "रक": 4, "सरक": 4,
    "का": 4, "रका": 4, "ार": 4, "कार": 4,
    "ब": 4, " ब": 4, "ल ब": 4,
    "ै": 4, "बै": 4, " बै": 4,
    "ं": 4, "ैं": 4, "बैं": 4, "ंक": 4, "ैंक": 4,
    "ी": 4, "ली": 4, "ाली": 4, "ी ": 4, "ली ": 4,
    " न": 4, "ी न": 4, "ना": 4, " ना": 4,
    "ग": 4, "ाग": 4, "नाग": 4, "गर": 4, "ागर": 4,
    "ि": 4, "रि": 4, "गरि": 4, "िक": 4, "रिक": 4,
  },
  ctx_typ: {
    "": 16, "\u0002": 1, "\u0002\u0002": 1, "\u0002\u0002\u0002": 1,
    "न": 2, "\u0002न": 1, "\u0002\u0002न": 1,
    "े": 1, "ने": 1, "\u0002ने": 1,
    "प": 1, "ेप": 1, "नेप": 1,
    "ा": 3, "पा": 1, "ेपा": 1,
    "ल": 2, "ाल": 2, "पाल": 2,
    " ": 3, "ल ": 2, "ाल ": 2,
    "स": 1, " स": 1, "ल स": 1,
    "र": 3, "सर": 1, " सर": 1,
    "क": 2, "रक": 1, "सरक": 1,
    "का": 1, "रका": 1, "ार": 1, "कार": 1,
    "ब": 1, " ब": 1, "ल ब": 1,
    "ै": 1, "बै": 1, " बै": 1,
    "ं": 1, "ैं": 1, "बैं": 1, "ंक": 1, "ैंक": 1,
    "ी": 1, "ली": 1, "ाली": 1, "ी ": 1, "ली ": 1,
    " न": 1, "ी न": 1, "ना": 1, " ना": 1,
    "ग": 1, "ाग": 1, "नाग": 1, "गर": 1, "ागर": 1,
    "ि": 1, "रि": 1, "गरि": 1, "िक": 1, "रिक": 1,
  },
  vocab: ["\n", " ", "ं", "क", "ग", "न", "प", "ब", "र", "ल", "स", "ा", "ि", "ी", "े", "ै"],
  d: 0.75,
};

const GOLDEN_PROBS: Array<[string, string, number]> = [
  ["", "न", 0.9997810132575757],
  ["न", "े", 0.9988691850142045],
  ["ने", "प", 0.9997750946969697],
  ["नेप", "ा", 0.9997869318181818],
  ["नेपा", "ल", 0.9983256392045454],
  ["नेपा", "र", 0.0006693892045454545],
  ["अज्ञात", "क", 0.07878787878787878],
];

describe("CharLM parity with glyph-ocr/glyph/lm.py", () => {
  it("matches interpolated absolute discounting probabilities to 1e-12", () => {
    const lm = CharLM.fromJSON(GOLDEN_PAYLOAD);
    for (const [hist, ch, expected] of GOLDEN_PROBS) {
      expect(lm.prob(hist, ch)).toBeCloseTo(expected, 12);
      expect(lm.logp(hist, ch)).toBeCloseTo(Math.log(expected), 12);
    }
  });

  it("loads gzipped JSON buffers via DecompressionStream", async () => {
    const gz = gzipSync(Buffer.from(JSON.stringify(GOLDEN_PAYLOAD), "utf8"));
    const lm = await CharLM.fromGzipBuffer(new Uint8Array(gz));
    expect(lm.order).toBe(4);
    expect(lm.prob("नेपा", "ल")).toBeCloseTo(0.9983256392045454, 12);
  });

  it("rejects malformed CharLM payloads", () => {
    expect(() => CharLM.fromJSON(null)).toThrow(/JSON object/i);
    expect(() => CharLM.fromJSON({ order: 5 })).toThrow(/missing key/i);
    expect(() => CharLM.fromJSON({ ...GOLDEN_PAYLOAD, order: 0 })).toThrow(/order/i);
    expect(() => CharLM.fromJSON({ ...GOLDEN_PAYLOAD, counts: { a: -1 } })).toThrow(/counts/i);
  });
});

describe("isIllegalDevaTransition parity", () => {
  it("forbids leading matras, halanta, and top signs at line/word start", () => {
    expect(isIllegalDevaTransition("", "\u093e")).toBe(true); // ा
    expect(isIllegalDevaTransition(" ", "\u094d")).toBe(true); // ्
    expect(isIllegalDevaTransition("", "\u0902")).toBe(true); // ं
    expect(isIllegalDevaTransition(" ", "\u0901")).toBe(true); // ँ
    expect(isIllegalDevaTransition("", "न")).toBe(false);
    expect(isIllegalDevaTransition(" ", "अ")).toBe(false);
  });

  it("forbids matra or halanta after halanta, matra, or independent vowel", () => {
    expect(isIllegalDevaTransition("\u094d", "\u093e")).toBe(true);
    expect(isIllegalDevaTransition("\u094d", "\u094d")).toBe(true);
    expect(isIllegalDevaTransition("\u093e", "\u0947")).toBe(true);
    expect(isIllegalDevaTransition("\u093e", "\u094d")).toBe(true);
    expect(isIllegalDevaTransition("अ", "\u093e")).toBe(true);
    expect(isIllegalDevaTransition("अ", "\u094d")).toBe(true);
    // Top signs after matra or vowel are allowed
    expect(isIllegalDevaTransition("\u093e", "\u0902")).toBe(false);
    expect(isIllegalDevaTransition("क", "\u093e")).toBe(false);
    expect(isIllegalDevaTransition("क", "\u094d")).toBe(false);
  });
});

describe("beamDecode and ctcAlignConfidence parity", () => {
  const chars = " नेपालरस\u094d\u0902";
  const K = Array.from(chars).length + 1;

  function makeRow(pairs: Array<[number, number]>): number[] {
    const r = new Array<number>(K).fill(-6.0);
    for (const [idx, val] of pairs) r[idx] = val;
    return r;
  }

  it("rescues ambiguous character via LM and matches Python ctc_align_confidence", () => {
    const lm = CharLM.fromJSON(GOLDEN_PAYLOAD);
    // Greedy picks 'नेपार' (र=2.15 > ल=2.0), but LM strongly favors 'नेपाल'
    const logits = new Float32Array([
      ...makeRow([[2, 5.0], [0, -1.0]]),
      ...makeRow([[0, 4.0]]),
      ...makeRow([[3, 5.0], [0, -1.0]]),
      ...makeRow([[0, 4.0]]),
      ...makeRow([[4, 5.0], [0, -1.0]]),
      ...makeRow([[0, 4.0]]),
      ...makeRow([[5, 5.0], [0, -1.0]]),
      ...makeRow([[0, 4.0]]),
      ...makeRow([[7, 2.15], [6, 2.0], [0, 0.5]]),
    ]);
    const lp = logSoftmax(logits, 9, K);
    const decoded = beamDecode(lp, 9, K, chars, lm, {
      alpha: 0.4,
      beta: 0.8,
      beam: 10,
      illegalFn: isIllegalDevaTransition,
    });
    expect(decoded).toBe("नेपाल");

    const probs = new Float32Array(lp.length);
    for (let i = 0; i < lp.length; i++) probs[i] = Math.exp(lp[i]);
    const conf = ctcAlignConfidence(probs, 9, K, decoded, chars);
    expect(conf).toBeCloseTo(0.8816667795181274, 5);
  });

  it("prunes illegal Devanagari transitions when illegalFn is provided", () => {
    const lm = CharLM.fromJSON(GOLDEN_PAYLOAD);
    // t=0: leading matra 'ा' (5) has higher logit than 'न' (2)
    const logits = new Float32Array([
      ...makeRow([[5, 4.0], [2, 2.5], [0, 0.0]]),
      ...makeRow([[0, 4.0]]),
      ...makeRow([[3, 5.0]]),
    ]);
    const lp = logSoftmax(logits, 3, K);
    const unguarded = beamDecode(lp, 3, K, chars, lm, { alpha: 0, beta: 0, beam: 5, illegalFn: null });
    const guarded = beamDecode(lp, 3, K, chars, lm, {
      alpha: 0,
      beta: 0,
      beam: 5,
      illegalFn: isIllegalDevaTransition,
    });
    expect(unguarded).toBe("ाे");
    expect(guarded).toBe("ने");
  });

  it("emits NFC-normalized strings from beamDecode", () => {
    const nfdChars = "\u0928\u093c"; // न + ़ -> NFC ऩ (U+0929)
    const nfdK = 3;
    const logits = new Float32Array([
      -6, 6, -6,
      -6, -6, 6,
    ]);
    const lp = logSoftmax(logits, 2, nfdK);
    const decoded = beamDecode(lp, 2, nfdK, nfdChars, null, { alpha: 0, beta: 0, beam: 4 });
    expect(decoded).toBe("\u0929");
    expect(decoded).toBe(decoded.normalize("NFC"));
  });

  it("computes blank-separated length-normalized beam scores matching summarizePath scale across crop widths", () => {
    const blankRow = makeRow([[0, 4.0]]);
    const shortLogits = new Float32Array([
      ...blankRow,
      ...makeRow([[2, 3.0], [0, 0.5]]), // न
      ...blankRow,
      ...makeRow([[3, 3.0], [0, 0.5]]), // े
      ...blankRow,
    ]);
    const paddedLogits = new Float32Array([
      ...blankRow,
      ...blankRow,
      ...blankRow,
      ...makeRow([[2, 3.0], [0, 0.5]]), // न
      ...blankRow,
      ...makeRow([[3, 3.0], [0, 0.5]]), // े
      ...blankRow,
      ...blankRow,
      ...blankRow,
    ]);

    const toProbs = (logits: Float32Array, T: number) => {
      const lp = logSoftmax(logits, T, K);
      const p = new Float32Array(lp.length);
      for (let i = 0; i < lp.length; i++) p[i] = Math.exp(lp[i]);
      return p;
    };

    const shortProbs = toProbs(shortLogits, 5);
    const paddedProbs = toProbs(paddedLogits, 9);
    const shortAligned = ctcAlignSummary(shortProbs, 5, K, "ने", chars);
    const paddedAligned = ctcAlignSummary(paddedProbs, 9, K, "ने", chars);
    const greedyRef = summarizePath(shortLogits, 5, K, new Int32Array([0, 2, 0, 3, 0]), chars);

    expect(shortAligned.conf).toBeCloseTo(ctcAlignConfidence(shortProbs, 5, K, "ने", chars), 10);
    expect(shortAligned.score).toBeCloseTo(greedyRef.score, 5);
    // Uniform blank padding must not penalize or inflate the aligned beam score
    expect(paddedAligned.score).toBeCloseTo(shortAligned.score, 5);

    // Stronger acoustic support for the same beam hypothesis must yield a higher score
    const weakerLogits = new Float32Array([
      ...blankRow,
      ...makeRow([[2, 1.0], [0, 0.5]]),
      ...blankRow,
      ...makeRow([[3, 1.0], [0, 0.5]]),
      ...blankRow,
    ]);
    const weakerAligned = ctcAlignSummary(toProbs(weakerLogits, 5), 5, K, "ने", chars);
    expect(shortAligned.score).toBeGreaterThan(weakerAligned.score);

    // Empty or unalignable inputs return { conf: 0, score: -Infinity }
    expect(ctcAlignSummary(shortProbs, 5, K, "", chars)).toEqual({ conf: 0, score: -Infinity });
    expect(ctcAlignSummary(shortProbs, 5, K, "Z", chars)).toEqual({ conf: 0, score: -Infinity });
  });
});
