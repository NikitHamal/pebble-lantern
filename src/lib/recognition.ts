/* Pure CTC recognition decoding, path scoring, line filtering, and wide-line stitching.
   Extracted from ocr.worker.ts so it can be unit-tested independently of WebWorker globals. */

import type { Box } from "./detect";

export type LineResult = {
  box: Box;
  recognitionBox?: Box;
  text: string;
  confidence: number;
  rawConfidence?: number;
  usedPadTta?: boolean;
  ms: number;
  isTableCell?: boolean;
  review?: boolean;
};

export type Groups = {
  lat: Set<number>;
  adig: Set<number>;
  ddig: Set<number>;
  dev: Set<number>;
  matra: Set<number>;
  indep: Set<number>;
  top: Set<number>;
  halanta: number;
  space: number;
};

export const REVIEW_CONFIDENCE_THRESHOLD = 0.85;
export const DEFAULT_LM_DEVANAGARI_THRESHOLD = 0.5;
export const DEFAULT_BORDER_FILL = 250;
export const PAD_PIXEL_VALUE = 250 / 255;
export const BATCH_MAX_SIZE = 8;
export const BATCH_MAX_WIDTH_RATIO = 1.25;
export const MODEL_STRIDE_W = 4;
export const SINGLE_THREAD_MAX_BATCH_WIDTH = 160;
export const SINGLE_THREAD_MAX_WIDTH_RATIO = 1.05;

export type WidthBucket<T extends { outW: number }> = {
  width: number;
  items: T[];
};

export type BatchPolicy = {
  maxBatchSize: number;
  maxWidthRatio: number;
  narrowMaxBatchSize: number;
  narrowMaxWidth: number;
  narrowMaxWidthRatio: number;
};

export type BatchRuntimeContext = {
  numThreads?: number;
  executionProvider?: string;
};

/** Resolves the width-bucketing batch policy from model capabilities and active ORT thread/provider state.
 *  Multi-threaded WASM (`numThreads > 1`) and WebGPU enable full width-bucketed batching (`<= 8`, ratio `1.25`).
 *  Single-threaded WASM disables variable-width batching on wide crops (`maxBatchSize = 1`) and allows
 *  tight-ratio batching (`<= 1.05`) only on narrow crops (`outW <= 160`). */
export function resolveBatchPolicy(
  session: { inputNames: readonly string[] },
  ort?: { env?: { wasm?: { numThreads?: number } } },
  runtime?: BatchRuntimeContext
): BatchPolicy {
  if (!session.inputNames.includes("widths")) {
    return {
      maxBatchSize: 1,
      maxWidthRatio: 1,
      narrowMaxBatchSize: 1,
      narrowMaxWidth: 0,
      narrowMaxWidthRatio: 1,
    };
  }
  const isWebGpu = runtime?.executionProvider?.toLowerCase() === "webgpu";
  const rawThreads = runtime?.numThreads ?? ort?.env?.wasm?.numThreads;
  const numThreads =
    typeof rawThreads === "number" && Number.isFinite(rawThreads) && rawThreads > 0 ? rawThreads : 1;

  if (isWebGpu || numThreads > 1) {
    return {
      maxBatchSize: BATCH_MAX_SIZE,
      maxWidthRatio: BATCH_MAX_WIDTH_RATIO,
      narrowMaxBatchSize: BATCH_MAX_SIZE,
      narrowMaxWidth: Infinity,
      narrowMaxWidthRatio: BATCH_MAX_WIDTH_RATIO,
    };
  }

  return {
    maxBatchSize: 1,
    maxWidthRatio: 1,
    narrowMaxBatchSize: BATCH_MAX_SIZE,
    narrowMaxWidth: SINGLE_THREAD_MAX_BATCH_WIDTH,
    narrowMaxWidthRatio: SINGLE_THREAD_MAX_WIDTH_RATIO,
  };
}

/** Groups crops into tight width buckets (each item within `maxWidthRatio` of bucket width)
 *  of up to `maxBatchSize` items. Wide outliers naturally form single-item (`batch=1`) buckets. */
