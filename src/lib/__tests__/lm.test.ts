import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  beamDecode,
  BOS,
  CharLM,
  CHARLM_MAX_CACHE_ENTRIES,
  ctcAlignConfidence,
  ctcAlignSummary,
  isIllegalDevaTransition,
  logSoftmax,
  meanLmLogProb,
  type CharLMPayload,
} from "../lm";
import {
  decodeAndSummarizeWithProbs,
  makeGroups,
  REVIEW_CONFIDENCE_THRESHOLD,
  summarizePath,
} from "../recognition";

// Golden GLM1 binary fixture generated directly by glyph-ocr/glyph/lm.py::CharLM.to_binary()
// from GOLDEN_PAYLOAD below.
const GOLDEN_GLM1_BYTES = Uint8Array.from(
  Buffer.from(
    "R0xNMQEAAQAEAAAAAAAAAAAA6D8QAAAAEQAAAE8AAAAQAAAAGQAAABoAAAAaAAAAAQAAABAAAAAYAAAAGAAAAAEACgEAIAMA4KSCAwDgpJUDAOCklwMA4KSoAwDgpKoDAOCkrAMA4KSwAwDgpLIDAOCkuAMA4KS+AwDgpL8DAOClgAMA4KWHAwDgpYgBAAIAAAECAwQFBgcICQoLDA0ODwwAAAAMAAAABAAAAAwAAAAEAAAAEAAAAAwAAAAEAAAADAAAAAwAAAAEAAAAFAAAAAQAAAAEAAAADAAAAAQAAAABBQEHAQoCAwMAAwsECAULBQ4GCwcPCAAIAwgMCQEJDQoICwQLCAsJDAMNAQ4GDwIQBQAABAAAAAQAAAAEAAAABAAAAAgAAAAEAAAABAAAAAQAAAAMAAAADAAAAAQAAAAEAAAABAAAAAQAAAAIAAAABAAAAAQAAAAEAAAABAAAAAwAAAAEAAAABAAAAAwAAAAEAAAADAAAAAEFCwEHDwEKCAIDAAMLCAQIDAULBAUOBgYLCQcPAggDCwgMAwkBBwkBCgkNAQoIAwsECAsIAAsJAQsJDQwDAA0BBQ4GCw8CAxAFDhAQBQAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAwAAAAMAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAACAAAAAQAAAAEAAAABAAAAAwAAAAEAAAADAAAAAwAAAABBQsEAQcPAgEKCAMDCwgABAgMAwULBAgFDgYLBgsJAQYLCQ0HDwIDCAMLCAgMAwAJAQcPCQEKCAkNAQUKCAMLCwQIDAsJAQcLCQEKCwkNAQ0BBQsOBgsJDwIDABAFDgYQEAUOEBAQBQQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAwAAAAIAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAwAAAAEAAAADAAAAAwAAAAMAAAAlAAAABAAAAABAgMEBQYHCAkKCwwNDg8QDAAAAAQAAAAMAAAABAAAABAAAAAMAAAABAAAAAwAAAAMAAAABAAAABQAAAAEAAAABAAAAAwAAAAEAAAADAAAAAMAAAABAAAAAgAAAAEAAAACAAAAAQAAAAEAAAADAAAAAgAAAAEAAAADAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABBQEHAQoCAwMLBAgFCwUOBgsHDwgDCAwJAQkNCggLBAsICwkMAw0BDgYPAhAFEBAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAADAAAAAwAAAAEAAAABAAAAAQAAAAIAAAABAAAAAQAAAAEAAAABAAAAAwAAAAEAAAABAAAAAwAAAAEAAAADAAAAAwAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAACAAAAAQAAAAEAAAABAAAAAQAAAAIAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABBQsBBw8BCggDCwgECAwFCwQFDgYGCwkHDwIIAwsIDAMJAQcJAQoJDQEKCAMLBAgLCQELCQ0NAQUOBgsPAgMQBQ4QEAUQEBAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAMAAAADAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAACAAAAAQAAAAEAAAADAAAAAQAAAAMAAAADAAAAAwAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAgAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAgAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAA=",
    "base64"
  )
);

