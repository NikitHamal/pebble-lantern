/* Character n-gram language model and CTC prefix beam search decoder.
   TypeScript port of glyph-ocr/glyph/lm.py (interpolated absolute discounting +
   Devanagari orthographic transition pruning) designed to run inside a Web Worker. */

export const BOS = "\x02";

export interface CharLMPayload {
  order: number;
  counts: Record<string, number>;
  ctx_tot: Record<string, number>;
  ctx_typ: Record<string, number>;
  vocab: string[];
  d: number;
}

export interface BeamDecodeOptions {
  alpha?: number;
  beta?: number;
  beam?: number;
  prune?: number;
  topk?: number;
  illegalFn?: ((prev: string, cur: string) => boolean) | null;
}

function validateCountMap(obj: unknown, field: string): Map<string, number> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`Invalid CharLM '${field}': expected object`);
  }
  const map = new Map<string, number>();
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
      throw new Error(`Invalid CharLM '${field}' entry for '${k}': expected non-negative integer`);
    }
    map.set(k, v);
  }
  return map;
}

export class CharLM {
  readonly order: number;
  readonly counts: Map<string, number>;
  readonly ctxTot: Map<string, number>;
  readonly ctxTyp: Map<string, number>;
  readonly vocab: string[];
  readonly d: number;
  private cache = new Map<string, number>();

  constructor(
    order: number,
    counts: Map<string, number>,
    ctxTot: Map<string, number>,
    ctxTyp: Map<string, number>,
    vocab: string[],
    d = 0.75
  ) {
    this.order = order;
    this.counts = counts;
    this.ctxTot = ctxTot;
    this.ctxTyp = ctxTyp;
    this.vocab = vocab;
    this.d = d;
  }