export function groupWidthBuckets<T extends { outW: number }>(
  items: readonly T[],
  maxBatchSize = BATCH_MAX_SIZE,
  maxWidthRatio = BATCH_MAX_WIDTH_RATIO
): WidthBucket<T>[] {
  if (items.length === 0) return [];
  const limit = Math.max(1, maxBatchSize);
  const ratio = Math.max(1, maxWidthRatio);
  const sorted = [...items].sort((a, b) => a.outW - b.outW);
  const buckets: WidthBucket<T>[] = [];
  let cur: T[] = [sorted[0]];
  let minW = sorted[0].outW;

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i];
    if (cur.length < limit && item.outW <= minW * ratio) {
      cur.push(item);
    } else {
      buckets.push({ width: cur[cur.length - 1].outW, items: cur });
      cur = [item];
      minW = item.outW;
    }
  }
  buckets.push({ width: cur[cur.length - 1].outW, items: cur });
  return buckets;
}

/** Groups crops according to a runtime `BatchPolicy`, keeping wide crops at `batch=1` on single-threaded WASM. */
export function groupWidthBucketsWithPolicy<T extends { outW: number }>(
  items: readonly T[],
  policy: BatchPolicy
): WidthBucket<T>[] {
  if (items.length === 0) return [];
  if (policy.maxBatchSize > 1) {
    return groupWidthBuckets(items, policy.maxBatchSize, policy.maxWidthRatio);
  }
  if (policy.narrowMaxBatchSize > 1 && policy.narrowMaxWidth > 0) {
    const narrow: T[] = [];
    const wide: T[] = [];
    for (const item of items) {
      if (item.outW <= policy.narrowMaxWidth) narrow.push(item);
      else wide.push(item);
    }
    const narrowBuckets = groupWidthBuckets(narrow, policy.narrowMaxBatchSize, policy.narrowMaxWidthRatio);
    const wideBuckets: WidthBucket<T>[] = wide.map((item) => ({ width: item.outW, items: [item] }));
    return [...narrowBuckets, ...wideBuckets];
  }
  return items.map((item) => ({ width: item.outW, items: [item] }));
}

/** Computes the valid output timestep count for a crop of width `outW` inside a padded batch. */
export function validTimesteps(totalSteps: number, outW: number, strideW = MODEL_STRIDE_W): number {
  if (totalSteps <= 0) return 0;
  return Math.max(1, Math.min(totalSteps, Math.ceil(outW / strideW)));
}

/** Packs crops into a contiguous [B, 1, height, bucketW] Float32Array with right-padding. */
export function packBatchTensor(
  crops: readonly { data: Float32Array; outW: number }[],
  height: number,
  bucketW: number,
  padValue = PAD_PIXEL_VALUE
): Float32Array {
  const B = crops.length;
  if (B === 1 && crops[0].outW === bucketW) {
    return crops[0].data;
  }
  const planeSize = height * bucketW;
  const packed = new Float32Array(B * planeSize);
  packed.fill(padValue);
  for (let b = 0; b < B; b++) {
    const { data, outW } = crops[b];
    const batchOffset = b * planeSize;
    if (outW === bucketW) {
      packed.set(data, batchOffset);
    } else {
      for (let y = 0; y < height; y++) {
        const srcOff = y * outW;
        const dstOff = batchOffset + y * bucketW;
        packed.set(data.subarray(srcOff, srcOff + outW), dstOff);
      }
    }
  }
  return packed;
}

export type CropPadding = {
  /** Crop already includes full horizontal margin (e.g. 0.35*h on notebook rows or 0.45*inkH on table cells). */
  prePaddedX: boolean;
  /** Crop already includes full vertical margin (e.g. unclamped 0.22*inkH on table cells). */
  prePaddedY: boolean;
};

export const UNPADDED_CROP: CropPadding = {
  prePaddedX: false,
  prePaddedY: false,
};

export type RetryCropSpec = {
  bx: number;
  by: number;
  bw: number;
  bh: number;
  paddedBox: Box;
  clipBounds?: Box;
};

/** Returns whether a decoded line should run LM beam search.
 *  Runs only when greedy confidence falls below REVIEW_CONFIDENCE_THRESHOLD (0.85)
 *  or when explicitly enabled by the caller (`useLm: true`). */
