/* Character n-gram language model and CTC prefix beam search decoder.
   TypeScript port of glyph-ocr/glyph/lm.py (interpolated absolute discounting +
   Devanagari orthographic transition pruning) designed to run inside a Web Worker. */

export const BOS = "\x02";

const GLM_MAGIC_0 = 0x47; // 'G'
const GLM_MAGIC_1 = 0x4c; // 'L'
const GLM_MAGIC_2 = 0x4d; // 'M'
const GLM_MAGIC_3 = 0x31; // '1'
const GLM_VERSION = 1;
const GLM_HEADER_SIZE = 32;
export const CHARLM_MAX_CACHE_ENTRIES = 16_384;

type KeyArray = Uint8Array | Uint16Array;

interface BinaryCountsTable {
  n: number;
  count: number;
  keys: KeyArray;
  vals: Uint32Array;
}

interface BinaryCtxTable {
  n: number;
  count: number;
  keys: KeyArray | null;
  tot: Uint32Array;
  typ: Uint32Array;
}

interface BinaryCharLMData {
  idWidth: 1 | 2;
  symbolCount: number;
  symToId: Map<string, number>;
  bosId: number;
  allBmp: boolean;
  emptyCtxTot: number;
  countsTables: BinaryCountsTable[];
  ctxTables: BinaryCtxTable[];
}

function align4(offset: number): number {
  return (offset + 3) & ~3;
}