  static fromJSON(raw: unknown): CharLM {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Invalid CharLM payload: expected JSON object");
    }
    const o = raw as Record<string, unknown>;
    for (const key of ["order", "counts", "ctx_tot", "ctx_typ", "vocab", "d"]) {
      if (!(key in o)) {
        throw new Error(`Invalid CharLM payload: missing key '${key}'`);
      }
    }
    const order = o.order;
    if (typeof order !== "number" || !Number.isInteger(order) || order < 1) {
      throw new Error("Invalid CharLM 'order': expected positive integer");
    }
    const d = o.d;
    if (typeof d !== "number" || !Number.isFinite(d)) {
      throw new Error("Invalid CharLM 'd': expected finite number");
    }
    const vocab = o.vocab;
    if (!Array.isArray(vocab) || !vocab.every((v) => typeof v === "string")) {
      throw new Error("Invalid CharLM 'vocab': expected array of strings");
    }
    const counts = validateCountMap(o.counts, "counts");
    const ctxTot = validateCountMap(o.ctx_tot, "ctx_tot");
    const ctxTyp = validateCountMap(o.ctx_typ, "ctx_typ");
    return new CharLM(order, counts, ctxTot, ctxTyp, vocab, d);
  }

  static async fromGzipBuffer(buffer: ArrayBuffer | Uint8Array): Promise<CharLM> {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let jsonText: string;
    if (typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("gzip");
      const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
      jsonText = await new Response(stream).text();
    } else {
      throw new Error("DecompressionStream('gzip') is unavailable in this runtime");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (err) {
      throw new Error(`Failed to parse CharLM JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    return CharLM.fromJSON(parsed);
  }

  /** Interpolated absolute discounting probability P(c | hist), mirroring glyph-ocr/glyph/lm.py. */
  prob(hist: string, c: string): number {
    let h = this.order > 1 ? hist.slice(-(this.order - 1)) : "";
    if (h.length < this.order - 1) {
      h = BOS.repeat(this.order - 1 - h.length) + h;
    }
    const key = `${h}\x00${c}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    let p = ((this.counts.get(c) ?? 0) + 1) / ((this.ctxTot.get("") ?? 1) + this.vocab.length + 1);
    for (let n = 1; n < this.order; n++) {
      const sub = h.slice(h.length - n);
      const tot = this.ctxTot.get(sub);
      if (!tot) continue;
      const cnt = this.counts.get(sub + c) ?? 0;
      const typ = this.ctxTyp.get(sub) ?? 0;
      p = Math.max(cnt - this.d, 0) / tot + ((this.d * typ) / tot) * p;
    }
    if (this.cache.size > 400_000) {
      this.cache.clear();
    }
    this.cache.set(key, p);
    return p;
  }

  logp(hist: string, c: string): number {
    return Math.log(this.prob(hist, c));
  }
}

export function logSumExp(a: number, b: number): number {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const m = a > b ? a : b;
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

/** Return true if emitting Devanagari char `cur` after `prev` is orthographically illegal.
 *  Mirrors `is_illegal_deva_transition` in glyph-ocr/glyph/lm.py. */
export function isIllegalDevaTransition(prev: string, cur: string): boolean {
  if (!cur) return false;
  const isMatra = cur >= "\u093e" && cur <= "\u094c";
  const isHal = cur === "\u094d";
  const isTop = cur === "\u0901" || cur === "\u0902" || cur === "\u0903";
  if (!prev || prev === " ") {
    return isMatra || isHal || isTop;
  }
  if (prev === "\u094d" || (prev >= "\u093e" && prev <= "\u094c") || (prev >= "\u0904" && prev <= "\u0914")) {
    return isMatra || isHal;
  }
  return false;
}

/** Row-wise log-softmax over flattened (T, K) logits, mirroring glyph-ocr/glyph/lm.py::log_softmax. */
export function logSoftmax(logits: Float32Array, T: number, K: number): Float32Array {
  const out = new Float32Array(T * K);
  for (let t = 0; t < T; t++) {
    const base = t * K;
    let maxVal = -Infinity;
    for (let k = 0; k < K; k++) {
      const v = logits[base + k];
      if (v > maxVal) maxVal = v;
    }
    let sumExp = 0;
    for (let k = 0; k < K; k++) {
      sumExp += Math.exp(logits[base + k] - maxVal);
    }
    const logZ = maxVal + Math.log(sumExp);
    for (let k = 0; k < K; k++) {
      out[base + k] = logits[base + k] - logZ;
    }
  }
  return out;
}

/** CTC prefix beam search mirroring `beam_decode` in glyph-ocr/glyph/lm.py.
 *  `logProbs`: flattened (T, K) log-softmax probabilities, class 0 = blank.
 *  Returns NFC-normalized best prefix string. */
export function beamDecode(
  logProbs: Float32Array,
  T: number,
  K: number,
  chars: string | readonly string[],
  lm: CharLM | null,
  options: BeamDecodeOptions = {}
): string {
  const alpha = options.alpha ?? 0.4;
  const beta = options.beta ?? 0.8;
  const beam = options.beam ?? 10;
  const prune = options.prune ?? 1e-3;
  const topk = options.topk ?? 6;
  const illegalFn = options.illegalFn ?? null;

  const vocab = typeof chars === "string" ? Array.from(chars) : chars;
  const NEG = -Infinity;
  let beams = new Map<string, [number, number]>([["", [0.0, NEG]]]);
  const lmScore = new Map<string, number>([["", 0.0]]);
  const lthr = Math.log(prune);

  // Reusable index array for finding top-k classes per timestep
  const topIdx = new Int32Array(Math.min(topk, K));
  const topVal = new Float64Array(Math.min(topk, K));

  for (let t = 0; t < T; t++) {
    const base = t * K;
    const kLimit = Math.min(topk, K);
    let filled = 0;
    for (let c = 0; c < K; c++) {
      const v = logProbs[base + c];
      if (v <= lthr) continue;
      if (filled < kLimit) {
        let pos = filled;
        while (pos > 0 && topVal[pos - 1] < v) {
          topVal[pos] = topVal[pos - 1];
          topIdx[pos] = topIdx[pos - 1];
          pos--;
        }
        topVal[pos] = v;
        topIdx[pos] = c;
        filled++;
      } else if (v > topVal[kLimit - 1]) {
        let pos = kLimit - 1;
        while (pos > 0 && topVal[pos - 1] < v) {
          topVal[pos] = topVal[pos - 1];
          topIdx[pos] = topIdx[pos - 1];
          pos--;
        }
        topVal[pos] = v;
        topIdx[pos] = c;
      }
    }

    const cand: number[] = [];
    let hasBlank = false;
    for (let i = 0; i < filled; i++) {
      const c = topIdx[i];
      cand.push(c);
      if (c === 0) hasBlank = true;
    }
    if (!hasBlank) cand.push(0);

    const nxt = new Map<string, [number, number]>();
    const add = (pref: string, pb: number, pnb: number) => {
      const existing = nxt.get(pref);
      if (existing) {
        existing[0] = logSumExp(existing[0], pb);
        existing[1] = logSumExp(existing[1], pnb);
      } else {
        nxt.set(pref, [pb, pnb]);
      }
    };

    for (const [pref, [pb, pnb]] of beams) {
      const ptot = logSumExp(pb, pnb);
      const last = pref.length > 0 ? pref[pref.length - 1] : "";
      for (let ci = 0; ci < cand.length; ci++) {
        const c = cand[ci];
        const lp = logProbs[base + c];
        if (c === 0) {
          add(pref, ptot + lp, NEG);
          continue;
        }
        const ch = vocab[c - 1];
        if (ch === undefined) continue;
        let newp: number;
        if (ch === last) {
          add(pref, NEG, pnb + lp);
          newp = pb + lp;
        } else {
          newp = ptot + lp;
        }
        if (illegalFn !== null && illegalFn(last, ch)) {
          continue;
        }
        const npref = pref + ch;
        if (!lmScore.has(npref)) {
          const prevLm = lmScore.get(pref) ?? 0.0;
          lmScore.set(npref, prevLm + (lm ? alpha * lm.logp(pref, ch) : 0.0) + beta);
        }
        add(npref, NEG, newp);
      }
    }

    const ranked = Array.from(nxt.entries()).sort((a, b) => {
      const sa = logSumExp(a[1][0], a[1][1]) + (lmScore.get(a[0]) ?? 0.0);
      const sb = logSumExp(b[1][0], b[1][1]) + (lmScore.get(b[0]) ?? 0.0);
      return sb - sa;
    });
    beams = new Map(ranked.slice(0, beam));
  }

  let bestPref = "";
  let bestScore = -Infinity;
  for (const [pref, [pb, pnb]] of beams) {
    const sc = logSumExp(pb, pnb) + (lmScore.get(pref) ?? 0.0);
    if (sc > bestScore) {
      bestScore = sc;
      bestPref = pref;
    }
  }
  return bestPref.normalize("NFC");
}

export interface CtcAlignmentSummary {
  conf: number;
  score: number;
}

/** Beam-aligned confidence and length-normalized acoustic path score via CTC forced Viterbi
 *  alignment of `text` against probabilities (T, K). Separates non-blank and blank mean
 *  log-probabilities like `summarizePath` in recognition.ts so Pad-TTA retry scores remain
 *  comparable across different crop widths and between greedy and beam candidates. */
export function ctcAlignSummary(
  probs: Float32Array,
  T: number,
  K: number,
  text: string,
  chars: string | readonly string[]
): CtcAlignmentSummary {
  if (!text || T === 0) return { conf: 0, score: -Infinity };
  const vocab = typeof chars === "string" ? Array.from(chars) : chars;
  const stoi = new Map<string, number>();
  for (let i = 0; i < vocab.length; i++) {
    stoi.set(vocab[i], i + 1);
  }
  const textChars = Array.from(text);
  const target: number[] = [];
  for (const ch of textChars) {
    const id = stoi.get(ch);
    if (id === undefined) return { conf: 0, score: -Infinity };
    target.push(id);
  }
  if (target.length === 0) return { conf: 0, score: -Infinity };

  const S = 2 * target.length + 1;
  const ext = new Int32Array(S);
  for (let i = 0; i < target.length; i++) {
    ext[2 * i + 1] = target[i];
  }
  const skipOk = new Uint8Array(S);
  for (let s = 2; s < S; s++) {
    if (ext[s] !== 0 && ext[s] !== ext[s - 2]) {
      skipOk[s] = 1;
    }
  }

  const dp = new Float64Array(T * S).fill(-Infinity);
  const bp = new Int32Array(T * S);
  const logProb = (t: number, cls: number) => Math.log(Math.max(1e-12, Math.min(1.0, probs[t * K + cls])));

  dp[0] = logProb(0, 0);
  dp[1] = logProb(0, ext[1]);

  for (let t = 1; t < T; t++) {
    const prevOff = (t - 1) * S;
    const curOff = t * S;
    for (let s = 0; s < S; s++) {
      let best = dp[prevOff + s];
      let src = s;
      if (s >= 1) {
        const cand1 = dp[prevOff + s - 1];
        if (cand1 > best) {
          best = cand1;
          src = s - 1;
        }
      }
      if (s >= 2 && skipOk[s]) {
        const cand2 = dp[prevOff + s - 2];
        if (cand2 > best) {
          best = cand2;
          src = s - 2;
        }
      }
      dp[curOff + s] = best + logProb(t, ext[s]);
      bp[curOff + s] = src;
    }
  }

  const lastOff = (T - 1) * S;
  const endState = dp[lastOff + S - 1] >= dp[lastOff + S - 2] ? S - 1 : S - 2;
  if (!Number.isFinite(dp[lastOff + endState])) return { conf: 0, score: -Infinity };

  let s = endState;
  let sumProb = 0;
  let nonBlank = 0;
  let nonBlankLogp = 0;
  let blank = 0;
  let blankLogp = 0;
  for (let t = T - 1; t >= 0; t--) {
    const cls = ext[s];
    const lp = logProb(t, cls);
    if (cls !== 0) {
      sumProb += probs[t * K + cls];
      nonBlank++;
      nonBlankLogp += lp;
    } else {
      blank++;
      blankLogp += lp;
    }
    s = bp[t * S + s];
  }
  const conf = nonBlank > 0 ? sumProb / nonBlank : 0;
  const score =
    nonBlank > 0 ? nonBlankLogp / nonBlank + (blank > 0 ? blankLogp / blank : 0) : -Infinity;
  return { conf, score };
}

/** Beam-aligned confidence via CTC forced Viterbi alignment of `text` against probabilities (T, K).
 *  Mirrors `ctc_align_confidence` in glyph-ocr/glyph/lm.py. */
export function ctcAlignConfidence(
  probs: Float32Array,
  T: number,
  K: number,
  text: string,
  chars: string | readonly string[]
): number {
  return ctcAlignSummary(probs, T, K, text, chars).conf;
}