export function shouldUseBeamSearch(conf: number, useLm?: boolean): boolean {
  if (useLm === false) return false;
  if (useLm === true) return true;
  return conf < REVIEW_CONFIDENCE_THRESHOLD;
}

/** Returns whether a crop should undergo a padded retry pass.
 *  Crops at or above REVIEW_CONFIDENCE_THRESHOLD never retry.
 *  Non-empty crops skip retry only when both horizontal and vertical padding are already full. */
export function shouldRetryPadded(
  text: string,
  conf: number,
  padding: CropPadding = UNPADDED_CROP
): boolean {
  if (conf >= REVIEW_CONFIDENCE_THRESHOLD) return false;
  if (padding.prePaddedX && padding.prePaddedY && text.trim().length > 0) return false;
  return true;
}

/** Computes per-axis retry crop geometry and clamped display/sampling bounds.
 *  Avoids double-padding horizontally when `prePaddedX` is already set,
 *  and clamps `paddedBox` (and optional sampling `clipBounds`) to valid image / cell bounds. */
export function computeRetryCrop(
  box: Box,
  W: number,
  H: number,
  padding: CropPadding = UNPADDED_CROP,
  bounds?: Box
): RetryCropSpec {
  const [x, y, w, h] = box;
  // When both axes are marked pre-padded (only reached for empty crops), expand both axes
  // so the retry evaluates a meaningfully wider context instead of repeating the identical crop.
  const expandBoth = padding.prePaddedX && padding.prePaddedY;
  const px = !padding.prePaddedX || expandBoth ? h * 0.5 : 0;
  const py = !padding.prePaddedY || expandBoth ? h * 0.25 : 0;
  const bx = x - px;
  const by = y - py;
  const bw = w + 2 * px;
  const bh = h + 2 * py;

  const boundX0 = bounds ? Math.max(0, bounds[0]) : 0;
  const boundY0 = bounds ? Math.max(0, bounds[1]) : 0;
  const boundX1 = bounds ? Math.min(W, bounds[0] + bounds[2]) : W;
  const boundY1 = bounds ? Math.min(H, bounds[1] + bounds[3]) : H;

  const px0 = Math.max(boundX0, Math.round(bx));
  const py0 = Math.max(boundY0, Math.round(by));
  const px1 = Math.min(boundX1, Math.round(bx + bw));
  const py1 = Math.min(boundY1, Math.round(by + bh));

  const clipBounds: Box | undefined = bounds
    ? [boundX0, boundY0, Math.max(0, boundX1 - boundX0), Math.max(0, boundY1 - boundY0)]
    : undefined;

  return {
    bx,
    by,
    bw,
    bh,
    paddedBox: [px0, py0, Math.max(0, px1 - px0), Math.max(0, py1 - py0)],
    clipBounds,
  };
}

/** Computes the median grayscale intensity along the four border edges of `box` directly from `src`
 *  without allocating a full-crop buffer. Falls back to `fallback` (250) on degenerate crops. */
export function borderMedianGrey(
  src: ArrayLike<number>,
  sw: number,
  sh: number,
  box: Box,
  fallback = DEFAULT_BORDER_FILL
): number {
  const [bx, by, bw, bh] = box;
  if (!(sw > 0 && sh > 0 && bw > 0 && bh > 0)) return fallback;
  const x0 = Math.max(0, Math.floor(bx));
  const y0 = Math.max(0, Math.floor(by));
  const x1 = Math.min(sw - 1, Math.ceil(bx + bw) - 1);
  const y1 = Math.min(sh - 1, Math.ceil(by + bh) - 1);
  if (x1 < x0 || y1 < y0) return fallback;

  const vals: number[] = [];
  const len = src.length;
  for (let x = x0; x <= x1; x++) {
    const topIdx = y0 * sw + x;
    if (topIdx < len) {
      const v = src[topIdx];
      if (Number.isFinite(v)) vals.push(v);
    }
    if (y1 > y0) {
      const botIdx = y1 * sw + x;
      if (botIdx < len) {
        const v = src[botIdx];
        if (Number.isFinite(v)) vals.push(v);
      }
    }
  }
  for (let y = y0 + 1; y < y1; y++) {
    const rowOff = y * sw;
    const leftIdx = rowOff + x0;
    if (leftIdx < len) {
      const v = src[leftIdx];
      if (Number.isFinite(v)) vals.push(v);
    }
    if (x1 > x0) {
      const rightIdx = rowOff + x1;
      if (rightIdx < len) {
        const v = src[rightIdx];
        if (Number.isFinite(v)) vals.push(v);
      }
    }
  }
  if (vals.length === 0) return fallback;
  vals.sort((a, b) => a - b);
  return Math.max(0, Math.min(255, Math.round(vals[vals.length >> 1])));
}