/** Minimal TypeScript GLM1 encoder for constructing synthetic Uint8/Uint16 test fixtures. */
function encodeGlm1(payload: CharLMPayload): Uint8Array {
  const symbols: string[] = [...payload.vocab];
  const symToId = new Map<string, number>();
  symbols.forEach((s, i) => symToId.set(s, i));
  const vocabSize = symbols.length;
  if (!symToId.has(BOS)) {
    symToId.set(BOS, symbols.length);
    symbols.push(BOS);
  }
  const extra = new Set<string>();
  for (const map of [payload.counts, payload.ctx_tot, payload.ctx_typ]) {
    for (const k of Object.keys(map)) {
      for (const ch of Array.from(k)) {
        if (!symToId.has(ch)) extra.add(ch);
      }
    }
  }
  for (const ch of Array.from(extra).sort()) {
    symToId.set(ch, symbols.length);
    symbols.push(ch);
  }
  const symbolCount = symbols.length;
  const idWidth = symbolCount <= 255 ? 1 : 2;
  const encoder = new TextEncoder();
  const symChunks: Uint8Array[] = [];
  let symBytesLen = 0;
  for (const s of symbols) {
    const enc = encoder.encode(s);
    const entry = new Uint8Array(2 + enc.length);
    new DataView(entry.buffer).setUint16(0, enc.length, true);
    entry.set(enc, 2);
    symChunks.push(entry);
    symBytesLen += entry.length;
  }

  const cmpTuple = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  };

  const countBuckets: Array<Array<[number[], number]>> = Array.from({ length: payload.order }, () => []);
  for (const [k, v] of Object.entries(payload.counts)) {
    const ids = Array.from(k).map((ch) => symToId.get(ch)!);
    countBuckets[ids.length - 1].push([ids, v]);
  }
  for (const b of countBuckets) b.sort((a, c) => cmpTuple(a[0], c[0]));

  const ctxBuckets: Array<Array<[number[], number, number]>> = Array.from({ length: payload.order }, () => []);
  const ctxKeys = new Set([...Object.keys(payload.ctx_tot), ...Object.keys(payload.ctx_typ)]);
  for (const k of ctxKeys) {
    const ids = Array.from(k).map((ch) => symToId.get(ch)!);
    ctxBuckets[ids.length].push([ids, payload.ctx_tot[k] ?? 0, payload.ctx_typ[k] ?? 0]);
  }
  for (const b of ctxBuckets) b.sort((a, c) => cmpTuple(a[0], c[0]));

  const align4 = (n: number) => (n + 3) & ~3;
  let total = align4(32 + payload.order * 8 + symBytesLen);
  for (let n = 1; n <= payload.order; n++) {
    const c = countBuckets[n - 1].length;
    if (c > 0) total += align4(c * n * idWidth) + c * 4;
  }
  for (let n = 0; n < payload.order; n++) {
    const c = ctxBuckets[n].length;
    if (c > 0) total += (n > 0 ? align4(c * n * idWidth) : 0) + c * 8;
  }

  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set([0x47, 0x4c, 0x4d, 0x31], 0);
  dv.setUint16(4, 1, true);
  dv.setUint8(6, idWidth);
  dv.setUint8(7, 0);
  dv.setUint32(8, payload.order, true);
  dv.setFloat64(12, payload.d, true);
  dv.setUint32(20, vocabSize, true);
  dv.setUint32(24, symbolCount, true);
  dv.setUint32(28, symBytesLen, true);

  let off = 32;
  for (let i = 0; i < payload.order; i++) {
    dv.setUint32(off, countBuckets[i].length, true);
    off += 4;
  }
  for (let i = 0; i < payload.order; i++) {
    dv.setUint32(off, ctxBuckets[i].length, true);
    off += 4;
  }
  for (const chunk of symChunks) {
    out.set(chunk, off);
    off += chunk.length;
  }
  off = align4(off);

  for (let n = 1; n <= payload.order; n++) {
    const bucket = countBuckets[n - 1];
    if (bucket.length === 0) continue;
    for (const [ids] of bucket) {
      for (const id of ids) {
        if (idWidth === 1) out[off++] = id;
        else {
          dv.setUint16(off, id, true);
          off += 2;
        }
      }
    }
    off = align4(off);
    for (const [, v] of bucket) {
      dv.setUint32(off, v, true);
      off += 4;
    }
  }

  for (let n = 0; n < payload.order; n++) {
    const bucket = ctxBuckets[n];
    if (bucket.length === 0) continue;
    if (n > 0) {
      for (const [ids] of bucket) {
        for (const id of ids) {
          if (idWidth === 1) out[off++] = id;
          else {
            dv.setUint16(off, id, true);
            off += 2;
          }
        }
      }
      off = align4(off);
    }
    for (const [, tot] of bucket) {
      dv.setUint32(off, tot, true);
      off += 4;
    }
    for (const [, , typ] of bucket) {
      dv.setUint32(off, typ, true);
      off += 4;
    }
  }
  return out;
}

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

  it("loads Python-generated GLM1 binary and matches probabilities to 1e-12", async () => {
    const gz = gzipSync(GOLDEN_GLM1_BYTES);
    const lm = await CharLM.fromGzipBuffer(new Uint8Array(gz));
    expect(lm.order).toBe(4);
    expect(lm.vocab).toEqual(GOLDEN_PAYLOAD.vocab);
    for (const [hist, ch, expected] of GOLDEN_PROBS) {
      expect(lm.prob(hist, ch)).toBeCloseTo(expected, 12);
      expect(lm.logp(hist, ch)).toBeCloseTo(Math.log(expected), 12);
    }
    // Also verify unaligned Uint8Array view works cleanly
    const padded = new Uint8Array(GOLDEN_GLM1_BYTES.byteLength + 1);
    padded.set(GOLDEN_GLM1_BYTES, 1);
    const lmUnaligned = CharLM.fromBinaryBuffer(padded.subarray(1));
    for (const [hist, ch, expected] of GOLDEN_PROBS) {
      expect(lmUnaligned.prob(hist, ch)).toBeCloseTo(expected, 12);
    }
  });

  it("supports Uint16 symbol IDs when vocabulary exceeds 255 symbols", () => {
    const vocab = Array.from({ length: 265 }, (_, i) => String.fromCharCode(0x0100 + i));
    const counts: Record<string, number> = {};
    const ctxTot: Record<string, number> = { "": 530 };
    const ctxTyp: Record<string, number> = { "": 265 };
    for (let i = 0; i < vocab.length; i++) {
      const a = vocab[i];
      const b = vocab[(i + 1) % vocab.length];
      counts[a] = 2;
      counts[a + b] = 2;
      ctxTot[a] = 2;
      ctxTyp[a] = 1;
    }
    const payload: CharLMPayload = {
      order: 2,
      counts,
      ctx_tot: ctxTot,
      ctx_typ: ctxTyp,
      vocab,
      d: 0.75,
    };
    const bin = encodeGlm1(payload);
    expect(bin[6]).toBe(2); // Uint16 idWidth
    const lmJson = CharLM.fromJSON(payload);
    const lmBin = CharLM.fromBinaryBuffer(bin);
    for (const [h, c] of [
      ["", vocab[0]],
      [vocab[0], vocab[1]],
      [vocab[260], vocab[261]],
      [vocab[260], vocab[5]],
      ["?", vocab[0]],
      [vocab[0], "?"],
    ]) {
      expect(lmBin.prob(h, c)).toBeCloseTo(lmJson.prob(h, c), 12);
    }
  });

  it("rejects malformed or truncated GLM1 binary buffers", async () => {
    // Truncated header
    expect(() => CharLM.fromBinaryBuffer(GOLDEN_GLM1_BYTES.subarray(0, 16))).toThrow(/truncated header/i);

    // Bad magic
    const badMagic = GOLDEN_GLM1_BYTES.slice();
    badMagic[0] = 0x58;
    expect(() => CharLM.fromBinaryBuffer(badMagic)).toThrow(/magic/i);

    // Unsupported version
    const badVer = GOLDEN_GLM1_BYTES.slice();
    new DataView(badVer.buffer).setUint16(4, 2, true);
    expect(() => CharLM.fromBinaryBuffer(badVer)).toThrow(/version/i);

    // Invalid idWidth
    const badWidth = GOLDEN_GLM1_BYTES.slice();
    badWidth[6] = 4;
    expect(() => CharLM.fromBinaryBuffer(badWidth)).toThrow(/idWidth/i);

    // Non-zero flags
    const badFlags = GOLDEN_GLM1_BYTES.slice();
    badFlags[7] = 1;
    expect(() => CharLM.fromBinaryBuffer(badFlags)).toThrow(/flags/i);

    // Invalid order = 0
    const badOrder = GOLDEN_GLM1_BYTES.slice();
    new DataView(badOrder.buffer).setUint32(8, 0, true);
    expect(() => CharLM.fromBinaryBuffer(badOrder)).toThrow(/order/i);

    // Non-finite d
    const badD = GOLDEN_GLM1_BYTES.slice();
    new DataView(badD.buffer).setFloat64(12, Number.NaN, true);
    expect(() => CharLM.fromBinaryBuffer(badD)).toThrow(/'d'/i);

    // vocabSize > symbolCount
    const badVocab = GOLDEN_GLM1_BYTES.slice();
    new DataView(badVocab.buffer).setUint32(20, 200, true);
    expect(() => CharLM.fromBinaryBuffer(badVocab)).toThrow(/symbol counts/i);

    // Truncated payload
    expect(() => CharLM.fromBinaryBuffer(GOLDEN_GLM1_BYTES.subarray(0, GOLDEN_GLM1_BYTES.byteLength - 8))).toThrow(
      /truncated/i
    );

    // Trailing unexpected bytes
    const trailing = new Uint8Array(GOLDEN_GLM1_BYTES.byteLength + 4);
    trailing.set(GOLDEN_GLM1_BYTES, 0);
    expect(() => CharLM.fromBinaryBuffer(trailing)).toThrow(/trailing bytes/i);

    // Gzipped truncated GLM1 rejected by fromGzipBuffer
    const gzBad = gzipSync(GOLDEN_GLM1_BYTES.subarray(0, 40));
    await expect(CharLM.fromGzipBuffer(new Uint8Array(gzBad))).rejects.toThrow(/truncated/i);
  });

  it("caps probability cache size at CHARLM_MAX_CACHE_ENTRIES (16,384)", () => {
    const lm = CharLM.fromBinaryBuffer(GOLDEN_GLM1_BYTES);
    const v = lm.vocab;
    for (let i = 0; i < CHARLM_MAX_CACHE_ENTRIES + 500; i++) {
      const h = v[i % v.length] + v[(i >> 4) % v.length] + v[(i >> 8) % v.length];
      const c = v[(i >> 12) % v.length];
      lm.prob(h, c);
    }
    const internalCache = (lm as unknown as { numCache: Map<number, number> }).numCache;
    expect(internalCache.size).toBeLessThanOrEqual(CHARLM_MAX_CACHE_ENTRIES);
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

  it("computes run-start confidence matching decodeAndSummarizeWithProbs on multi-frame character runs", () => {
    const groups = makeGroups(chars);
    // Each character in 'नेपाल' has an uncertain run-start frame (~0.56 prob) followed by
    // three high-confidence continuation frames (~0.99 prob). Averaging all non-blank frames
    // would inflate conf above 0.85, whereas run-start averaging preserves conf < 0.85.
    const lowStart = (cls: number) => makeRow([[cls, 1.3], [0, 1.0]]);
    const highCont = (cls: number) => makeRow([[cls, 6.0], [0, 0.0]]);
    const blankRow = makeRow([[0, 5.0]]);
    const logits = new Float32Array([
      ...lowStart(2), ...highCont(2), ...highCont(2), ...highCont(2), ...blankRow, // न
      ...lowStart(3), ...highCont(3), ...highCont(3), ...highCont(3), ...blankRow, // े
      ...lowStart(4), ...highCont(4), ...highCont(4), ...highCont(4), ...blankRow, // प
      ...lowStart(5), ...highCont(5), ...highCont(5), ...highCont(5), ...blankRow, // ा
      ...lowStart(6), ...highCont(6), ...highCont(6), ...highCont(6), // ल
    ]);
    const T = logits.length / K;
    const greedy = decodeAndSummarizeWithProbs(logits, T, K, groups, chars, false);
    const aligned = ctcAlignSummary(greedy.probs, T, K, greedy.text, chars);

    expect(greedy.text).toBe("नेपाल");
    expect(greedy.conf).toBeLessThan(REVIEW_CONFIDENCE_THRESHOLD);
    expect(aligned.conf).toBeCloseTo(greedy.conf, 6);
    expect(ctcAlignConfidence(greedy.probs, T, K, greedy.text, chars)).toBeCloseTo(greedy.conf, 6);
    expect(aligned.score).toBeCloseTo(greedy.score, 5);

    // Repeated character separated by blank ('नन') counts both run starts
    const repLogits = new Float32Array([
      ...lowStart(2), ...highCont(2),
      ...blankRow,
      ...lowStart(2), ...highCont(2),
    ]);
    const repT = repLogits.length / K;
    const repGreedy = decodeAndSummarizeWithProbs(repLogits, repT, K, groups, chars, false);
    const repAligned = ctcAlignSummary(repGreedy.probs, repT, K, repGreedy.text, chars);
    expect(repGreedy.text).toBe("नन");
    expect(repAligned.conf).toBeCloseTo(repGreedy.conf, 6);
  });

  it("computes length-normalized meanLmLogProb matching CharLM prefix transitions", () => {
    const lm = CharLM.fromJSON(GOLDEN_PAYLOAD);
    expect(meanLmLogProb("", lm)).toBe(0);
    const nepal = meanLmLogProb("नेपाल", lm);
    const nepar = meanLmLogProb("नेपार", lm);
    const expectedNepal =
      (lm.logp("", "न") +
        lm.logp("न", "े") +
        lm.logp("ने", "प") +
        lm.logp("नेप", "ा") +
        lm.logp("नेपा", "ल")) /
      5;
    expect(nepal).toBeCloseTo(expectedNepal, 12);
    expect(nepal).toBeGreaterThan(nepar);
  });
});
