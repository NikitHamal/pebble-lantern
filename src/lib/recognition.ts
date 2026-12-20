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
export const PAD_PIXEL_VALUE = 250 / 255;
export const BATCH_MAX_SIZE = 8;
export const BATCH_MAX_WIDTH_RATIO = 1.25;
export const MODEL_STRIDE_W = 4;

export type WidthBucket<T extends { outW: number }> = {
  width: number;
  items: T[];
};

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

/** Returns whether a crop should undergo a padded retry pass.
 *  Pre-padded crops (notebook rows and table cells) skip redundant re-padding when non-empty. */
export function shouldRetryPadded(text: string, conf: number, prePadded: boolean): boolean {
  if (conf >= REVIEW_CONFIDENCE_THRESHOLD) return false;
  if (prePadded && text.trim().length > 0) return false;
  return true;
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

function decodeWithProbs(
  d: Float32Array,
  T: number,
  K: number,
  g: Groups,
  relaxOrtho = false
): { ids: Int32Array; P: Float32Array; logNorm: Float64Array } {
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
    if (script === "lat") rearg(a, b, (k) => g.dev.has(k) || g.ddig.has(k));
    else if (script === "dev") rearg(a, b, (k) => g.lat.has(k));
    let hasA = false,
      hasD = false;
    for (let t = a; t < b; t++) {
      if (g.adig.has(ids[t])) hasA = true;
      if (g.ddig.has(ids[t])) hasD = true;
    }
    if (hasA && hasD) {
      const keepAscii = mass(a, b, g.adig) >= mass(a, b, g.ddig);
      rearg(a, b, (k) => (keepAscii ? g.ddig.has(k) : g.adig.has(k)));
    }
  }
  if (relaxOrtho) return { ids, P, logNorm };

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
  return { ids, P, logNorm };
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

/** Single-pass CTC decode and path scoring reusing softmax probabilities from `scriptDecode`. */
export function decodeAndSummarize(
  d: Float32Array,
  T: number,
  K: number,
  g: Groups,
  chars: string,
  relaxOrtho = false
): { text: string; conf: number; score: number } {
  const { ids, P, logNorm } = decodeWithProbs(d, T, K, g, relaxOrtho);
  const vocabulary = Array.from(chars);
  let prev = 0,
    text = "",
    conf = 0,
    n = 0,
    nonBlank = 0,
    logp = 0;
  for (let t = 0; t < T; t++) {
    const best = ids[t];
    const base = t * K;
    logp += d[base + best] - logNorm[t];
    if (best !== 0) {
      nonBlank++;
      if (best !== prev) {
        text += vocabulary[best - 1] ?? "";
        conf += P[base + best];
        n++;
      }
    }
    prev = best;
  }
  return { text, conf: n ? conf / n : 0, score: nonBlank ? logp / nonBlank : -Infinity };
}

/** Score the selected CTC path using true selected-token log-probability normalized by
 *  non-blank emission steps so blank-heavy padded crops do not win retry comparisons unfairly. */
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
    logp = 0;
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
    logp += lp;
    if (best !== 0) {
      nonBlank++;
      if (best !== prev) {
        text += vocabulary[best - 1] ?? "";
        conf += Math.exp(lp);
        n++;
      }
    }
    prev = best;
  }
  return { text, conf: n ? conf / n : 0, score: nonBlank ? logp / nonBlank : -Infinity };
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