/** Computes horizontal overlap flags between consecutive wide-line segment boxes. */
export function computeSegmentOverlaps(boxes: readonly Box[]): boolean[] {
  return boxes.map((box, i) => i > 0 && box[0] < boxes[i - 1][0] + boxes[i - 1][2]);
}

export function makeGroups(chars: string): Groups {
  const vocabulary = Array.from(chars);
  const g: Groups = {
    lat: new Set(),
    adig: new Set(),
    ddig: new Set(),
    dev: new Set(),
    matra: new Set(),
    indep: new Set(),
    top: new Set(),
    halanta: vocabulary.indexOf("\u094d") + 1,
    space: vocabulary.indexOf(" ") + 1,
  };
  vocabulary.forEach((c, i) => {
    const o = c.codePointAt(0)!;
    if (o >= 48 && o <= 57) g.adig.add(i + 1);
    else if (o >= 0x966 && o <= 0x96f) g.ddig.add(i + 1);
    else if (o >= 0x900 && o <= 0x97f) {
      g.dev.add(i + 1);
      if (o >= 0x93e && o <= 0x94c) g.matra.add(i + 1);
      else if (o >= 0x904 && o <= 0x914) g.indep.add(i + 1);
      else if (o === 0x901 || o === 0x902 || o === 0x903) g.top.add(i + 1);
    } else if (/\p{L}/u.test(c) && o < 0x250) g.lat.add(i + 1);
  });
  return g;
}

export type SpanLock = {
  start: number;
  end: number;
  script: "lat" | "dev" | null;
  digits: "ascii" | "dev" | null;
};