function binarySearchKey(
  keys: KeyArray,
  count: number,
  n: number,
  query: Int32Array,
  queryStart: number
): number {
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const base = mid * n;
    let cmp = 0;
    for (let j = 0; j < n; j++) {
      const diff = keys[base + j] - query[queryStart + j];
      if (diff !== 0) {
        cmp = diff;
        break;
      }
    }
    if (cmp === 0) return mid;
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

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
  private readonly binary: BinaryCharLMData | null;
  private readonly queryBuf: Int32Array | null;
  private readonly numCache: Map<number, number> | null;
  private cache = new Map<string, number>();

  constructor(
    order: number,
    counts: Map<string, number>,
    ctxTot: Map<string, number>,
    ctxTyp: Map<string, number>,
    vocab: string[],
    d = 0.75,
    binary: BinaryCharLMData | null = null
  ) {
    this.order = order;
    this.counts = counts;
    this.ctxTot = ctxTot;
    this.ctxTyp = ctxTyp;
    this.vocab = vocab;
    this.d = d;
    this.binary = binary;
    this.queryBuf = binary ? new Int32Array(order) : null;
    this.numCache = binary && binary.idWidth === 1 && order <= 6 ? new Map<number, number>() : null;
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

  /** Zero-copy parser for the little-endian GLM1 binary format written by glyph-ocr/glyph/lm.py. */
  static fromBinaryBuffer(buffer: ArrayBuffer | Uint8Array): CharLM {
    let ab: ArrayBuffer;
    let baseOffset: number;
    let totalLen: number;
    if (buffer instanceof Uint8Array) {
      if ((buffer.byteOffset & 3) === 0) {
        ab = buffer.buffer as ArrayBuffer;
        baseOffset = buffer.byteOffset;
        totalLen = buffer.byteLength;
      } else {
        const aligned = buffer.slice();
        ab = aligned.buffer;
        baseOffset = 0;
        totalLen = aligned.byteLength;
      }
    } else {
      ab = buffer;
      baseOffset = 0;
      totalLen = buffer.byteLength;
    }

    if (totalLen < GLM_HEADER_SIZE) {
      throw new Error(`Invalid CharLM binary: truncated header (${totalLen} bytes)`);
    }

    const dv = new DataView(ab, baseOffset, totalLen);
    if (
      dv.getUint8(0) !== GLM_MAGIC_0 ||
      dv.getUint8(1) !== GLM_MAGIC_1 ||
      dv.getUint8(2) !== GLM_MAGIC_2 ||
      dv.getUint8(3) !== GLM_MAGIC_3
    ) {
      throw new Error("Invalid CharLM binary: bad magic header");
    }

    const version = dv.getUint16(4, true);
    if (version !== GLM_VERSION) {
      throw new Error(`Invalid CharLM binary: unsupported version ${version}`);
    }

    const idWidth = dv.getUint8(6);
    if (idWidth !== 1 && idWidth !== 2) {
      throw new Error(`Invalid CharLM binary: invalid idWidth ${idWidth}`);
    }

    const flags = dv.getUint8(7);
    if (flags !== 0) {
      throw new Error(`Invalid CharLM binary: unsupported flags ${flags}`);
    }

    const order = dv.getUint32(8, true);
    if (order < 1) {
      throw new Error("Invalid CharLM binary: 'order' must be >= 1");
    }

    const d = dv.getFloat64(12, true);
    if (!Number.isFinite(d)) {
      throw new Error("Invalid CharLM binary: 'd' must be finite");
    }

    const vocabSize = dv.getUint32(20, true);
    const symbolCount = dv.getUint32(24, true);
    const symBytesLen = dv.getUint32(28, true);
    const maxSymbols = idWidth === 1 ? 255 : 65535;
    if (symbolCount > maxSymbols || vocabSize > symbolCount) {
      throw new Error(
        `Invalid CharLM binary: invalid symbol counts (vocabSize=${vocabSize}, symbolCount=${symbolCount}, idWidth=${idWidth})`
      );
    }

    let offset = GLM_HEADER_SIZE;
    const dirBytes = order * 8;
    if (dirBytes > totalLen - offset) {
      throw new Error("Invalid CharLM binary: truncated order directory");
    }

    const countsLengths = new Uint32Array(ab, baseOffset + offset, order);
    offset += order * 4;
    const ctxLengths = new Uint32Array(ab, baseOffset + offset, order);
    offset += order * 4;

    if (symBytesLen > totalLen - offset) {
      throw new Error("Invalid CharLM binary: truncated symbol table");
    }
    const symEnd = offset + symBytesLen;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const symbols: string[] = new Array(symbolCount);
    const symToId = new Map<string, number>();
    let allBmp = true;
    let pos = offset;
    for (let i = 0; i < symbolCount; i++) {
      if (pos + 2 > symEnd) {
        throw new Error("Invalid CharLM binary: truncated symbol length");
      }
      const blen = dv.getUint16(pos, true);
      pos += 2;
      if (pos + blen > symEnd) {
        throw new Error("Invalid CharLM binary: truncated symbol bytes");
      }
      let sym: string;
      try {
        sym = decoder.decode(new Uint8Array(ab, baseOffset + pos, blen));
      } catch (err) {
        throw new Error(
          `Invalid CharLM binary: invalid UTF-8 symbol: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (symToId.has(sym)) {
        throw new Error("Invalid CharLM binary: duplicate symbol in symbol table");
      }
      symbols[i] = sym;
      symToId.set(sym, i);
      if (sym.length !== 1) {
        allBmp = false;
      }
      pos += blen;
    }
    if (pos !== symEnd) {
      throw new Error("Invalid CharLM binary: symbol table byte length mismatch");
    }

    offset = align4(symEnd);
    if (offset > totalLen) {
      throw new Error("Invalid CharLM binary: truncated symbol table padding");
    }

    const vocab = symbols.slice(0, vocabSize);
    const emptyKeys: KeyArray = idWidth === 1 ? new Uint8Array(0) : new Uint16Array(0);
    const emptyVals = new Uint32Array(0);

    const countsTables: BinaryCountsTable[] = new Array(order);
    for (let n = 1; n <= order; n++) {
      const entryCount = countsLengths[n - 1];
      if (entryCount === 0) {
        countsTables[n - 1] = { n, count: 0, keys: emptyKeys, vals: emptyVals };
        continue;
      }
      const keyCount = entryCount * n;
      const keyBytes = keyCount * idWidth;
      if (keyBytes > totalLen - offset) {
        throw new Error(`Invalid CharLM binary: truncated counts[${n}] keys`);
      }
      const keys: KeyArray =
        idWidth === 1
          ? new Uint8Array(ab, baseOffset + offset, keyCount)
          : new Uint16Array(ab, baseOffset + offset, keyCount);
      offset = align4(offset + keyBytes);
      const valBytes = entryCount * 4;
      if (valBytes > totalLen - offset) {
        throw new Error(`Invalid CharLM binary: truncated counts[${n}] values`);
      }
      const vals = new Uint32Array(ab, baseOffset + offset, entryCount);
      offset += valBytes;
      countsTables[n - 1] = { n, count: entryCount, keys, vals };
    }

    const ctxTables: BinaryCtxTable[] = new Array(order);
    for (let n = 0; n < order; n++) {
      const entryCount = ctxLengths[n];
      if (n === 0 && entryCount > 1) {
        throw new Error(`Invalid CharLM binary: ctx[0] count ${entryCount} exceeds 1`);
      }
      if (entryCount === 0) {
        ctxTables[n] = { n, count: 0, keys: null, tot: emptyVals, typ: emptyVals };
        continue;
      }
      let keys: KeyArray | null = null;
      if (n > 0) {
        const keyCount = entryCount * n;
        const keyBytes = keyCount * idWidth;
        if (keyBytes > totalLen - offset) {
          throw new Error(`Invalid CharLM binary: truncated ctx[${n}] keys`);
        }
        keys =
          idWidth === 1
            ? new Uint8Array(ab, baseOffset + offset, keyCount)
            : new Uint16Array(ab, baseOffset + offset, keyCount);
        offset = align4(offset + keyBytes);
      }
      const valBytes = entryCount * 4;
      if (valBytes * 2 > totalLen - offset) {
        throw new Error(`Invalid CharLM binary: truncated ctx[${n}] values`);
      }
      const tot = new Uint32Array(ab, baseOffset + offset, entryCount);
      offset += valBytes;
      const typ = new Uint32Array(ab, baseOffset + offset, entryCount);
      offset += valBytes;
      ctxTables[n] = { n, count: entryCount, keys, tot, typ };
    }

    if (offset !== totalLen) {
      throw new Error(`Invalid CharLM binary: trailing bytes (${totalLen - offset})`);
    }

    const emptyCtxTot = ctxTables[0].count === 1 ? ctxTables[0].tot[0] : 1;
    const bosId = symToId.get(BOS) ?? -1;

    return new CharLM(
      order,
      new Map<string, number>(),
      new Map<string, number>(),
      new Map<string, number>(),
      vocab,
      d,
      {
        idWidth,
        symbolCount,
        symToId,
        bosId,
        allBmp,
        emptyCtxTot,
        countsTables,
        ctxTables,
      }
    );
  }

  static async fromGzipBuffer(buffer: ArrayBuffer | Uint8Array): Promise<CharLM> {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let decompressed: ArrayBuffer;
    if (typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("gzip");
      const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
      decompressed = await new Response(stream).arrayBuffer();
    } else {
      throw new Error("DecompressionStream('gzip') is unavailable in this runtime");
    }

    if (decompressed.byteLength >= 4) {
      const head = new Uint8Array(decompressed, 0, 4);
      if (
        head[0] === GLM_MAGIC_0 &&
        head[1] === GLM_MAGIC_1 &&
        head[2] === GLM_MAGIC_2 &&
        head[3] === GLM_MAGIC_3
      ) {
        return CharLM.fromBinaryBuffer(decompressed);
      }
    }

    const jsonText = new TextDecoder("utf-8").decode(decompressed);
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
    if (this.binary !== null && this.queryBuf !== null) {
      return this.probBinary(hist, c, this.binary, this.queryBuf);
    }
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
    if (this.cache.size >= CHARLM_MAX_CACHE_ENTRIES) {
      this.cache.clear();
    }
    this.cache.set(key, p);
    return p;
  }

  private probBinary(hist: string, c: string, bin: BinaryCharLMData, q: Int32Array): number {
    const order = this.order;
    const ctxLen = order - 1;
    const symToId = bin.symToId;

    if (bin.allBmp) {
      const hLen = hist.length;
      const pad = ctxLen > hLen ? ctxLen - hLen : 0;
      for (let i = 0; i < pad; i++) {
        q[i] = bin.bosId;
      }
      const start = hLen > ctxLen ? hLen - ctxLen : 0;
      for (let i = pad; i < ctxLen; i++) {
        const id = symToId.get(hist[start + (i - pad)]);
        q[i] = id === undefined ? -1 : id;
      }
    } else {
      const chars = Array.from(hist);
      const hLen = chars.length;
      const pad = ctxLen > hLen ? ctxLen - hLen : 0;
      for (let i = 0; i < pad; i++) {
        q[i] = bin.bosId;
      }
      const start = hLen > ctxLen ? hLen - ctxLen : 0;
      for (let i = pad; i < ctxLen; i++) {
        const id = symToId.get(chars[start + (i - pad)]);
        q[i] = id === undefined ? -1 : id;
      }
    }

    const cIdRaw = symToId.get(c);
    const cId = cIdRaw === undefined ? -1 : cIdRaw;
    q[ctxLen] = cId;

    let numKey = 0;
    let strKey = "";
    if (this.numCache !== null) {
      for (let i = 0; i < order; i++) {
        const v = q[i];
        numKey = numKey * 256 + (v < 0 ? 255 : v);
      }
      const cached = this.numCache.get(numKey);
      if (cached !== undefined) {
        return cached;
      }
    } else {
      let h = ctxLen > 0 ? hist.slice(-ctxLen) : "";
      if (h.length < ctxLen) {
        h = BOS.repeat(ctxLen - h.length) + h;
      }
      strKey = `${h}\x00${c}`;
      const cached = this.cache.get(strKey);
      if (cached !== undefined) {
        return cached;
      }
    }

    let unigramCount = 0;
    if (cId >= 0) {
      const t1 = bin.countsTables[0];
      if (t1.count > 0) {
        const idx = binarySearchKey(t1.keys, t1.count, 1, q, ctxLen);
        if (idx >= 0) unigramCount = t1.vals[idx];
      }
    }

    let p = (unigramCount + 1) / (bin.emptyCtxTot + this.vocab.length + 1);

    for (let n = 1; n < order; n++) {
      const qStart = ctxLen - n;
      if (q[qStart] < 0) {
        // Any context containing this OOV symbol cannot exist in ctxTables[m] for m >= n.
        break;
      }
      const ctxTab = bin.ctxTables[n];
      if (ctxTab.count === 0 || ctxTab.keys === null) continue;
      const ctxIdx = binarySearchKey(ctxTab.keys, ctxTab.count, n, q, qStart);
      if (ctxIdx < 0) continue;
      const tot = ctxTab.tot[ctxIdx];
      if (!tot) continue;
      const typ = ctxTab.typ[ctxIdx];

      let cnt = 0;
      if (cId >= 0) {
        const cntTab = bin.countsTables[n];
        if (cntTab.count > 0) {
          const cntIdx = binarySearchKey(cntTab.keys, cntTab.count, n + 1, q, qStart);
          if (cntIdx >= 0) cnt = cntTab.vals[cntIdx];
        }
      }
      p = Math.max(cnt - this.d, 0) / tot + ((this.d * typ) / tot) * p;
    }

    if (this.numCache !== null) {
      if (this.numCache.size >= CHARLM_MAX_CACHE_ENTRIES) {
        this.numCache.clear();
      }
      this.numCache.set(numKey, p);
    } else {
      if (this.cache.size >= CHARLM_MAX_CACHE_ENTRIES) {
        this.cache.clear();
      }
      this.cache.set(strKey, p);
    }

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
  let runStarts = 0;
  let nonBlank = 0;
  let nonBlankLogp = 0;
  let blank = 0;
  let blankLogp = 0;
  for (let t = T - 1; t >= 0; t--) {
    const cls = ext[s];
    const prevS = t > 0 ? bp[t * S + s] : -1;
    const lp = logProb(t, cls);
    if (cls !== 0) {
      if (t === 0 || prevS !== s) {
        sumProb += probs[t * K + cls];
        runStarts++;
      }
      nonBlank++;
      nonBlankLogp += lp;
    } else {
      blank++;
      blankLogp += lp;
    }
    s = prevS;
  }
  const conf = runStarts > 0 ? sumProb / runStarts : 0;
  const score =
    nonBlank > 0 ? nonBlankLogp / nonBlank + (blank > 0 ? blankLogp / blank : 0) : -Infinity;
  return { conf, score };
}

/** Per-character mean CharLM log-probability for `text`, matching `beamDecode` prefix scoring.
 *  Length-normalized by emitted character count so scores stay comparable across crop widths. */
export function meanLmLogProb(text: string, lm: CharLM): number {
  const chars = Array.from(text);
  if (chars.length === 0) return 0;
  let prefix = "";
  let sum = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    sum += lm.logp(prefix, ch);
    prefix += ch;
  }
  return sum / chars.length;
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