function decodeWithProbs(
  d: Float32Array,
  T: number,
  K: number,
  g: Groups,
  relaxOrtho = false
): { ids: Int32Array; P: Float32Array; logNorm: Float64Array; spanLocks: SpanLock[] } {
  const P = new Float32Array(T * K);
  const ids = new Int32Array(T);
  const logNorm = new Float64Array(T);
  for (let t = 0; t < T; t++) {
    const base = t * K;
    let bv = -Infinity,
      b = 0;
    for (let k = 0; k < K; k++) {
      const v = d[base + k];
      if (v > bv) {
        bv = v;
        b = k;
      }
    }
    let z = 0;
    for (let k = 0; k < K; k++) {
      const e = Math.exp(d[base + k] - bv);
      P[base + k] = e;
      z += e;
    }
    const invZ = 1 / z;
    for (let k = 0; k < K; k++) P[base + k] *= invZ;
    logNorm[t] = bv + Math.log(z);
    ids[t] = b;
  }
  const mass = (a: number, b: number, set: Set<number>) => {
    let s = 0;
    for (let t = a; t < b; t++) if (ids[t] !== 0) set.forEach((k) => { s += P[t * K + k]; });
    return s;
  };
  const rearg = (a: number, b: number, banned: (k: number) => boolean) => {
    for (let t = a; t < b; t++) {
      let best = 0,
        bv = -1;
      for (let k = 0; k < K; k++) {
        if (!banned(k) && P[t * K + k] > bv) {
          bv = P[t * K + k];
          best = k;
        }
      }
      ids[t] = best;
    }
  };
  const segs: [number, number][] = [];
  let st = 0;
  for (let t = 0; t <= T; t++) {
    if (t === T || (g.space && ids[t] === g.space)) {
      if (t > st) segs.push([st, t]);
      st = t + 1;
    }
  }
  const spanLocks: SpanLock[] = [];
  for (const [a, b] of segs) {
    const em: number[] = [];
    for (let t = a; t < b; t++) if (ids[t] !== 0) em.push(ids[t]);
    if (!em.length) continue;
    const hasLat = em.some((k) => g.lat.has(k)),
      hasDev = em.some((k) => g.dev.has(k));
    const hasDd = em.some((k) => g.ddig.has(k)),
      hasAd = em.some((k) => g.adig.has(k));
    let script: "lat" | "dev" | null = null;
    if (hasLat && !hasDev) script = "lat";
    else if (hasLat && hasDev) script = mass(a, b, g.lat) > mass(a, b, g.dev) ? "lat" : "dev";
    else if (!hasDev && hasDd && !hasAd && em.length <= 2 && mass(a, b, g.lat) >= 0.3 * mass(a, b, g.ddig))
      script = "lat";
    else if (hasDev && !hasLat) script = "dev";
    if (script === "lat") rearg(a, b, (k) => g.dev.has(k) || g.ddig.has(k));
    else if (script === "dev" && hasLat) rearg(a, b, (k) => g.lat.has(k));
    let hasA = false,
      hasD = false;
    for (let t = a; t < b; t++) {
      if (g.adig.has(ids[t])) hasA = true;
      if (g.ddig.has(ids[t])) hasD = true;
    }
    let digits: "ascii" | "dev" | null = null;
    if (hasA && hasD) {
      const keepAscii = mass(a, b, g.adig) >= mass(a, b, g.ddig);
      rearg(a, b, (k) => (keepAscii ? g.ddig.has(k) : g.adig.has(k)));
      digits = keepAscii ? "ascii" : "dev";
    } else if (hasA) {
      digits = "ascii";
    } else if (hasD) {
      digits = "dev";
    }
    if (script !== null || digits !== null) {
      spanLocks.push({ start: a, end: b, script, digits });
    }
  }
  if (relaxOrtho) return { ids, P, logNorm, spanLocks };

  const illegal = (prev: number, cur: number) => {
    if (cur === 0) return false;
    if (prev === 0 || prev === g.space)
      return g.matra.has(cur) || (g.halanta > 0 && cur === g.halanta) || g.top.has(cur);
    if ((g.halanta > 0 && prev === g.halanta) || g.matra.has(prev) || g.indep.has(prev)) {
      return g.matra.has(cur) || (g.halanta > 0 && cur === g.halanta);
    }
    return false;
  };
  const sumLp = (a: number, b: number, tok: number) => {
    let sum = 0;
    for (let t = a; t < b; t++) sum += Math.log(Math.max(1e-12, P[t * K + tok]));
    return sum;
  };
  for (let pass = 0; pass < 4; pass++) {
    const runs: [number, number, number][] = [];
    for (let t = 0; t < T; ) {
      const c = ids[t],
        t0 = t;
      while (t < T && ids[t] === c) t++;
      if (c !== 0) runs.push([c, t0, t]);
    }
    let fixed = false;
    for (let ri = 0; ri < runs.length; ri++) {
      const [cur, a, b] = runs[ri];
      const prev = ri > 0 ? runs[ri - 1][0] : 0;
      if (!illegal(prev, cur)) continue;
      const origCur = sumLp(a, b, cur);
      let bestCurSc = -1e9,
        bestCur = 0;
      for (let tok = 0; tok < K; tok++) {
        if (!illegal(prev, tok)) {
          const sc = sumLp(a, b, tok);
          if (sc > bestCurSc) {
            bestCurSc = sc;
            bestCur = tok;
          }
        }
      }
      const deltaA = bestCurSc - origCur;
      let deltaB = -1e9,
        bestPrev = 0;
      if (ri > 0) {
        const [pt, pa, pb] = runs[ri - 1];
        const prev2 = ri > 1 ? runs[ri - 2][0] : 0;
        const origPrev = sumLp(pa, pb, pt);
        let bestPrevSc = -1e9;
        for (let tok = 0; tok < K; tok++) {
          if (!illegal(prev2, tok) && !illegal(tok, cur)) {
            const sc = sumLp(pa, pb, tok);
            if (sc > bestPrevSc) {
              bestPrevSc = sc;
              bestPrev = tok;
            }
          }
        }
        deltaB = bestPrevSc - origPrev;
      }
      if (deltaA >= deltaB) {
        for (let t = a; t < b; t++) ids[t] = bestCur;
      } else {
        const [, pa, pb] = runs[ri - 1];
        for (let t = pa; t < pb; t++) ids[t] = bestPrev;
      }
      fixed = true;
      break;
    }
    if (!fixed) break;
  }
  return { ids, P, logNorm, spanLocks };
}

export function scriptDecode(
  d: Float32Array,
  T: number,
  K: number,
  g: Groups,
  relaxOrtho = false
): Int32Array {
  return decodeWithProbs(d, T, K, g, relaxOrtho).ids;
}

export type DecodedSummary = {
  text: string;
  conf: number;
  score: number;
};

export type DecodedSummaryWithProbs = DecodedSummary & {
  ids: Int32Array;
  probs: Float32Array;
  logNorm: Float64Array;
  spanLocks: SpanLock[];
};

/** Builds per-frame log-softmax probabilities masked by `spanLocks` for `beamDecode`.
 *  - Locked Latin spans block Devanagari characters and Devanagari digits.
 *  - Locked ASCII-digit spans block Devanagari digits (and Devanagari characters unless the span is also Devanagari).
 *  - Locked Devanagari-digit spans block ASCII digits.
 *  - Locked Devanagari spans block Latin letters.
 *  Blank (0), space, and unmasked frames remain untouched so cross-word context and space recovery stay intact. */
export function buildMaskedLogProbs(
  logits: Float32Array,
  logNorm: Float64Array,
  T: number,
  K: number,
  g: Groups,
  spanLocks: readonly SpanLock[]
): Float32Array {
  const logProbs = new Float32Array(T * K);
  let si = 0;
  for (let t = 0; t < T; t++) {
    while (si < spanLocks.length && spanLocks[si].end <= t) si++;
    const lock = si < spanLocks.length && t >= spanLocks[si].start ? spanLocks[si] : null;
    const base = t * K;
    if (!lock) {
      const norm = logNorm[t];
      for (let k = 0; k < K; k++) {
        logProbs[base + k] = logits[base + k] - norm;
      }
      continue;
    }
    const banDev = lock.script === "lat" || (lock.digits === "ascii" && lock.script !== "dev");
    const banDdig = lock.script === "lat" || lock.digits === "ascii";
    const banAdig = lock.digits === "dev";
    const banLat = lock.script === "dev";
    let maxVal = -Infinity;
    for (let k = 0; k < K; k++) {
      const banned =
        (banDev && g.dev.has(k)) ||
        (banDdig && g.ddig.has(k)) ||
        (banAdig && g.adig.has(k)) ||
        (banLat && g.lat.has(k));
      if (!banned) {
        const v = logits[base + k];
        if (v > maxVal) maxVal = v;
      }
    }
    let sumExp = 0;
    for (let k = 0; k < K; k++) {
      const banned =
        (banDev && g.dev.has(k)) ||
        (banDdig && g.ddig.has(k)) ||
        (banAdig && g.adig.has(k)) ||
        (banLat && g.lat.has(k));
      if (!banned) {
        sumExp += Math.exp(logits[base + k] - maxVal);
      }
    }
    const maskedNorm = maxVal + Math.log(sumExp);
    for (let k = 0; k < K; k++) {
      const banned =
        (banDev && g.dev.has(k)) ||
        (banDdig && g.ddig.has(k)) ||
        (banAdig && g.adig.has(k)) ||
        (banLat && g.lat.has(k));
      logProbs[base + k] = banned ? -Infinity : logits[base + k] - maskedNorm;
    }
  }
  return logProbs;
}

export type DevanagariScriptGateResult = {
  allowLm: boolean;
  devanagariMass: number;
  script: "dev" | "lat" | "num" | "other";
};

/** Evaluates whether a decoded line should be routed to the Nepali Devanagari CharLM.
 *  Reuses softmax probabilities and `scriptDecode` token IDs to avoid extra allocations.
 *  Skips CharLM when `scriptDecode` marks the line as Latin or numeric, or when the
 *  Devanagari probability mass ratio across active frames falls below `threshold`. */
export function evaluateDevanagariScriptGate(
  probs: Float32Array,
  ids: Int32Array,
  T: number,
  K: number,
  g: Groups,
  threshold = DEFAULT_LM_DEVANAGARI_THRESHOLD
): DevanagariScriptGateResult {
  if (T <= 0 || K <= 1 || g.dev.size === 0) {
    return { allowLm: false, devanagariMass: 0, script: "other" };
  }

  let prev = 0;
  let devChars = 0;
  let latChars = 0;
  let numChars = 0;
  for (let t = 0; t < T; t++) {
    const id = ids[t];
    if (id !== 0 && id !== prev && id !== g.space) {
      if (g.dev.has(id)) devChars++;
      else if (g.lat.has(id)) latChars++;
      else if (g.adig.has(id) || g.ddig.has(id)) numChars++;
    }
    prev = id;
  }

  let script: "dev" | "lat" | "num" | "other";
  if (devChars === 0) {
    if (latChars > 0 && latChars >= numChars) script = "lat";
    else if (numChars > 0) script = "num";
    else script = "other";
  } else if (latChars > devChars || latChars + numChars > devChars) {
    script = latChars >= numChars ? "lat" : "num";
  } else {
    script = "dev";
  }

  let devMassSum = 0;
  let totalMassSum = 0;
  let activeFrames = 0;
  for (let t = 0; t < T; t++) {
    const id = ids[t];
    if (id === 0 || id === g.space) continue;
    activeFrames++;
    const base = t * K;
    let frameDev = 0;
    for (const k of g.dev) {
      if (k < K) frameDev += probs[base + k];
    }
    const blankAndSpace = probs[base] + (g.space > 0 && g.space < K ? probs[base + g.space] : 0);
    const frameNonBlank = Math.max(0, 1 - blankAndSpace);
    devMassSum += frameDev;
    totalMassSum += frameNonBlank;
  }

  if (activeFrames === 0) {
    for (let t = 0; t < T; t++) {
      const base = t * K;
      let frameDev = 0;
      for (const k of g.dev) {
        if (k < K) frameDev += probs[base + k];
      }
      const blankAndSpace = probs[base] + (g.space > 0 && g.space < K ? probs[base + g.space] : 0);
      const frameNonBlank = Math.max(0, 1 - blankAndSpace);
      devMassSum += frameDev;
      totalMassSum += frameNonBlank;
    }
  }

  const devanagariMass = totalMassSum > 0 ? Math.min(1, devMassSum / totalMassSum) : 0;
  const allowLm =
    (script === "dev" || (script === "other" && activeFrames === 0)) && devanagariMass >= threshold;
  return { allowLm, devanagariMass, script };
}

/** Single-pass CTC decode and path scoring returning the reusable softmax probabilities,
 *  log-normalization constants, and script-decoded token IDs from `decodeWithProbs`. */
export function decodeAndSummarizeWithProbs(
  d: Float32Array,
  T: number,
  K: number,
  g: Groups,
  chars: string,
  relaxOrtho = false
): DecodedSummaryWithProbs {
  const { ids, P, logNorm, spanLocks } = decodeWithProbs(d, T, K, g, relaxOrtho);
  const vocabulary = Array.from(chars);
  let prev = 0,
    text = "",
    conf = 0,
    n = 0,
    nonBlank = 0,
    nonBlankLogp = 0,
    blank = 0,
    blankLogp = 0;
  for (let t = 0; t < T; t++) {
    const best = ids[t];
    const base = t * K;
    const lp = d[base + best] - logNorm[t];
    if (best !== 0) {
      nonBlank++;
      nonBlankLogp += lp;
      if (best !== prev) {
        text += vocabulary[best - 1] ?? "";
        conf += P[base + best];
        n++;
      }
    } else {
      blank++;
      blankLogp += lp;
    }
    prev = best;
  }
  const score = nonBlank
    ? nonBlankLogp / nonBlank + (blank ? blankLogp / blank : 0)
    : -Infinity;
  return { text: text.normalize("NFC"), conf: n ? conf / n : 0, score, ids, probs: P, logNorm, spanLocks };
}

/** Single-pass CTC decode and path scoring reusing softmax probabilities from `scriptDecode`.
 *  Separates non-blank and blank mean log-probabilities so extra blank padding frames do not
 *  penalize short tokens during pad-TTA retry selection. */
export function decodeAndSummarize(
  d: Float32Array,
  T: number,
  K: number,
  g: Groups,
  chars: string,
  relaxOrtho = false
): DecodedSummary {
  const { text, conf, score } = decodeAndSummarizeWithProbs(d, T, K, g, chars, relaxOrtho);
  return { text, conf, score };
}

/** Score the selected CTC path using separate mean log-probabilities for non-blank and blank
 *  frames so extra blank padding frames neither inflate nor penalize short tokens on retry. */
export function summarizePath(
  data: Float32Array,
  steps: number,
  classes: number,
  ids: Int32Array,
  chars: string
): { text: string; conf: number; score: number } {
  const vocabulary = Array.from(chars);
  let prev = 0,
    text = "",
    conf = 0,
    n = 0,
    nonBlank = 0,
    nonBlankLogp = 0,
    blank = 0,
    blankLogp = 0;
  for (let t = 0; t < steps; t++) {
    let bv = -Infinity,
      z = 0;
    for (let k = 0; k < classes; k++) {
      const v = data[t * classes + k];
      if (v > bv) bv = v;
    }
    for (let k = 0; k < classes; k++) z += Math.exp(data[t * classes + k] - bv);
    const best = ids[t];
    const lp = data[t * classes + best] - bv - Math.log(z);
    if (best !== 0) {
      nonBlank++;
      nonBlankLogp += lp;
      if (best !== prev) {
        text += vocabulary[best - 1] ?? "";
        conf += Math.exp(lp);
        n++;
      }
    } else {
      blank++;
      blankLogp += lp;
    }
    prev = best;
  }
  const score = nonBlank
    ? nonBlankLogp / nonBlank + (blank ? blankLogp / blank : 0)
    : -Infinity;
  return { text: text.normalize("NFC"), conf: n ? conf / n : 0, score };
}

/** Choose between the initial crop result and a padded TTA retry result.
 *  Always keeps the original result when the retry text is empty, and accepts the retry
 *  when it is non-empty and either the original text is empty or the retry score is higher. */
export function selectRetryResult<T extends { text: string; score: number; ms: number }>(
  primary: T,
  retry: T
): T {
  const totalMs = primary.ms + retry.ms;
  if (retry.text.trim() && (!primary.text.trim() || retry.score > primary.score)) {
    return { ...retry, ms: totalMs };
  }
  return { ...primary, ms: totalMs };
}

/** Keep all valid non-empty detected lines (preserving short ward numbers, sex codes, and handwritten names).
 *  Low-confidence lines are flagged with `review: true` instead of being silently discarded. */
export function keepLine(l: LineResult): boolean {
  return Boolean(l.text.trim()) && l.box[3] >= 6;
}

/** Stitch recognized segments from `splitWideBox` back into a single line string,
 *  deduplicating boundary overlap when segments physically overlap. */
export function stitchWideSegments(parts: string[], overlaps?: boolean[]): string {
  let acc = "";
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i].trim();
    if (!seg) continue;
    if (!acc) {
      acc = seg;
      continue;
    }
    const hasOverlap = overlaps ? Boolean(overlaps[i]) : false;
    if (hasOverlap) {
      const aChars = Array.from(acc);
      const bChars = Array.from(seg);
      const maxOverlap = Math.min(6, aChars.length, bChars.length);
      let matched = 0;
      for (let len = maxOverlap; len >= 1; len--) {
        let same = true;
        for (let k = 0; k < len; k++) {
          if (aChars[aChars.length - len + k] !== bChars[k]) {
            same = false;
            break;
          }
        }
        if (same) {
          matched = len;
          break;
        }
      }
      if (matched > 0) {
        acc += bChars.slice(matched).join("");
        continue;
      }
    }
    acc += ` ${seg}`;
  }
  return acc.replace(/\s+/g, " ").trim();
}
