/* Pure typed-array page analysis for on-device OCR: shadow flattening, red-margin suppression,
   tall-box splitting, notebook row merging, DB-detector post-processing, and crop resampling. */

import { orderRegions } from "./layout";
import { boundedSize } from "./limits";
import type { PageRotation } from "./pageRotation";
import { splitBoxBySoftValley, type SoftValleySplitOptions } from "./softValley";

export { splitBoxBySoftValley, type SoftValleySplitOptions };
export type Box = [number, number, number, number]; // x, y, w, h

function boxMean(
  a: ArrayLike<number>,
  w: number,
  h: number,
  r: number,
  I?: Float64Array,
  out?: Float32Array
): Float32Array {
  const W = w + 1;
  const integral = I ?? new Float64Array(W * (h + 1));
  integral.fill(0, 0, W);
  for (let y = 0; y < h; y++) {
    let row = 0;
    const srcOff = y * w;
    const prevOff = y * W;
    const curOff = prevOff + W;
    integral[curOff] = 0;
    for (let x = 0; x < w; x++) {
      row += a[srcOff + x];
      integral[curOff + x + 1] = integral[prevOff + x + 1] + row;
    }
  }
  const dst = out ?? new Float32Array(w * h);
  const r1 = r + 1;
  const xLeftEnd = r < w ? r : w;
  const xMidEnd = w - r;
  const xRightStart = xMidEnd > xLeftEnd ? xMidEnd : xLeftEnd;
  const midWidth = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const y0 = y > r ? y - r : 0;
    const y1 = y + r1 < h ? y + r1 : h;
    const i0 = y0 * W;
    const i1 = y1 * W;
    const dy = y1 - y0;
    const dstOff = y * w;
    for (let x = 0; x < xLeftEnd; x++) {
      const x1 = x + r1 < w ? x + r1 : w;
      dst[dstOff + x] = (integral[i1 + x1] - integral[i0 + x1] - integral[i1] + integral[i0]) / (x1 * dy);
    }
    if (xMidEnd > xLeftEnd) {
      const invArea = 1 / (midWidth * dy);
      for (let x = xLeftEnd; x < xMidEnd; x++) {
        const x0 = x - r;
        const x1 = x + r1;
        dst[dstOff + x] = (integral[i1 + x1] - integral[i0 + x1] - integral[i1 + x0] + integral[i0 + x0]) * invArea;
      }
    }
    for (let x = xRightStart; x < w; x++) {
      const x0 = x > r ? x - r : 0;
      dst[dstOff + x] = (integral[i1 + w] - integral[i0 + w] - integral[i1 + x0] + integral[i0 + x0]) / ((w - x0) * dy);
    }
  }
  return dst;
}

/** Applies the RGB contrast boost `(v - 128) * 1.32 + 132` clamped to `[0, 255]`
 *  in-place on an RGBA buffer while leaving the alpha channel untouched. */
export function applyContrastBoost(rgba: Uint8ClampedArray): Uint8ClampedArray {
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = (rgba[i + c] - 128) * 1.32 + 132;
      rgba[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return rgba;
}

/** Determines whether red-margin suppression should run for a given layout mode.
 *  Never activates on "auto" mode; requires explicit "notebook" mode (and not explicitly disabled). */
export function shouldSuppressRed(
  mode: "auto" | "notebook" | "line" | "scene",
  suppressRed?: boolean
): boolean {
  return mode === "notebook" && (suppressRed ?? true);
}

/** Determines whether chromatic stamp suppression should run for a given layout mode.
 *  Enabled by default in "auto" and "notebook" modes unless explicitly disabled via false;
 *  disabled in "line" and "scene" modes. */
export function shouldSuppressStamps(
  mode: "auto" | "notebook" | "line" | "scene",
  suppressStamps?: boolean
): boolean {
  if (mode !== "auto" && mode !== "notebook") return false;
  return suppressStamps ?? true;
}

export interface SuppressChromaticStampsOptions {
  /** Whether to run chromatic stamp suppression (defaults to true). */
  suppress?: boolean;
  /** Minimum RGB chroma (`max(r,g,b) - min(r,g,b)`) to classify as a chromatic stamp pixel (default 28). */
  chromaThresh?: number;
  /** Minimum dominant channel intensity so dark ink under a stamp stays dark (default 75). */
  minVal?: number;
  /** Maximum fraction of chromatic pixels allowed before falling back to standard luminance (default 0.12). */
  maxFrac?: number;
}

/** Converts RGBA to grayscale while softly lifting red, pink, blue, and violet rubber stamp ink
 *  toward estimated paper white (90th percentile of non-stamp luminance via a 256-bin histogram).
 *  Preserves black ink under stamps, pure grayscale inputs, and pages whose chromatic coverage
 *  exceeds `maxFrac` (such as all-blue handwritten pages or dense pink security backgrounds). */
export function suppressChromaticStamps(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  options: boolean | SuppressChromaticStampsOptions = true
): Uint8Array {
  const n = w * h;
  const gray = new Uint8Array(n);
  if (n === 0) return gray;

  const opts: SuppressChromaticStampsOptions =
    typeof options === "boolean" ? { suppress: options } : options;
  const suppress = opts.suppress ?? true;
  if (!suppress) {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      gray[i] = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2] + 0.5) | 0;
    }
    return gray;
  }

  const chromaThresh = opts.chromaThresh ?? 28;
  const minVal = opts.minVal ?? 75;
  const maxFrac = opts.maxFrac ?? 0.12;
  const domThresh = 0.6 * chromaThresh;

  const hist = new Uint32Array(256);
  let stampCount = 0;
  let nonStampCount = 0;

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b + 0.5) | 0;
    gray[i] = lum;

    const mx = r >= g ? (r >= b ? r : b) : g >= b ? g : b;
    const mn = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
    const chroma = mx - mn;

    if (
      chroma > chromaThresh &&
      mx > minVal &&
      (r - (g >= b ? g : b) > domThresh || b - g > domThresh)
    ) {
      stampCount++;
    } else {
      hist[lum]++;
      nonStampCount++;
    }
  }

  if (stampCount === 0 || stampCount / n > maxFrac) {
    return gray;
  }

  // Estimate paper white from the 90th percentile of non-stamp grayscale pixels (min 180, fallback 245)
  let paper = 245;
  if (nonStampCount > 0) {
    const target = Math.ceil(0.9 * nonStampCount);
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) {
        paper = v;
        break;
      }
    }
  }
  if (paper < 180) paper = 180;

  // Softly blend chromatic stamp pixels toward paper white using a linear chroma ramp
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];

    const mx = r >= g ? (r >= b ? r : b) : g >= b ? g : b;
    const mn = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
    const chroma = mx - mn;

    if (
      chroma > chromaThresh &&
      mx > minVal &&
      (r - (g >= b ? g : b) > domThresh || b - g > domThresh)
    ) {
      const lum = gray[i];
      const rawW = (chroma - chromaThresh) / 40;
      const weight = rawW < 0 ? 0 : rawW > 1 ? 1 : rawW;
      const base = mx > lum ? mx : lum;
      const liftDiff = paper > base ? paper - base : 0;
      const lifted = base + 0.5 * liftDiff * weight;
      const out = lum * (1 - weight) + lifted * weight;
      gray[i] = out >= 255 ? 255 : out <= 0 ? 0 : (out + 0.5) | 0;
    }
  }

  return gray;
}

/** Whitens the yellow security print behind the text of citizenship cards, in place on `gray`.
 *  Yellow ink only absorbs blue, so the brighter of red and green sees plain paper there while black
 *  strokes stay dark, even thin or washed-out ones. Runs only when the page also shows neutral white
 *  between the print, so cream paper and photos taken in warm light keep their shading. */
export function whitenYellowPrint(rgba: Uint8ClampedArray, gray: Uint8Array): Uint8Array {
  const n = gray.length;
  let neutral = 0;
  let yellow = 0;
  for (let p = 0; p < n * 4; p += 4) {
    const lo = Math.min(rgba[p], rgba[p + 1]);
    const hi = Math.max(rgba[p], rgba[p + 1]);
    const b = rgba[p + 2];
    if (hi - b > 28 && lo - b > 0.5 * (hi - b) && lo > 130) yellow++;
    else if (Math.min(lo, b) > 200) neutral++;
  }
  if (yellow < 0.05 * n || neutral < 0.15 * n) return gray;

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    if (Math.min(r, g) <= b) continue;
    const hi = Math.max(r, g);
    // Strong yellow is print and nothing else. Paler yellow may be a faint stroke with the print's
    // colour bled into it, so it keeps its own brightness.
    gray[i] = hi > 205 && hi - b > 130 ? 255 : Math.max(gray[i], hi);
  }
  return gray;
}

/** Precomputed smooth, strictly monotonic S-curve LUT (k=0.36, max midtone gain 1.18x,
 *  endpoint slope 0.64) for opt-in low-contrast blurry scans without clipping faint strokes. */
const SOFT_BOOST_LUT = (() => {
  const lut = new Uint8Array(256);
  const k = 0.36;
  for (let v = 0; v < 256; v++) {
    const t = v / 255;
    const s = t + k * (t * (1 - t) * (2 * t - 1));
    lut[v] = Math.max(0, Math.min(255, Math.round(s * 255)));
  }
  return lut;
})();

/** Opt-in soft tone-curve contrast enhancement for genuinely low-contrast blurry scans.
 *  Applies a bounded-gain S-curve to RGB channels while preserving alpha and avoiding hard clipping. */
export function applySoftBlurBoost(rgba: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = SOFT_BOOST_LUT[rgba[i]];
    out[i + 1] = SOFT_BOOST_LUT[rgba[i + 1]];
    out[i + 2] = SOFT_BOOST_LUT[rgba[i + 2]];
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

/** Converts RGBA to luminance. Red/pink margin suppression is opt-in (off by default) so
 *  Nepali citizenship crimson headers, emblems, stamps, and security patterns are preserved. */
export function suppressRedMarks(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  suppress = false
): Uint8Array {
  const n = w * h;
  const gray = new Uint8Array(n);
  let redCount = 0;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    gray[i] = (0.299 * r + 0.587 * g + 0.114 * b + 0.5) | 0;
    if (suppress && r > 80 && r - Math.max(g, b) > 22) redCount++;
  }
  if (suppress && redCount > 0 && redCount / Math.max(1, n) < 0.18) {
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      if (r > 80 && r - Math.max(g, b) > 22) gray[i] = r;
    }
  }
  return gray;
}

const MAX_FLATTEN_BG_SIDE = 384;

// Precomputed soft-shoulder background lift LUT: suppresses faint watermarks/dotted lines (218..248)
// toward paper (250) while keeping faint blue/black ballpoint handwriting (<= 218) completely intact.
const SOFT_SHOULDER_LUT = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let v = i;
  if (v > 218 && v < 250) {
    const t = (v - 218) / 32;
    v = Math.round(218 + 32 * (t + 0.45 * t * (1 - t)));
  }
  SOFT_SHOULDER_LUT[i] = v;
}

/** 2x2-sampled downscaling of a grayscale image to sw x sh for fast smooth illumination estimation. */
function downsampleGray(gray: ArrayLike<number>, w: number, h: number, sw: number, sh: number): Float32Array {
  const small = new Float32Array(sw * sh);
  const sx0 = new Int32Array(sw);
  const sx1 = new Int32Array(sw);
  for (let sx = 0; sx < sw; sx++) {
    sx0[sx] = Math.floor(((sx + 0.25) * w) / sw);
    sx1[sx] = Math.min(w - 1, Math.floor(((sx + 0.75) * w) / sw));
  }
  for (let sy = 0; sy < sh; sy++) {
    const r0 = Math.floor(((sy + 0.25) * h) / sh) * w;
    const r1 = Math.min(h - 1, Math.floor(((sy + 0.75) * h) / sh)) * w;
    const dst = sy * sw;
    for (let sx = 0; sx < sw; sx++) {
      const a = sx0[sx];
      const b = sx1[sx];
      small[dst + sx] = (gray[r0 + a] + gray[r0 + b] + gray[r1 + a] + gray[r1 + b]) * 0.25;
    }
  }
  return small;
}

function normalizeRowEnhanced(
  gray: ArrayLike<number>,
  fl: Uint8Array,
  dstOff: number,
  w: number,
  sw: number,
  maxSx: number,
  scaleX: number,
  rowInv: Float32Array,
  xStartSpan: Int32Array,
  xEndSpan: Int32Array,
  xFracSpan: Float32Array,
  curDark: Int32Array
): number {
  let curDarkLen = 0;
  // Left boundary span (sx = 0)
  {
    const xb = xEndSpan[0];
    const b0 = rowInv[0];
    const diff = (sw > 1 ? rowInv[1] : b0) - b0;
    for (let x = 0; x < xb; x++) {
      const fx = (x + 0.5) * scaleX - 0.5;
      const invFP = (fx <= 0 ? b0 : b0 + fx * diff) | 0;
      const p = dstOff + x;
      const iv = (gray[p] * invFP + 8192) >> 14;
      const val = iv >= 255 ? 255 : iv <= 0 ? 0 : SOFT_SHOULDER_LUT[iv];
      fl[p] = val;
      if (val < 210 && x > 0) curDark[curDarkLen++] = p;
    }
  }
  // Interior spans with Q14 fixed-point linear interpolation (max inv = 250/20 = 12.5 => 12.5*16384*255 < 2^31)
  for (let sx = 1; sx < maxSx; sx++) {
    const xa = xStartSpan[sx];
    const xb = xEndSpan[sx];
    const b0 = rowInv[sx];
    const diff = rowInv[sx + 1] - b0;
    const dInvFP = (diff * scaleX) | 0;
    let invFP = (b0 + xFracSpan[sx] * diff) | 0;
    for (let p = dstOff + xa, end = dstOff + xb; p < end; p++) {
      const iv = (gray[p] * invFP + 8192) >> 14;
      const val = iv >= 255 ? 255 : iv <= 0 ? 0 : SOFT_SHOULDER_LUT[iv];
      fl[p] = val;
      if (val < 210) curDark[curDarkLen++] = p;
      invFP += dInvFP;
    }
  }
  // Right boundary span (sx = maxSx)
  if (maxSx > 0) {
    const xa = xStartSpan[maxSx];
    const invFP = rowInv[maxSx] | 0;
    const pLim = dstOff + w - 1;
    for (let p = dstOff + xa, end = dstOff + w; p < end; p++) {
      const iv = (gray[p] * invFP + 8192) >> 14;
      const val = iv >= 255 ? 255 : iv <= 0 ? 0 : SOFT_SHOULDER_LUT[iv];
      fl[p] = val;
      if (val < 210 && p < pLim) curDark[curDarkLen++] = p;
    }
  }
  return curDarkLen;
}

function normalizeRowPlain(
  gray: ArrayLike<number>,
  fl: Uint8Array,
  dstOff: number,
  w: number,
  sw: number,
  maxSx: number,
  scaleX: number,
  rowInv: Float32Array,
  xStartSpan: Int32Array,
  xEndSpan: Int32Array,
  xFracSpan: Float32Array
): void {
  {
    const xb = xEndSpan[0];
    const b0 = rowInv[0];
    const diff = (sw > 1 ? rowInv[1] : b0) - b0;
    for (let x = 0; x < xb; x++) {
      const fx = (x + 0.5) * scaleX - 0.5;
      const invFP = (fx <= 0 ? b0 : b0 + fx * diff) | 0;
      const p = dstOff + x;
      const iv = (gray[p] * invFP + 8192) >> 14;
      fl[p] = iv >= 255 ? 255 : iv <= 0 ? 0 : iv;
    }
  }
  for (let sx = 1; sx < maxSx; sx++) {
    const xa = xStartSpan[sx];
    const xb = xEndSpan[sx];
    const b0 = rowInv[sx];
    const diff = rowInv[sx + 1] - b0;
    const dInvFP = (diff * scaleX) | 0;
    let invFP = (b0 + xFracSpan[sx] * diff) | 0;
    for (let p = dstOff + xa, end = dstOff + xb; p < end; p++) {
      const iv = (gray[p] * invFP + 8192) >> 14;
      fl[p] = iv >= 255 ? 255 : iv <= 0 ? 0 : iv;
      invFP += dInvFP;
    }
  }
  if (maxSx > 0) {
    const xa = xStartSpan[maxSx];
    const invFP = rowInv[maxSx] | 0;
    for (let p = dstOff + xa, end = dstOff + w; p < end; p++) {
      const iv = (gray[p] * invFP + 8192) >> 14;
      fl[p] = iv >= 255 ? 255 : iv <= 0 ? 0 : iv;
    }
  }
}

/** Multi-scale document background normalization & denoising:
 *  - Coarse upper-envelope removes uneven lighting, camera vignettes, and shadows.
 *  - Fine upper-envelope (when `enhanced=true`) removes guilloche security watermarks,
 *    colored tints, and faint dotted form lines while preserving faint blue/black ballpoint ink.
 *  - Isolated-speckle suppression cleans scanner dust without blurring thin Devanagari matras. */
export function flatten(
  gray: ArrayLike<number>,
  w: number,
  h: number,
  enhanced = true
): { fl: Uint8Array } {
  const n = w * h;
  if (n === 0) return { fl: new Uint8Array(0) };

  const maxDim = Math.max(w, h);
  const scale = maxDim > MAX_FLATTEN_BG_SIDE ? MAX_FLATTEN_BG_SIDE / maxDim : 1;
  const sw = scale < 1 ? Math.max(1, Math.round(w * scale)) : w;
  const sh = scale < 1 ? Math.max(1, Math.round(h * scale)) : h;
  const sn = sw * sh;
  const small: ArrayLike<number> = scale < 1 ? downsampleGray(gray, w, h, sw, sh) : gray;

  const integral = new Float64Array((sw + 1) * (sh + 1));
  const scratch = new Float32Array(sn);
  const estBgGrid = new Float32Array(sn);

  const rCoarseFull = Math.max(12, Math.round(maxDim / 40));
  const rCoarse = scale < 1 ? Math.max(3, Math.round(rCoarseFull * scale)) : rCoarseFull;
  boxMean(small, sw, sh, rCoarse, integral, scratch);
  for (let i = 0; i < sn; i++) {
    const g = small[i];
    if (g > scratch[i]) scratch[i] = g;
  }
  boxMean(scratch, sw, sh, rCoarse, integral, estBgGrid);

  if (enhanced) {
    // Fine-scale local background tracks guilloche patterns, tinted boxes, and dotted form lines
    const rFineFull = Math.max(6, Math.min(rCoarseFull, Math.round(maxDim / 140)));
    const rFine = scale < 1 ? Math.max(2, Math.min(rCoarse, Math.round(rFineFull * scale))) : rFineFull;
    boxMean(small, sw, sh, rFine, integral, scratch);
    for (let i = 0; i < sn; i++) {
      const g = small[i];
      if (g > scratch[i]) scratch[i] = g;
    }
    const bgFine = new Float32Array(sn);
    boxMean(scratch, sw, sh, rFine, integral, bgFine);
    for (let i = 0; i < sn; i++) {
      // Use the tighter local background when it is below coarse (suppresses tinted security regions),
      // blended smoothly so dense dark ink blocks never pull the background down excessively.
      const c = estBgGrid[i];
      const f = bgFine[i];
      const est = 0.55 * c + 0.45 * (f < c ? f : c);
      estBgGrid[i] = 250 / (est > 20 ? est : 20);
    }
  } else {
    for (let i = 0; i < sn; i++) {
      const est = estBgGrid[i];
      estBgGrid[i] = 250 / (est > 20 ? est : 20);
    }
  }

  const fl = new Uint8Array(n);
  if (sw === w && sh === h) {
    if (enhanced) {
      for (let i = 0; i < n; i++) {
        const iv = (gray[i] * estBgGrid[i] + 0.5) | 0;
        fl[i] = iv >= 255 ? 255 : iv <= 0 ? 0 : SOFT_SHOULDER_LUT[iv];
      }
      if (w >= 3 && h >= 3) {
        for (let y = 1; y < h - 1; y++) {
          const off = y * w;
          for (let x = 1; x < w - 1; x++) {
            const idx = off + x;
            const c = fl[idx];
            if (c >= 210) continue;
            const l = fl[idx - 1]; if (l <= 225) continue;
            const r = fl[idx + 1]; if (r <= 225) continue;
            const u = fl[idx - w]; if (u <= 225) continue;
            const d = fl[idx + w]; if (d <= 225) continue;
            const n4 = (l + r + u + d + 2) >> 2;
            if (n4 - c > 45) fl[idx] = n4;
          }
        }
      }
    } else {
      for (let i = 0; i < n; i++) {
        const iv = (gray[i] * estBgGrid[i] + 0.5) | 0;
        fl[i] = iv >= 255 ? 255 : iv <= 0 ? 0 : iv;
      }
    }
    return { fl };
  }

  // Pre-scale inverse illumination grid to Q14 fixed-point once on the small grid
  for (let i = 0; i < sn; i++) estBgGrid[i] *= 16384;

  // Bilinearly upsample smooth inverse-illumination field while normalizing pixels in place
  const rowInv = new Float32Array(sw);
  const maxSx = sw - 1;
  const maxSy = sh - 1;
  const scaleX = sw / w;
  const scaleY = sh / h;
  const xStartSpan = new Int32Array(sw);
  const xEndSpan = new Int32Array(sw);
  const xFracSpan = new Float32Array(sw);
  for (let sx = 0; sx < sw; sx++) {
    const a = Math.max(0, Math.min(w, sx === 0 ? 0 : Math.ceil((sx + 0.5) / scaleX - 0.5)));
    const b = Math.max(0, Math.min(w, sx === maxSx ? w : Math.ceil((sx + 1.5) / scaleX - 0.5)));
    xStartSpan[sx] = a;
    xEndSpan[sx] = b;
    xFracSpan[sx] = (a + 0.5) * scaleX - 0.5 - sx;
  }

  if (enhanced) {
    const doSpeckle = w >= 3 && h >= 3;
    let prevDark = new Int32Array(w);
    let curDark = new Int32Array(w);
    let prevDarkLen = 0;

    for (let y = 0; y < h; y++) {
      let fy = (y + 0.5) * scaleY - 0.5;
      if (fy < 0) fy = 0;
      else if (fy > maxSy) fy = maxSy;
      const y0 = fy | 0;
      const y1 = y0 < maxSy ? y0 + 1 : maxSy;
      const wy = fy - y0;
      const wy1 = 1 - wy;
      const r0 = y0 * sw;
      const r1 = y1 * sw;
      for (let sx = 0; sx < sw; sx++) {
        rowInv[sx] = estBgGrid[r0 + sx] * wy1 + estBgGrid[r1 + sx] * wy;
      }
      const dstOff = y * w;
      const curDarkLen = normalizeRowEnhanced(
        gray, fl, dstOff, w, sw, maxSx, scaleX, rowInv, xStartSpan, xEndSpan, xFracSpan, curDark
      );

      // In-place isolated-speckle filter on row y-1 while rows y-2, y-1, y are hot in L1 cache.
      // Modifying in place is exact because any replaced pixel has all 4 neighbors > 225, so none
      // of its neighbors can satisfy n4 - c > 45 (since n4 <= 255 implies n4 - c < 30).
      if (doSpeckle && y >= 2 && prevDarkLen > 0) {
        for (let k = 0; k < prevDarkLen; k++) {
          const idx = prevDark[k];
          const l = fl[idx - 1]; if (l <= 225) continue;
          const r = fl[idx + 1]; if (r <= 225) continue;
          const u = fl[idx - w]; if (u <= 225) continue;
          const d = fl[idx + w]; if (d <= 225) continue;
          const n4 = (l + r + u + d + 2) >> 2;
          if (n4 - fl[idx] > 45) fl[idx] = n4;
        }
      }
      const swap = prevDark;
      prevDark = curDark;
      curDark = swap;
      prevDarkLen = curDarkLen;
    }
  } else {
    for (let y = 0; y < h; y++) {
      let fy = (y + 0.5) * scaleY - 0.5;
      if (fy < 0) fy = 0;
      else if (fy > maxSy) fy = maxSy;
      const y0 = fy | 0;
      const y1 = y0 < maxSy ? y0 + 1 : maxSy;
      const wy = fy - y0;
      const wy1 = 1 - wy;
      const r0 = y0 * sw;
      const r1 = y1 * sw;
      for (let sx = 0; sx < sw; sx++) {
        rowInv[sx] = estBgGrid[r0 + sx] * wy1 + estBgGrid[r1 + sx] * wy;
      }
      normalizeRowPlain(gray, fl, y * w, w, sw, maxSx, scaleX, rowInv, xStartSpan, xEndSpan, xFracSpan);
    }
  }

  return { fl };
}

/** Estimates page skew angle in degrees within [-maxAngleDeg, +maxAngleDeg] using coarse-to-fine
 *  horizontal projection gradient-energy maximization. Positive angle means text slopes downward
 *  to the right (clockwise), so rotating by `-angle` deskews the page. */
export function estimateSkewAngle(
  gray: ArrayLike<number>,
  w: number,
  h: number,
  maxAngleDeg = 15
): number {
  if (w < 40 || h < 40) return 0;
  const maxDim = 360;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const sw = Math.max(24, Math.round(w * scale));
  const sh = Math.max(24, Math.round(h * scale));

  // Downsample and extract dark ink points inside inner 90% margin to ignore black scanner borders
  const marginX = Math.floor(sw * 0.05);
  const marginY = Math.floor(sh * 0.05);
  const xs: number[] = [];
  const ys: number[] = [];
  const ws: number[] = [];

  let lumSum = 0;
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(w - 1, Math.floor((x + 0.5) / scale));
      const v = gray[sy * w + sx];
      small[y * sw + x] = v;
      lumSum += v;
    }
  }
  const meanLum = lumSum / (sw * sh);
  const inkThr = Math.min(210, meanLum - 18);
  const cx = sw * 0.5;
  const cy = sh * 0.5;

  for (let y = marginY; y < sh - marginY; y++) {
    const off = y * sw;
    for (let x = marginX; x < sw - marginX; x++) {
      const v = small[off + x];
      if (v < inkThr) {
        xs.push(x - cx);
        ys.push(y - cy);
        ws.push(Math.min(1, (inkThr - v) / 80));
      }
    }
  }
  if (xs.length < 40) return 0;

  const diag = Math.ceil(Math.hypot(sw, sh));
  const hist = new Float32Array(diag + 2);
  const offset = diag * 0.5;

  const scoreAngle = (deg: number): number => {
    hist.fill(0);
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    for (let i = 0; i < xs.length; i++) {
      // Rotating points by -deg aligns text that slopes clockwise by +deg onto horizontal rows
      const ry = Math.round(ys[i] * cos - xs[i] * sin + offset);
      if (ry >= 0 && ry < hist.length) hist[ry] += ws[i];
    }
    let energy = 0;
    for (let i = 1; i < hist.length; i++) {
      const diff = hist[i] - hist[i - 1];
      energy += diff * diff;
    }
    return energy;
  };

  const zeroScore = scoreAngle(0);
  if (zeroScore <= 0) return 0;

  let bestAngle = 0;
  let bestScore = zeroScore;

  // Coarse search: 1.0 deg step
  for (let deg = -maxAngleDeg; deg <= maxAngleDeg; deg += 1.0) {
    const s = scoreAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = deg;
    }
  }

  // Fine search: 0.2 deg step around coarse best
  const lo = Math.max(-maxAngleDeg, bestAngle - 1.0);
  const hi = Math.min(maxAngleDeg, bestAngle + 1.0);
  for (let deg = lo; deg <= hi + 1e-6; deg += 0.2) {
    const s = scoreAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = deg;
    }
  }

  if (Math.abs(bestAngle) < 0.5 || bestScore < zeroScore * 1.05) {
    return 0;
  }
  return Math.round(bestAngle * 10) / 10;
}

/** Downsamples an RGBA page to <= 360px, runs shadow flattening, and estimates skew in [-maxAngleDeg, +maxAngleDeg]. */
export function estimateRgbaSkew(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  maxAngleDeg = 15
): number {
  if (w < 40 || h < 40) return 0;
  const maxDim = 360;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const sw = Math.max(24, Math.round(w * scale));
  const sh = Math.max(24, Math.round(h * scale));

  const sx0 = new Int32Array(sw);
  const sx1 = new Int32Array(sw);
  for (let sx = 0; sx < sw; sx++) {
    sx0[sx] = Math.min(w - 1, Math.floor(((sx + 0.25) * w) / sw));
    sx1[sx] = Math.min(w - 1, Math.floor(((sx + 0.75) * w) / sw));
  }

  const gray = new Float32Array(sw * sh);
  for (let sy = 0; sy < sh; sy++) {
    const r0 = Math.min(h - 1, Math.floor(((sy + 0.25) * h) / sh)) * w;
    const r1 = Math.min(h - 1, Math.floor(((sy + 0.75) * h) / sh)) * w;
    const dst = sy * sw;
    for (let sx = 0; sx < sw; sx++) {
      const a = sx0[sx];
      const b = sx1[sx];
      const p00 = (r0 + a) * 4;
      const p01 = (r0 + b) * 4;
      const p10 = (r1 + a) * 4;
      const p11 = (r1 + b) * 4;
      const l00 = 0.299 * rgba[p00] + 0.587 * rgba[p00 + 1] + 0.114 * rgba[p00 + 2];
      const l01 = 0.299 * rgba[p01] + 0.587 * rgba[p01 + 1] + 0.114 * rgba[p01 + 2];
      const l10 = 0.299 * rgba[p10] + 0.587 * rgba[p10 + 1] + 0.114 * rgba[p10 + 2];
      const l11 = 0.299 * rgba[p11] + 0.587 * rgba[p11 + 1] + 0.114 * rgba[p11 + 2];
      gray[dst + sx] = (l00 + l01 + l10 + l11) * 0.25;
    }
  }

  const { fl } = flatten(gray, sw, sh);
  return estimateSkewAngle(fl, sw, sh, maxAngleDeg);
}

/** Rotates an RGBA image by `angleDeg` into expanded dimensions bounded by LIMITS.renderSide and LIMITS.renderPixels.
 *  Preserves all 4 corners without clipping and fills out-of-bounds pixels with white (or `fill`). */
export function rotateRgbaBounded(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  angleDeg: number,
  fill = 255
): { rgba: Uint8ClampedArray; width: number; height: number } {
  if (Math.abs(angleDeg) < 1e-4) {
    return { rgba: new Uint8ClampedArray(rgba), width: w, height: h };
  }
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotW = Math.ceil(w * Math.abs(cos) + h * Math.abs(sin));
  const rotH = Math.ceil(w * Math.abs(sin) + h * Math.abs(cos));
  const bounded = boundedSize(rotW, rotH);
  const outW = bounded.width;
  const outH = bounded.height;
  const drawScale = Math.min(1, outW / rotW, outH / rotH);
  const invScale = 1 / drawScale;

  const out = new Uint8ClampedArray(outW * outH * 4);
  const srcCx = w * 0.5;
  const srcCy = h * 0.5;
  const dstCx = outW * 0.5;
  const dstCy = outH * 0.5;
  const maxX = w - 1;
  const maxY = h - 1;

  for (let y = 0; y < outH; y++) {
    const uy = (y + 0.5 - dstCy) * invScale;
    const rowOff = y * outW;
    for (let x = 0; x < outW; x++) {
      const ux = (x + 0.5 - dstCx) * invScale;
      const sx = ux * cos + uy * sin + srcCx - 0.5;
      const sy = -ux * sin + uy * cos + srcCy - 0.5;
      const dst = (rowOff + x) * 4;
      if (sx < -0.5 || sy < -0.5 || sx > maxX + 0.5 || sy > maxY + 0.5) {
        out[dst] = fill;
        out[dst + 1] = fill;
        out[dst + 2] = fill;
        out[dst + 3] = 255;
        continue;
      }
      const csx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
      const csy = sy < 0 ? 0 : sy > maxY ? maxY : sy;
      const x0 = csx | 0;
      const y0 = csy | 0;
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const wx = csx - x0;
      const wy = csy - y0;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      const i00 = (y0 * w + x0) * 4;
      const i10 = (y0 * w + x1) * 4;
      const i01 = (y1 * w + x0) * 4;
      const i11 = (y1 * w + x1) * 4;
      out[dst] = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      out[dst + 1] = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      out[dst + 2] = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;
      out[dst + 3] = 255;
    }
  }

  return { rgba: out, width: outW, height: outH };
}

/** Rotates a grayscale image by `angleDeg` (positive = clockwise, negative = counter-clockwise)
 *  around the image center using bilinear interpolation. */
export function rotateGray(
  gray: ArrayLike<number>,
  w: number,
  h: number,
  angleDeg: number,
  fill = 250
): Float32Array {
  const out = new Float32Array(w * h);
  if (Math.abs(angleDeg) < 1e-4) {
    for (let i = 0; i < out.length; i++) out[i] = gray[i];
    return out;
  }
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      // Inverse map: destination (dx, dy) samples source rotated by -angleDeg
      const sx = dx * cos + dy * sin + cx;
      const sy = -dx * sin + dy * cos + cy;
      if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) {
        out[rowOff + x] = fill;
        continue;
      }
      const x0 = sx | 0;
      const y0 = sy | 0;
      const wx = sx - x0;
      const wy = sy - y0;
      const i00 = y0 * w + x0;
      const v00 = gray[i00];
      const v10 = gray[i00 + 1];
      const v01 = gray[i00 + w];
      const v11 = gray[i00 + w + 1];
      out[rowOff + x] =
        v00 * (1 - wx) * (1 - wy) +
        v10 * wx * (1 - wy) +
        v01 * (1 - wx) * wy +
        v11 * wx * wy;
    }
  }
  return out;
}

/** Rotates an RGBA image by `angleDeg` (positive = clockwise, negative = counter-clockwise)
 *  around the image center using bilinear interpolation. */
export function rotateRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  angleDeg: number,
  fill = 250
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  if (Math.abs(angleDeg) < 1e-4) {
    out.set(rgba);
    return out;
  }
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const sx = dx * cos + dy * sin + cx;
      const sy = -dx * sin + dy * cos + cy;
      const dst = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) {
        out[dst] = fill;
        out[dst + 1] = fill;
        out[dst + 2] = fill;
        out[dst + 3] = 255;
        continue;
      }
      const x0 = sx | 0;
      const y0 = sy | 0;
      const wx = sx - x0;
      const wy = sy - y0;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      const i00 = (y0 * w + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + w * 4;
      const i11 = i01 + 4;
      out[dst] = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      out[dst + 1] = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      out[dst + 2] = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;
      out[dst + 3] = 255;
    }
  }
  return out;
}

/** Maps a bounding box from a deskewed image (rotated by `appliedAngleDeg`) back into original
 *  image coordinates so UI overlays stay aligned with the displayed scan. */
export function unrotateBox(box: Box, w: number, h: number, appliedAngleDeg: number): Box {
  if (Math.abs(appliedAngleDeg) < 1e-4) return box;
  const [x, y, bw, bh] = box;
  const rad = (-appliedAngleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;
  const corners: [number, number][] = [
    [x, y],
    [x + bw, y],
    [x, y + bh],
    [x + bw, y + bh],
  ];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [px, py] of corners) {
    const dx = px - cx;
    const dy = py - cy;
    const rx = dx * cos - dy * sin + cx;
    const ry = dx * sin + dy * cos + cy;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
  }
  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(w, Math.ceil(maxX));
  const y1 = Math.min(h, Math.ceil(maxY));
  return [x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)];
}

/**
 * Resize a region of a grayscale image to W x H (values 0..1).
 * Uses area-averaging when downscaling on both axes (`bw >= W && bh >= H`)
 * and separable 4-tap Keys bicubic interpolation (`a = -0.75`, matching OpenCV
 * `cv2.INTER_CUBIC`) on any upscaled axis, with area-averaging on any
 * downscaled axis for mixed-axis crops.
 */
export function resizeRegion(
  src: ArrayLike<number>, sw: number, sh: number,
  bx: number, by: number, bw: number, bh: number,
  W: number, H: number, fill = 250,
  clip?: Box
): Float32Array {
  if (W <= 0 || H <= 0) return new Float32Array(0);
  const out = new Float32Array(W * H);
  if (bw <= 0 || bh <= 0) {
    out.fill((fill <= 0 ? 0 : fill >= 255 ? 255 : fill) / 255);
    return out;
  }
  const sx = bw / W, sy = bh / H;
  const clipX0 = clip ? Math.max(0, clip[0]) : 0;
  const clipY0 = clip ? Math.max(0, clip[1]) : 0;
  const clipX1 = clip ? Math.min(sw, clip[0] + clip[2]) : sw;
  const clipY1 = clip ? Math.min(sh, clip[1] + clip[3]) : sh;

  if (bw >= W && bh >= H) {
    for (let v = 0; v < H; v++) {
      const ya = by + v * sy, yb = ya + sy;
      const iy0 = Math.floor(ya), iy1 = Math.max(iy0 + 1, Math.ceil(yb));
      for (let u = 0; u < W; u++) {
        const xa = bx + u * sx, xb = xa + sx;
        const ix0 = Math.floor(xa), ix1 = Math.max(ix0 + 1, Math.ceil(xb));
        let s = 0, wsum = 0;
        for (let y = iy0; y < iy1; y++) {
          const wy = Math.min(yb, y + 1) - Math.max(ya, y);
          if (wy <= 0) continue;
          for (let x = ix0; x < ix1; x++) {
            const wx = Math.min(xb, x + 1) - Math.max(xa, x);
            if (wx <= 0) continue;
            const val = x >= clipX0 && y >= clipY0 && x < clipX1 && y < clipY1 ? src[y * sw + x] : fill;
            s += val * wx * wy;
            wsum += wx * wy;
          }
        }
        out[v * W + u] = (wsum ? s / wsum : fill) / 255;
      }
    }
    return out;
  }

  const upscaleX = bw < W;
  const upscaleY = bh < H;

  let yMin: number;
  let yMax: number;
  if (upscaleY) {
    yMin = Math.floor(by + 0.5 * sy - 0.5) - 1;
    yMax = Math.floor(by + (H - 0.5) * sy - 0.5) + 2;
  } else {
    yMin = Math.floor(by);
    const lastYa = by + (H - 1) * sy;
    const lastYb = lastYa + sy;
    yMax = Math.max(Math.floor(lastYa) + 1, Math.ceil(lastYb)) - 1;
  }
  const rowCount = yMax - yMin + 1;
  const tmp = new Float32Array(rowCount * W);

  // Precompute horizontal cubic taps and Keys (a = -0.75) weights when upscaling X
  let xIdx: Int32Array | null = null;
  let xW: Float32Array | null = null;
  if (upscaleX) {
    xIdx = new Int32Array(W);
    xW = new Float32Array(W * 4);
    for (let u = 0; u < W; u++) {
      const fx = bx + (u + 0.5) * sx - 0.5;
      const ix = Math.floor(fx);
      const t = fx - ix;
      const t2 = t * t;
      const t3 = t2 * t;
      const mt = 1 - t;
      const mt2 = mt * mt;
      const mt3 = mt2 * mt;
      xIdx[u] = ix;
      const base = u * 4;
      xW[base] = -0.75 * t * mt2;
      xW[base + 1] = 1.25 * t3 - 2.25 * t2 + 1;
      xW[base + 2] = 1.25 * mt3 - 2.25 * mt2 + 1;
      xW[base + 3] = -0.75 * mt * t2;
    }
  }

  // Pass 1: horizontal resize for each needed source row
  for (let r = 0; r < rowCount; r++) {
    const y = yMin + r;
    const rowOff = r * W;
    if (y < clipY0 || y >= clipY1) {
      tmp.fill(fill, rowOff, rowOff + W);
      continue;
    }
    const srcRow = y * sw;
    if (upscaleX) {
      for (let u = 0; u < W; u++) {
        const ix = xIdx![u];
        const base = u * 4;
        const x0 = ix - 1;
        const x1 = ix;
        const x2 = ix + 1;
        const x3 = ix + 2;
        const s0 = x0 >= clipX0 && x0 < clipX1 ? src[srcRow + x0] : fill;
        const s1 = x1 >= clipX0 && x1 < clipX1 ? src[srcRow + x1] : fill;
        const s2 = x2 >= clipX0 && x2 < clipX1 ? src[srcRow + x2] : fill;
        const s3 = x3 >= clipX0 && x3 < clipX1 ? src[srcRow + x3] : fill;
        tmp[rowOff + u] = s0 * xW![base] + s1 * xW![base + 1] + s2 * xW![base + 2] + s3 * xW![base + 3];
      }
    } else {
      for (let u = 0; u < W; u++) {
        const xa = bx + u * sx, xb = xa + sx;
        const ix0 = Math.floor(xa), ix1 = Math.max(ix0 + 1, Math.ceil(xb));
        let s = 0, wsum = 0;
        for (let x = ix0; x < ix1; x++) {
          const wx = Math.min(xb, x + 1) - Math.max(xa, x);
          if (wx <= 0) continue;
          const val = x >= clipX0 && x < clipX1 ? src[srcRow + x] : fill;
          s += val * wx;
          wsum += wx;
        }
        tmp[rowOff + u] = wsum ? s / wsum : fill;
      }
    }
  }

  // Pass 2: vertical resize with [0, 255] clamping before normalizing to [0, 1]
  if (upscaleY) {
    for (let v = 0; v < H; v++) {
      const fy = by + (v + 0.5) * sy - 0.5;
      const iy = Math.floor(fy);
      const t = fy - iy;
      const t2 = t * t;
      const t3 = t2 * t;
      const mt = 1 - t;
      const mt2 = mt * mt;
      const mt3 = mt2 * mt;
      const w0 = -0.75 * t * mt2;
      const w1 = 1.25 * t3 - 2.25 * t2 + 1;
      const w2 = 1.25 * mt3 - 2.25 * mt2 + 1;
      const w3 = -0.75 * mt * t2;
      const r0 = (iy - 1 - yMin) * W;
      const r1 = r0 + W;
      const r2 = r1 + W;
      const r3 = r2 + W;
      const outRow = v * W;
      for (let u = 0; u < W; u++) {
        const val = tmp[r0 + u] * w0 + tmp[r1 + u] * w1 + tmp[r2 + u] * w2 + tmp[r3 + u] * w3;
        out[outRow + u] = (val <= 0 ? 0 : val >= 255 ? 255 : val) / 255;
      }
    }
  } else {
    for (let v = 0; v < H; v++) {
      const ya = by + v * sy, yb = ya + sy;
      const iy0 = Math.floor(ya), iy1 = Math.max(iy0 + 1, Math.ceil(yb));
      const outRow = v * W;
      for (let u = 0; u < W; u++) {
        let s = 0, wsum = 0;
        for (let y = iy0; y < iy1; y++) {
          const wy = Math.min(yb, y + 1) - Math.max(ya, y);
          if (wy <= 0) continue;
          s += tmp[(y - yMin) * W + u] * wy;
          wsum += wy;
        }
        const val = wsum ? s / wsum : fill;
        out[outRow + u] = (val <= 0 ? 0 : val >= 255 ? 255 : val) / 255;
      }
    }
  }

  return out;
}

export const DB = { thresh: 0.3, boxThresh: 0.55, unclip: 1.6, maxSide: 1280, minSide: 640 };

export function dbInputSize(w: number, h: number) {
  let s = 1;
  if (Math.max(h, w) > DB.maxSide) s = DB.maxSide / Math.max(h, w);
  else if (Math.min(h, w) < DB.minSide) s = Math.min(DB.minSide / Math.min(h, w), DB.maxSide / Math.max(h, w));
  return { nh: Math.max(32, Math.round((h * s) / 32) * 32), nw: Math.max(32, Math.round((w * s) / 32) * 32) };
}

export function mergeBoxes(input: Box[]): Box[] {
  if (input.length <= 1) return input.map((b) => [...b] as Box);
  let active: Box[] = input.map((b) => [...b] as Box);
  let changed = true;
  while (changed) {
    changed = false;
    active.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const n = active.length;
    const merged = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (merged[i]) continue;
      const a = active[i];
      let expanded = true;
      while (expanded) {
        expanded = false;
        let aBottom = a[1] + a[3];
        let hadUnmerged = false;
        for (let j = i + 1; j < n; j++) {
          if (merged[j]) continue;
          const b = active[j];
          if (b[1] >= aBottom) break;
          const minH = a[3] < b[3] ? a[3] : b[3];
          const maxH = a[3] > b[3] ? a[3] : b[3];
          if (minH <= 0.55 * maxH) {
            hadUnmerged = true;
            continue;
          }
          const bBottom = b[1] + b[3];
          const oy = (aBottom < bBottom ? aBottom : bBottom) - (a[1] > b[1] ? a[1] : b[1]);
          if (oy <= 0.6 * minH) {
            hadUnmerged = true;
            continue;
          }
          const aRight = a[0] + a[2];
          const bRight = b[0] + b[2];
          const gap = (a[0] > b[0] ? a[0] : b[0]) - (aRight < bRight ? aRight : bRight);
          if (gap < 0.9 * maxH) {
            const x0 = a[0] < b[0] ? a[0] : b[0];
            const y0 = a[1] < b[1] ? a[1] : b[1];
            const x1 = aRight > bRight ? aRight : bRight;
            const y1 = aBottom > bBottom ? aBottom : bBottom;
            a[0] = x0;
            a[1] = y0;
            a[2] = x1 - x0;
            a[3] = y1 - y0;
            aBottom = y1;
            merged[j] = 1;
            changed = true;
            if (hadUnmerged) expanded = true;
          } else {
            hadUnmerged = true;
          }
        }
      }
    }
    if (changed) {
      const next: Box[] = [];
      for (let i = 0; i < n; i++) {
        if (!merged[i]) next.push(active[i]);
      }
      active = next;
    }
  }
  return active;
}

const MIN_FALLBACK_SINGLE_LINE_H = 26;
const MIN_ABSOLUTE_MAX_LINE_H = 55;

/** Splits vertically merged line boxes at their deepest smoothed horizontal ink valleys. */
export function splitTallBoxes(boxes: Box[], flGray: ArrayLike<number>, W: number, H: number): Box[] {
  if (!boxes.length) return boxes;
  let baseH: number;
  if (boxes.length >= 4) {
    const hs = boxes.map((b) => b[3]).sort((a, b) => a - b);
    baseH = Math.max(12, hs[Math.floor((hs.length - 1) * 0.25)]);
  } else {
    baseH = Math.max(MIN_FALLBACK_SINGLE_LINE_H, Math.round(H * 0.04));
  }
  const scaleMaxLineH = Math.max(MIN_ABSOLUTE_MAX_LINE_H, Math.round(H * 0.075));
  const maxLineHeight = Math.min(1.65 * baseH, scaleMaxLineH);
  const effectiveBaseH = Math.min(baseH, maxLineHeight);
  const minBandHeight = Math.max(10, Math.round(effectiveBaseH * 0.45));
  const overlapPx = Math.max(2, Math.round(effectiveBaseH * 0.08));
  const out: Box[] = [];
  for (const b of boxes) {
    const parts = splitBoxBySoftValley(b, flGray, W, H, {
      maxLineHeight,
      minBandHeight,
      maxDepth: 5,
      valleyRatio: 0.65,
      overlapPx,
      minWidth: 8,
    });
    for (const p of parts) out.push(p);
  }
  return out;
}

/** Groups detector boxes into handwritten text rows without jumping across page gutters or staircasing vertically. */
export function mergeRows(
  boxes: Box[],
  gapH = 2.2,
  ov = 0.4,
  dcy = 0.6,
  maxHeightRatio = 1.8,
  maxUnionHeightRatio = 1.8
): Box[] {
  const rows: {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    lastX1: number;
    lastY: number;
    lastH: number;
    lastCy: number;
    sumH: number;
    count: number;
  }[] = [];
  for (const b of [...boxes].sort((a, c) => a[0] - c[0])) {
    const bx = b[0],
      by = b[1],
      bw = b[2],
      bh = b[3];
    const bRight = bx + bw;
    const bBottom = by + bh;
    const bCy = by + bh / 2;
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const dist = Math.abs(r.lastCy - bCy);
      if (dist >= bestDist) continue;
      const minH = r.lastH < bh ? r.lastH : bh;
      const maxH = r.lastH > bh ? r.lastH : bh;
      const rBottom = r.lastY + r.lastH;
      const oy = (rBottom < bBottom ? rBottom : bBottom) - (r.lastY > by ? r.lastY : by);
      const unionY0 = r.y0 < by ? r.y0 : by;
      const unionY1 = r.y1 > bBottom ? r.y1 : bBottom;
      const unionH = unionY1 - unionY0;
      const refLineH = (r.sumH + bh) / (r.count + 1);
      if (
        minH > 0 &&
        maxH / minH <= maxHeightRatio &&
        oy > ov * minH &&
        dist < dcy * maxH &&
        bx - r.lastX1 < gapH * maxH &&
        unionH <= maxUnionHeightRatio * refLineH
      ) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const r = rows[bestIdx];
      if (bx < r.x0) r.x0 = bx;
      if (by < r.y0) r.y0 = by;
      if (bRight > r.x1) r.x1 = bRight;
      if (bBottom > r.y1) r.y1 = bBottom;
      r.lastX1 = bRight;
      r.lastY = by;
      r.lastH = bh;
      r.lastCy = bCy;
      r.sumH += bh;
      r.count += 1;
    } else {
      rows.push({
        x0: bx,
        y0: by,
        x1: bRight,
        y1: bBottom,
        lastX1: bRight,
        lastY: by,
        lastH: bh,
        lastCy: bCy,
        sumH: bh,
        count: 1,
      });
    }
  }
  const out: Box[] = rows.map((r) => [r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0]);
  out.sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2));
  return out;
}

/** Form-aware recursive XY-cut reading order delegated to the unified layout engine. */
export function readingOrder(boxes: Box[]): Box[] {
  return orderRegions(boxes.map((box) => ({ box }))).map((region) => region.box);
}

/** Splits a wide text line so Devanagari matras & conjuncts are not horizontally squashed into `wmax`.
 *  Prefers cutting at a clean vertical whitespace gutter; falls back to the lowest-ink column with
 *  a small horizontal overlap so characters straddling the split are not sliced in half. */
export function splitWideBox(
  gray: ArrayLike<number>,
  width: number,
  height: number,
  box: Box,
  maxAspect: number
): Box[] {
  const [x, y, w, h] = box;
  const maxWidth = Math.floor(h * maxAspect);
  if (w <= maxWidth || maxWidth < 20) return [box];
  const start = Math.max(0, Math.floor(x)),
    end = Math.min(width, Math.ceil(x + w));
  const top = Math.max(0, Math.floor(y)),
    bottom = Math.min(height, Math.ceil(y + h));
  const boxes: Box[] = [];
  let left = start;
  const overlapPad = Math.max(4, Math.min(Math.floor(maxWidth * 0.15), Math.round(h * 0.35)));

  while (end - left > maxWidth && boxes.length < 20) {
    const searchStart = left + Math.floor(maxWidth * 0.5);
    const searchEnd = Math.min(end, left + maxWidth);
    let gapStart = -1;
    let cut = -1;
    let minInkCol = -1;
    let minInkSum = Infinity;

    for (let cx = searchStart; cx < searchEnd; cx++) {
      let ink = false;
      let colInk = 0;
      for (let cy = top; cy < bottom; cy++) {
        const v = gray[cy * width + cx];
        if (v < 180) ink = true;
        if (v < 220) colInk += 220 - v;
      }
      if (colInk < minInkSum) {
        minInkSum = colInk;
        minInkCol = cx;
      }
      if (!ink) {
        if (gapStart < 0) gapStart = cx;
        if (cx - gapStart >= Math.max(2, h * 0.08)) cut = Math.floor((gapStart + cx) / 2);
      } else {
        gapStart = -1;
      }
    }

    if (cut > left) {
      boxes.push([left, y, cut - left, h]);
      left = cut;
    } else if (minInkCol > left + overlapPad) {
      // No pure whitespace gutter: split at lowest-ink column with slight overlap for clean stitching
      const pieceRight = Math.min(end, minInkCol + overlapPad);
      boxes.push([left, y, pieceRight - left, h]);
      const nextLeft = Math.max(left + 1, minInkCol - overlapPad);
      if (nextLeft <= left) break;
      left = nextLeft;
    } else {
      break;
    }
  }
  boxes.push([left, y, end - left, h]);
  return boxes;
}

/** Converts a DB probability map into bounding boxes in original image coordinates. */
export function dbBoxes(pm: ArrayLike<number>, nh: number, nw: number, W: number, H: number): Box[] {
  const sx = nw / W, sy = nh / H;
  const downX = Math.min(1, sx);
  const downY = Math.min(1, sy);
  const minBw = Math.max(2, Math.round(3 * downX));
  const minBh = Math.max(2, Math.round(3 * downY));
  const scaledMinArea = Math.max(6, Math.round(12 * downX * downY));
  const largeFaintArea = Math.max(20, Math.round(40 * downX * downY));
  const compactBoxThresh = 0.72;
  const faintBoxThresh = 0.42;

  const lab = new Int32Array(nh * nw), queue = new Int32Array(nh * nw);
  const boxes: Box[] = [];
  let id = 0;
  for (let start = 0; start < nh * nw; start++) {
    if (lab[start] || pm[start] <= DB.thresh) continue;
    id++;
    let qh = 0, qt = 0;
    queue[qt++] = start;
    lab[start] = id;
    let x0 = nw, y0 = nh, x1 = 0, y1 = 0, area = 0, sum = 0;
    while (qh < qt) {
      const p = queue[qh++];
      const y = (p / nw) | 0, x = p - y * nw;
      area++;
      sum += pm[p];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= nw || yy >= nh) continue;
          const q = yy * nw + xx;
          if (!lab[q] && pm[q] > DB.thresh) { lab[q] = id; queue[qt++] = q; }
        }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < minBw || bh < minBh || area < scaledMinArea) continue;
    const meanProb = sum / area;
    const isCompact = bw < 3 || bh < 3 || area < 12;
    const minProb = isCompact
      ? compactBoxThresh
      : area >= largeFaintArea
        ? faintBoxThresh
        : DB.boxThresh;
    if (meanProb < minProb) continue;
    const dd = (area * DB.unclip) / (2 * (bw + bh));
    const ax0 = Math.max(0, Math.floor((x0 - dd) / sx)), ay0 = Math.max(0, Math.floor((y0 - dd) / sy));
    const ax1 = Math.min(W, Math.ceil((x0 + bw + dd) / sx)), ay1 = Math.min(H, Math.ceil((y0 + bh + dd) / sy));
    if (ax1 - ax0 >= 6 && ay1 - ay0 >= 6) boxes.push([ax0, ay0, ax1 - ax0, ay1 - ay0]);
  }
  return readingOrder(mergeBoxes(boxes));
}

export type TextAxis = "horizontal" | "vertical";

export interface TextAxisResult {
  axis: TextAxis;
  ratio: number;
  horizontalEnergy: number;
  verticalEnergy: number;
}

export interface OrientationProbeScore {
  text: string;
  conf: number;
}

/** Fast 2x2-sampled RGBA downsampler capped at `maxSide` on the longest dimension. */
export function downsampleRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  maxSide: number
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const maxDim = Math.max(w, h);
  if (maxDim <= maxSide) {
    return { rgba: new Uint8ClampedArray(rgba), width: w, height: h };
  }
  const scale = maxSide / maxDim;
  const sw = Math.max(1, Math.round(w * scale));
  const sh = Math.max(1, Math.round(h * scale));
  const sx0 = new Int32Array(sw);
  const sx1 = new Int32Array(sw);
  for (let sx = 0; sx < sw; sx++) {
    sx0[sx] = Math.min(w - 1, Math.floor(((sx + 0.25) * w) / sw));
    sx1[sx] = Math.min(w - 1, Math.floor(((sx + 0.75) * w) / sw));
  }
  const out = new Uint8ClampedArray(sw * sh * 4);
  for (let sy = 0; sy < sh; sy++) {
    const r0 = Math.min(h - 1, Math.floor(((sy + 0.25) * h) / sh)) * w;
    const r1 = Math.min(h - 1, Math.floor(((sy + 0.75) * h) / sh)) * w;
    const dstRow = sy * sw;
    for (let sx = 0; sx < sw; sx++) {
      const a = sx0[sx];
      const b = sx1[sx];
      const p00 = (r0 + a) * 4;
      const p01 = (r0 + b) * 4;
      const p10 = (r1 + a) * 4;
      const p11 = (r1 + b) * 4;
      const d = (dstRow + sx) * 4;
      out[d] = (rgba[p00] + rgba[p01] + rgba[p10] + rgba[p11] + 2) >> 2;
      out[d + 1] = (rgba[p00 + 1] + rgba[p01 + 1] + rgba[p10 + 1] + rgba[p11 + 1] + 2) >> 2;
      out[d + 2] = (rgba[p00 + 2] + rgba[p01 + 2] + rgba[p10 + 2] + rgba[p11 + 2] + 2) >> 2;
      out[d + 3] = 255;
    }
  }
  return { rgba: out, width: sw, height: sh };
}

/** Fast 2x2-sampled RGBA-to-grayscale downsampler capped at `maxSide` on the longest dimension. */
export function downsampleRgbaToGray(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  maxSide: number
): { gray: Float32Array; width: number; height: number } {
  const maxDim = Math.max(w, h);
  if (maxDim <= maxSide) {
    const n = w * h;
    const gray = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    }
    return { gray, width: w, height: h };
  }
  const scale = maxSide / maxDim;
  const sw = Math.max(1, Math.round(w * scale));
  const sh = Math.max(1, Math.round(h * scale));
  const sx0 = new Int32Array(sw);
  const sx1 = new Int32Array(sw);
  for (let sx = 0; sx < sw; sx++) {
    sx0[sx] = Math.min(w - 1, Math.floor(((sx + 0.25) * w) / sw));
    sx1[sx] = Math.min(w - 1, Math.floor(((sx + 0.75) * w) / sw));
  }
  const gray = new Float32Array(sw * sh);
  for (let sy = 0; sy < sh; sy++) {
    const r0 = Math.min(h - 1, Math.floor(((sy + 0.25) * h) / sh)) * w;
    const r1 = Math.min(h - 1, Math.floor(((sy + 0.75) * h) / sh)) * w;
    const dst = sy * sw;
    for (let sx = 0; sx < sw; sx++) {
      const a = sx0[sx];
      const b = sx1[sx];
      const p00 = (r0 + a) * 4;
      const p01 = (r0 + b) * 4;
      const p10 = (r1 + a) * 4;
      const p11 = (r1 + b) * 4;
      const l00 = 0.299 * rgba[p00] + 0.587 * rgba[p00 + 1] + 0.114 * rgba[p00 + 2];
      const l01 = 0.299 * rgba[p01] + 0.587 * rgba[p01 + 1] + 0.114 * rgba[p01 + 2];
      const l10 = 0.299 * rgba[p10] + 0.587 * rgba[p10 + 1] + 0.114 * rgba[p10 + 2];
      const l11 = 0.299 * rgba[p11] + 0.587 * rgba[p11 + 1] + 0.114 * rgba[p11 + 2];
      gray[dst + sx] = (l00 + l01 + l10 + l11) * 0.25;
    }
  }
  return { gray, width: sw, height: sh };
}

/** Separable 5x5 Gaussian smoothing ([1, 4, 6, 4, 1] / 16) with edge clamping. */
function gaussianBlur5x5(src: Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const maxX = w - 1;
  const maxY = h - 1;
  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const xm2 = x > 1 ? x - 2 : 0;
      const xm1 = x > 0 ? x - 1 : 0;
      const xp1 = x < maxX ? x + 1 : maxX;
      const xp2 = x + 2 <= maxX ? x + 2 : maxX;
      tmp[off + x] =
        (src[off + xm2] +
          4 * src[off + xm1] +
          6 * src[off + x] +
          4 * src[off + xp1] +
          src[off + xp2]) *
        0.0625;
    }
  }
  for (let y = 0; y < h; y++) {
    const ym2 = (y > 1 ? y - 2 : 0) * w;
    const ym1 = (y > 0 ? y - 1 : 0) * w;
    const y0 = y * w;
    const yp1 = (y < maxY ? y + 1 : maxY) * w;
    const yp2 = (y + 2 <= maxY ? y + 2 : maxY) * w;
    for (let x = 0; x < w; x++) {
      out[y0 + x] =
        (tmp[ym2 + x] +
          4 * tmp[ym1 + x] +
          6 * tmp[y0 + x] +
          4 * tmp[yp1 + x] +
          tmp[yp2 + x]) *
        0.0625;
    }
  }
  return out;
}

/** Computes Otsu's global threshold on a 0..255 grayscale buffer. */
function otsuThreshold(gray: ArrayLike<number>): number {
  const n = gray.length;
  if (n === 0) return 127;
  const hist = new Int32Array(256);
  for (let i = 0; i < n; i++) {
    const v = Math.round(gray[i]);
    hist[v < 0 ? 0 : v > 255 ? 255 : v]++;
  }
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let wB = 0;
  let sB = 0;
  let best = -1;
  let thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = n - wB;
    if (wF === 0) break;
    sB += t * hist[t];
    const mB = sB / wB;
    const mF = (sum - sB) / wF;
    const diff = mB - mF;
    const between = wB * wF * diff * diff;
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  return thr;
}

/** O(w*h) separable binary morphological closing (dilate then erode) with square radius `r`. */
function binaryMorphClose(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const n = w * h;
  if (r <= 0 || n === 0) return new Uint8Array(mask);
  const tmp = new Uint8Array(n);
  const dil = new Uint8Array(n);
  const out = new Uint8Array(n);
  const prefix = new Int32Array(Math.max(w, h) + 1);

  // 1. Horizontal dilate
  for (let y = 0; y < h; y++) {
    const off = y * w;
    prefix[0] = 0;
    for (let x = 0; x < w; x++) prefix[x + 1] = prefix[x] + mask[off + x];
    for (let x = 0; x < w; x++) {
      const x0 = x > r ? x - r : 0;
      const x1 = x + r + 1 < w ? x + r + 1 : w;
      tmp[off + x] = prefix[x1] - prefix[x0] > 0 ? 1 : 0;
    }
  }
  // 2. Vertical dilate
  for (let x = 0; x < w; x++) {
    prefix[0] = 0;
    for (let y = 0; y < h; y++) prefix[y + 1] = prefix[y] + tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const y0 = y > r ? y - r : 0;
      const y1 = y + r + 1 < h ? y + r + 1 : h;
      dil[y * w + x] = prefix[y1] - prefix[y0] > 0 ? 1 : 0;
    }
  }
  // 3. Horizontal erode (open-border: only in-bounds pixels must be 1, matching OpenCV MORPH_CLOSE)
  for (let y = 0; y < h; y++) {
    const off = y * w;
    prefix[0] = 0;
    for (let x = 0; x < w; x++) prefix[x + 1] = prefix[x] + dil[off + x];
    for (let x = 0; x < w; x++) {
      const x0 = x > r ? x - r : 0;
      const x1 = x + r + 1 < w ? x + r + 1 : w;
      tmp[off + x] = prefix[x1] - prefix[x0] === x1 - x0 ? 1 : 0;
    }
  }
  // 4. Vertical erode
  for (let x = 0; x < w; x++) {
    prefix[0] = 0;
    for (let y = 0; y < h; y++) prefix[y + 1] = prefix[y] + tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const y0 = y > r ? y - r : 0;
      const y1 = y + r + 1 < h ? y + r + 1 : h;
      out[y * w + x] = prefix[y1] - prefix[y0] === y1 - y0 ? 1 : 0;
    }
  }
  return out;
}

/** Detects a bright document sheet lying on a clearly darker surface (table/desk) on at least 3 sides.
 *  Ported from glyph-ocr/glyph/infer.py (`crop_page`). Returns an inset `[x, y, w, h]` box in full-image
 *  coordinates when all guard rails pass, or `null` when the input should remain uncropped. */
export function detectSheetCropBox(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): Box | null {
  if (w < 32 || h < 32 || rgba.length < w * h * 4) return null;

  const { gray: sm, width: sw, height: sh } = downsampleRgbaToGray(rgba, w, h, 400);
  const sn = sw * sh;
  if (sn < 64) return null;

  const blurred = gaussianBlur5x5(sm, sw, sh);
  const thr = otsuThreshold(blurred);

  const bright = new Uint8Array(sn);
  let brightCount = 0;
  let brightSum = 0;
  let darkSum = 0;
  for (let i = 0; i < sn; i++) {
    const v = blurred[i];
    if (v > thr) {
      bright[i] = 1;
      brightCount++;
      brightSum += v;
    } else {
      darkSum += v;
    }
  }

  const frac = brightCount / sn;
  const darkCount = sn - brightCount;
  if (!(frac > 0.25 && frac < 0.92) || darkCount === 0) return null;
  if (brightSum / brightCount - darkSum / darkCount < 40) return null;

  const kernelSize = Math.max(5, Math.floor(sw / 20));
  const closed = binaryMorphClose(bright, sw, sh, Math.floor(kernelSize / 2));

  // Collect all 8-connected bright components and take the union of substantial ones
  const visited = new Uint8Array(sn);
  const queue = new Int32Array(sn);
  const components: Array<{ area: number; x0: number; y0: number; x1: number; y1: number }> = [];
  let maxArea = 0;

  for (let start = 0; start < sn; start++) {
    if (!closed[start] || visited[start]) continue;
    let qh = 0;
    let qt = 0;
    queue[qt++] = start;
    visited[start] = 1;
    let area = 0;
    let x0 = sw;
    let y0 = sh;
    let x1 = 0;
    let y1 = 0;
    while (qh < qt) {
      const p = queue[qh++];
      const py = (p / sw) | 0;
      const px = p - py * sw;
      area++;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= sh) continue;
        const rowOff = ny * sw;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = px + dx;
          if (nx < 0 || nx >= sw) continue;
          const q = rowOff + nx;
          if (closed[q] && !visited[q]) {
            visited[q] = 1;
            queue[qt++] = q;
          }
        }
      }
    }
    components.push({ area, x0, y0, x1, y1 });
    if (area > maxArea) maxArea = area;
  }

  if (maxArea === 0) return null;

  const minSubstantialArea = Math.max(sn * 0.03, maxArea * 0.12);
  let unionX0 = sw;
  let unionY0 = sh;
  let unionX1 = -1;
  let unionY1 = -1;
  for (const comp of components) {
    if (comp.area < minSubstantialArea) continue;
    if (comp.x0 < unionX0) unionX0 = comp.x0;
    if (comp.y0 < unionY0) unionY0 = comp.y0;
    if (comp.x1 > unionX1) unionX1 = comp.x1;
    if (comp.y1 > unionY1) unionY1 = comp.y1;
  }

  if (unionX1 < unionX0 || unionY1 < unionY0) return null;

  const bw = unionX1 - unionX0 + 1;
  const bh = unionY1 - unionY0 + 1;
  const boxArea = bw * bh;
  if (boxArea < 0.2 * sn || boxArea > 0.97 * sn) return null;

  const maxSm = Math.max(sw, sh);
  const gap = 0.02 * maxSm;
  const darkSides =
    (unionX0 > gap ? 1 : 0) +
    (unionY0 > gap ? 1 : 0) +
    (unionX0 + bw < sw - gap ? 1 : 0) +
    (unionY0 + bh < sh - gap ? 1 : 0);
  if (darkSides < 3) return null;

  // Map union bounding box to full-resolution coordinates and apply border-adaptive inset
  // that trims dark desk fringes without clipping bright card interiors.
  const invScaleX = w / sw;
  const invScaleY = h / sh;
  const rawX0 = Math.max(0, Math.min(w - 1, Math.round(unionX0 * invScaleX)));
  const rawY0 = Math.max(0, Math.min(h - 1, Math.round(unionY0 * invScaleY)));
  const rawX1 = Math.max(rawX0 + 1, Math.min(w, Math.round((unionX0 + bw) * invScaleX)));
  const rawY1 = Math.max(rawY0 + 1, Math.min(h, Math.round((unionY0 + bh) * invScaleY)));

  const brightMean = brightSum / brightCount;
  const edgeThr = Math.min(220, thr + 0.25 * (brightMean - thr));
  const maxInsetX = Math.max(2, Math.round(0.012 * w));
  const maxInsetY = Math.max(2, Math.round(0.012 * h));
  const padX = Math.ceil(invScaleX);
  const padY = Math.ceil(invScaleY);
  const minBrightFrac = 0.1;

  const colIsBright = (x: number, yStart: number, yEnd: number): boolean => {
    const span = yEnd - yStart;
    if (span <= 0) return false;
    const samples = Math.min(64, span);
    let brightHits = 0;
    for (let s = 0; s < samples; s++) {
      const y = yStart + Math.floor(((s + 0.5) * span) / samples);
      const p = (y * w + x) * 4;
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      if (lum > edgeThr) brightHits++;
    }
    return brightHits / samples >= minBrightFrac;
  };

  const rowIsBright = (y: number, xStart: number, xEnd: number): boolean => {
    const span = xEnd - xStart;
    if (span <= 0) return false;
    const samples = Math.min(64, span);
    let brightHits = 0;
    for (let s = 0; s < samples; s++) {
      const x = xStart + Math.floor(((s + 0.5) * span) / samples);
      const p = (y * w + x) * 4;
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      if (lum > edgeThr) brightHits++;
    }
    return brightHits / samples >= minBrightFrac;
  };

  let x0 = rawX0;
  if (unionX0 > 0) {
    const scanStart = Math.max(0, rawX0 - padX);
    const scanEnd = Math.min(rawX1 - 2, rawX0 + maxInsetX);
    for (let x = scanStart; x <= scanEnd; x++) {
      if (colIsBright(x, rawY0, rawY1)) {
        x0 = x;
        break;
      }
    }
  }

  let x1 = rawX1;
  if (unionX0 + bw < sw) {
    const scanStart = Math.min(w - 1, rawX1 - 1 + padX);
    const scanEnd = Math.max(x0 + 1, rawX1 - 1 - maxInsetX);
    for (let x = scanStart; x >= scanEnd; x--) {
      if (colIsBright(x, rawY0, rawY1)) {
        x1 = x + 1;
        break;
      }
    }
  }

  let y0 = rawY0;
  if (unionY0 > 0) {
    const scanStart = Math.max(0, rawY0 - padY);
    const scanEnd = Math.min(rawY1 - 2, rawY0 + maxInsetY);
    for (let y = scanStart; y <= scanEnd; y++) {
      if (rowIsBright(y, x0, x1)) {
        y0 = y;
        break;
      }
    }
  }

  let y1 = rawY1;
  if (unionY0 + bh < sh) {
    const scanStart = Math.min(h - 1, rawY1 - 1 + padY);
    const scanEnd = Math.max(y0 + 1, rawY1 - 1 - maxInsetY);
    for (let y = scanStart; y >= scanEnd; y--) {
      if (rowIsBright(y, x0, x1)) {
        y1 = y + 1;
        break;
      }
    }
  }

  const cw = x1 - x0;
  const ch = y1 - y0;
  if (cw < 32 || ch < 32) return null;
  if (cw >= w && ch >= h) return null;
  return [x0, y0, cw, ch];
}

/** Crops an RGBA buffer to `[x, y, w, h]` using fast row-wise typed-array copies. */
export function cropRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  box: Box
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const x0 = Math.max(0, Math.min(w - 1, Math.round(box[0])));
  const y0 = Math.max(0, Math.min(h - 1, Math.round(box[1])));
  const cw = Math.max(1, Math.min(w - x0, Math.round(box[2])));
  const ch = Math.max(1, Math.min(h - y0, Math.round(box[3])));
  const out = new Uint8ClampedArray(cw * ch * 4);
  const rowBytes = cw * 4;
  for (let y = 0; y < ch; y++) {
    const srcOff = ((y0 + y) * w + x0) * 4;
    out.set(rgba.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
  }
  return { rgba: out, width: cw, height: ch };
}

/** Losslessly rotates an RGBA buffer clockwise by 0, 90, 180, or 270 degrees. */
export function rotateRgbaOrthogonal(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  rotation: PageRotation
): { rgba: Uint8ClampedArray; width: number; height: number } {
  if (rotation === 0) {
    return { rgba: new Uint8ClampedArray(rgba), width: w, height: h };
  }
  if (rotation === 180) {
    const n = w * h;
    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const src = (n - 1 - i) * 4;
      const dst = i * 4;
      out[dst] = rgba[src];
      out[dst + 1] = rgba[src + 1];
      out[dst + 2] = rgba[src + 2];
      out[dst + 3] = rgba[src + 3];
    }
    return { rgba: out, width: w, height: h };
  }
  const outW = h;
  const outH = w;
  const out = new Uint8ClampedArray(outW * outH * 4);
  if (rotation === 90) {
    for (let sy = 0; sy < h; sy++) {
      const dx = h - 1 - sy;
      const srcRow = sy * w;
      for (let sx = 0; sx < w; sx++) {
        const src = (srcRow + sx) * 4;
        const dst = (sx * outW + dx) * 4;
        out[dst] = rgba[src];
        out[dst + 1] = rgba[src + 1];
        out[dst + 2] = rgba[src + 2];
        out[dst + 3] = rgba[src + 3];
      }
    }
    return { rgba: out, width: outW, height: outH };
  }
  // 270 degrees clockwise (90 degrees counter-clockwise)
  for (let sy = 0; sy < h; sy++) {
    const srcRow = sy * w;
    for (let sx = 0; sx < w; sx++) {
      const dy = w - 1 - sx;
      const src = (srcRow + sx) * 4;
      const dst = (dy * outW + sy) * 4;
      out[dst] = rgba[src];
      out[dst + 1] = rgba[src + 1];
      out[dst + 2] = rgba[src + 2];
      out[dst + 3] = rgba[src + 3];
    }
  }
  return { rgba: out, width: outW, height: outH };
}

/** Losslessly rotates a grayscale buffer clockwise by 0, 90, 180, or 270 degrees. */
export function rotateGrayOrthogonal(
  gray: ArrayLike<number>,
  w: number,
  h: number,
  rotation: PageRotation
): { gray: Uint8Array; width: number; height: number } {
  const n = w * h;
  if (rotation === 0) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = gray[i];
    return { gray: out, width: w, height: h };
  }
  if (rotation === 180) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = gray[n - 1 - i];
    return { gray: out, width: w, height: h };
  }
  const outW = h;
  const outH = w;
  const out = new Uint8Array(n);
  if (rotation === 90) {
    for (let sy = 0; sy < h; sy++) {
      const dx = h - 1 - sy;
      const srcRow = sy * w;
      for (let sx = 0; sx < w; sx++) {
        out[sx * outW + dx] = gray[srcRow + sx];
      }
    }
    return { gray: out, width: outW, height: outH };
  }
  for (let sy = 0; sy < h; sy++) {
    const srcRow = sy * w;
    for (let sx = 0; sx < w; sx++) {
      out[(w - 1 - sx) * outW + sy] = gray[srcRow + sx];
    }
  }
  return { gray: out, width: outW, height: outH };
}

/** Rotates a 2D row-major Float32Array line strip by 180 degrees via exact index reversal. */
export function rotateFloat180(src: Float32Array): Float32Array {
  const n = src.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = src[n - 1 - i];
  }
  return out;
}

/** Compares horizontal vs vertical projection-profile gradient energy on a downsampled flattened page
 *  (with chromatic stamp, yellow-print, and long table-gridline suppression) to classify whether
 *  text lines run horizontally (0/180 deg) or vertically (90/270 deg). */
export function detectTextAxis(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): TextAxisResult {
  if (w < 40 || h < 40 || rgba.length < w * h * 4) {
    return { axis: "horizontal", ratio: 1, horizontalEnergy: 0, verticalEnergy: 0 };
  }
  const { rgba: smallRgba, width: sw, height: sh } = downsampleRgba(rgba, w, h, 300);
  const cleanGray = suppressChromaticStamps(smallRgba, sw, sh, true);
  whitenYellowPrint(smallRgba, cleanGray);
  const { fl } = flatten(cleanGray, sw, sh, false);

  const sn = sw * sh;
  let lumSum = 0;
  for (let i = 0; i < sn; i++) lumSum += fl[i];
  const meanLum = lumSum / Math.max(1, sn);
  const inkThr = Math.min(210, meanLum - 18);

  const marginX = Math.floor(sw * 0.05);
  const marginY = Math.floor(sh * 0.05);
  const ink = new Uint8Array(sn);
  let inkCount = 0;
  for (let y = marginY; y < sh - marginY; y++) {
    const off = y * sw;
    for (let x = marginX; x < sw - marginX; x++) {
      if (fl[off + x] < inkThr) {
        ink[off + x] = 1;
        inkCount++;
      }
    }
  }
  if (inkCount < 40) {
    return { axis: "horizontal", ratio: 1, horizontalEnergy: 0, verticalEnergy: 0 };
  }

  // Suppress long horizontal and vertical table gridlines / borders before computing axis energy
  const ruleMask = new Uint8Array(sn);
  const minHRun = Math.max(30, Math.floor(sw * 0.18));
  const minVRun = Math.max(30, Math.floor(sh * 0.18));
  const maxGap = 2;

  for (let y = marginY; y < sh - marginY; y++) {
    const off = y * sw;
    let runStart = -1;
    let lastInk = -1;
    for (let x = marginX; x < sw - marginX; x++) {
      if (ink[off + x]) {
        if (runStart < 0) runStart = x;
        lastInk = x;
      } else if (runStart >= 0 && x - lastInk > maxGap) {
        if (lastInk - runStart + 1 >= minHRun) {
          for (let rx = runStart; rx <= lastInk; rx++) ruleMask[off + rx] = 1;
        }
        runStart = -1;
      }
    }
    if (runStart >= 0 && lastInk - runStart + 1 >= minHRun) {
      for (let rx = runStart; rx <= lastInk; rx++) ruleMask[off + rx] = 1;
    }
  }

  for (let x = marginX; x < sw - marginX; x++) {
    let runStart = -1;
    let lastInk = -1;
    for (let y = marginY; y < sh - marginY; y++) {
      if (ink[y * sw + x]) {
        if (runStart < 0) runStart = y;
        lastInk = y;
      } else if (runStart >= 0 && y - lastInk > maxGap) {
        if (lastInk - runStart + 1 >= minVRun) {
          for (let ry = runStart; ry <= lastInk; ry++) ruleMask[ry * sw + x] = 1;
        }
        runStart = -1;
      }
    }
    if (runStart >= 0 && lastInk - runStart + 1 >= minVRun) {
      for (let ry = runStart; ry <= lastInk; ry++) ruleMask[ry * sw + x] = 1;
    }
  }

  const cx = sw * 0.5;
  const cy = sh * 0.5;
  const xs = new Float32Array(inkCount);
  const ys = new Float32Array(inkCount);
  const ws = new Float32Array(inkCount);
  let ptCount = 0;

  for (let y = marginY; y < sh - marginY; y++) {
    const off = y * sw;
    for (let x = marginX; x < sw - marginX; x++) {
      const idx = off + x;
      if (ink[idx] && !ruleMask[idx]) {
        xs[ptCount] = x - cx;
        ys[ptCount] = y - cy;
        ws[ptCount] = Math.min(1, (inkThr - fl[idx]) / 80);
        ptCount++;
      }
    }
  }
  if (ptCount < 40) {
    return { axis: "horizontal", ratio: 1, horizontalEnergy: 0, verticalEnergy: 0 };
  }

  const diag = Math.ceil(Math.hypot(sw, sh));
  const hist = new Float32Array(diag + 2);
  const offset = diag * 0.5;

  const scoreAngle = (deg: number): number => {
    hist.fill(0);
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    for (let i = 0; i < ptCount; i++) {
      const bin = Math.round(ys[i] * cos - xs[i] * sin + offset);
      if (bin >= 0 && bin < hist.length) hist[bin] += ws[i];
    }
    let energy = 0;
    for (let i = 1; i < hist.length; i++) {
      const diff = hist[i] - hist[i - 1];
      energy += diff * diff;
    }
    return energy;
  };

  let horizontalEnergy = 0;
  for (const deg of [-6, 0, 6]) {
    const e = scoreAngle(deg);
    if (e > horizontalEnergy) horizontalEnergy = e;
  }
  let verticalEnergy = 0;
  for (const deg of [84, 90, 96]) {
    const e = scoreAngle(deg);
    if (e > verticalEnergy) verticalEnergy = e;
  }

  const ratio = horizontalEnergy > 0 ? verticalEnergy / horizontalEnergy : verticalEnergy > 0 ? Infinity : 1;
  const axis: TextAxis = verticalEnergy > horizontalEnergy * 1.15 ? "vertical" : "horizontal";
  return { axis, ratio, horizontalEnergy, verticalEnergy };
}

/** Extracts up to `maxBoxes` high-ink horizontal candidate text-line strips from a flattened grayscale page
 *  for fast CTC orientation probing, splitting merged dense line blocks along local projection valleys
 *  and falling back to skew-aligned band extraction when moderately skewed lines bridge horizontally. */
export function extractOrientationProbeBoxes(
  gray: ArrayLike<number>,
  w: number,
  h: number,
  maxBoxes = 3
): Box[] {
  if (w < 40 || h < 24 || maxBoxes <= 0) return [];
  const maxDim = Math.max(w, h);
  const scale = maxDim > 480 ? 480 / maxDim : 1;
  const sw = scale < 1 ? Math.max(24, Math.round(w * scale)) : w;
  const sh = scale < 1 ? Math.max(16, Math.round(h * scale)) : h;
  const small: ArrayLike<number> = scale < 1 ? downsampleGray(gray, w, h, sw, sh) : gray;

  const sn = sw * sh;
  const marginX = Math.floor(sw * 0.03);
  const marginY = Math.floor(sh * 0.03);
  const minBandH = Math.max(3, Math.floor(sh * 0.006));
  const maxBandH = Math.max(minBandH + 4, Math.floor(sh * 0.22));
  const maxSplitTriggerH = Math.max(minBandH * 2 + 2, Math.floor(sh * 0.08));
  const minInk = Math.max(12, minBandH * 4);
  const invX = w / sw;
  const invY = h / sh;

  const extractBandsFromSmall = (
    buf: ArrayLike<number>
  ): Array<{ bx0: number; by0: number; bx1: number; by1: number; score: number }> => {
    let lumSum = 0;
    for (let i = 0; i < sn; i++) lumSum += buf[i];
    const meanLum = lumSum / Math.max(1, sn);
    const inkThr = Math.min(210, Math.max(120, meanLum - 20));

    const ink = new Uint8Array(sn);
    const rowProf = new Float32Array(sh);
    for (let y = marginY; y < sh - marginY; y++) {
      const off = y * sw;
      let s = 0;
      for (let x = marginX; x < sw - marginX; x++) {
        if (buf[off + x] < inkThr) {
          ink[off + x] = 1;
          s++;
        }
      }
      rowProf[y] = s;
    }

    // 3-tap triangular smoothing [1, 2, 1]/4 preserves tight inter-line valleys on dense cards
    const sm = new Float32Array(sh);
    let maxProf = 0;
    for (let y = 0; y < sh; y++) {
      const prev = y > 0 ? rowProf[y - 1] : rowProf[y];
      const next = y + 1 < sh ? rowProf[y + 1] : rowProf[y];
      const v = (prev + 2 * rowProf[y] + next) * 0.25;
      sm[y] = v;
      if (v > maxProf) maxProf = v;
    }
    if (maxProf < 4) return [];

    const thrP = Math.max(2, 0.06 * maxProf);
    const rawBands: Array<[number, number]> = [];
    let start = -1;
    for (let y = 0; y <= sh; y++) {
      const on = y < sh && sm[y] > thrP;
      if (on && start < 0) {
        start = y;
      } else if (!on && start >= 0) {
        rawBands.push([start, y]);
        start = -1;
      }
    }

    // Recursively split merged dense line blocks along local projection valleys
    const splitBands: Array<[number, number]> = [];
    const splitIfMerged = (y0: number, y1: number, depth: number) => {
      const bh = y1 - y0;
      if (bh < minBandH) return;
      if ((bh <= maxSplitTriggerH && bh <= maxBandH) || depth >= 6 || bh < minBandH * 2 + 1) {
        splitBands.push([y0, y1]);
        return;
      }
      let peak = 0;
      for (let y = y0; y < y1; y++) {
        if (rowProf[y] > peak) peak = rowProf[y];
      }
      let bestY = -1;
      let bestVal = Infinity;
      const searchStart = y0 + minBandH;
      const searchEnd = y1 - minBandH;
      for (let y = searchStart; y <= searchEnd; y++) {
        const v = sm[y];
        if (v < bestVal) {
          bestVal = v;
          bestY = y;
        }
      }
      if (bestY > y0 && bestY < y1 && peak > 0 && bestVal <= 0.78 * peak) {
        splitIfMerged(y0, bestY, depth + 1);
        splitIfMerged(bestY + 1, y1, depth + 1);
      } else {
        splitBands.push([y0, y1]);
      }
    };

    for (const [b0, b1] of rawBands) {
      splitIfMerged(b0, b1, 0);
    }

    const out: Array<{ bx0: number; by0: number; bx1: number; by1: number; score: number }> = [];
    for (const [b0, b1] of splitBands) {
      const bh = b1 - b0;
      if (bh < minBandH || bh > maxBandH) continue;
      let x0 = sw;
      let x1 = -1;
      let inkSum = 0;
      for (let yy = b0; yy < b1; yy++) {
        const off = yy * sw;
        for (let x = marginX; x < sw - marginX; x++) {
          if (ink[off + x]) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            inkSum++;
          }
        }
      }
      const bw = x1 - x0 + 1;
      if (x1 >= x0 && bw >= bh * 1.8 && inkSum >= minInk) {
        const density = inkSum / (bw * bh);
        if (density >= 0.03 && density <= 0.65) {
          const px = Math.round(0.25 * bh);
          const py = Math.round(0.15 * bh);
          const bx0 = Math.max(0, x0 - px);
          const by0 = Math.max(0, b0 - py);
          const bx1 = Math.min(sw, x1 + 1 + px);
          const by1 = Math.min(sh, b1 + py);
          const score = inkSum * Math.min(1, bw / (sw * 0.4));
          out.push({ bx0, by0, bx1, by1, score });
        }
      }
    }
    return out;
  };

  const toFullBox = (bx0: number, by0: number, bx1: number, by1: number): Box | null => {
    const fx0 = Math.max(0, Math.floor(bx0 * invX));
    const fy0 = Math.max(0, Math.floor(by0 * invY));
    const fx1 = Math.min(w, Math.ceil(bx1 * invX));
    const fy1 = Math.min(h, Math.ceil(by1 * invY));
    const fw = fx1 - fx0;
    const fh = fy1 - fy0;
    if (fw < 16 || fh < 8 || fw < fh * 1.8) return null;
    return [fx0, fy0, fw, fh];
  };

  const candidates: { box: Box; score: number }[] = [];
  for (const b of extractBandsFromSmall(small)) {
    const box = toFullBox(b.bx0, b.by0, b.bx1, b.by1);
    if (box) candidates.push({ box, score: b.score });
  }

  // Fallback for skewed pages where tilted text rows bridge horizontal inter-line gaps
  if (candidates.length < Math.min(2, maxBoxes)) {
    const skew = estimateSkewAngle(small, sw, sh, 12);
    if (Math.abs(skew) >= 1.0) {
      const deskewed = rotateGray(small, sw, sh, -skew, 250);
      const rad = (skew * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const absSin = Math.abs(sin);
      const cx = (sw - 1) * 0.5;
      const cy = (sh - 1) * 0.5;
      for (const b of extractBandsFromSmall(deskewed)) {
        const bw = b.bx1 - b.bx0;
        const bh = b.by1 - b.by0;
        const bcx = (b.bx0 + b.bx1) * 0.5;
        const bcy = (b.by0 + b.by1) * 0.5;
        // Map band center from deskewed (-skew) back to original (+skew) coordinates
        const dx = bcx - cx;
        const dy = bcy - cy;
        const ocx = dx * cos - dy * sin + cx;
        const ocy = dx * sin + dy * cos + cy;
        // Keep a central horizontal segment tight enough to stay above 1.8 aspect ratio despite skew
        const segW = Math.min(bw, Math.max(bh * 3.5, Math.round(bh * 5)));
        const segH = bh + segW * absSin;
        const ox0 = Math.max(0, ocx - segW * 0.5);
        const oy0 = Math.max(0, ocy - segH * 0.5);
        const ox1 = Math.min(sw, ocx + segW * 0.5);
        const oy1 = Math.min(sh, ocy + segH * 0.5);
        const box = toFullBox(ox0, oy0, ox1, oy1);
        if (box) candidates.push({ box, score: b.score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, maxBoxes).map((c) => c.box);
}

const MIN_VERTICAL_PROBE_CONF = 0.08;

/** Margin-guarded coarse orientation selector from paired greedy CTC probe scores.
 *  - For `axis === "horizontal"`, compares 0° (probesA) vs 180° (probesB) and requires a clear
 *    confidence margin (`>= 0.12`) and absolute floor (`>= 0.45`) before flipping upside down.
 *  - For `axis === "vertical"`, compares 90° CW (probesA) vs 270° CW (probesB) against a minimum
 *    confidence floor (`>= 0.08`) and optional 0° upright baseline (`probesZero`), falling back
 *    to 0° when probes are empty, low-confidence, or fail to beat the 0° baseline. */
export function selectCoarseOrientation(
  axis: TextAxis,
  probesA: readonly OrientationProbeScore[],
  probesB: readonly OrientationProbeScore[],
  probesZero?: readonly OrientationProbeScore[]
): PageRotation {
  const summarize = (probes: readonly OrientationProbeScore[]) => {
    if (probes.length === 0) return { mean: 0, nonEmpty: 0 };
    let sum = 0;
    let nonEmpty = 0;
    for (const p of probes) {
      const trimmed = p.text.trim();
      if (trimmed.length > 0 && Number.isFinite(p.conf)) {
        sum += Math.max(0, Math.min(1, p.conf));
        if (trimmed.length >= 2) nonEmpty++;
      }
    }
    return { mean: sum / probes.length, nonEmpty };
  };

  const a = summarize(probesA);
  const b = summarize(probesB);

  if (axis === "horizontal") {
    if (b.nonEmpty > 0 && b.mean >= 0.45 && b.mean - a.mean >= 0.12) {
      return 180;
    }
    return 0;
  }

  // Vertical text lines: choose between 90° CW (A) and 270° CW (B), gated by confidence floor & 0° fallback
  let candidateRot: PageRotation = 0;
  let candidate = { mean: 0, nonEmpty: 0 };
  if (b.nonEmpty > 0 && b.mean - a.mean >= 0.08) {
    candidateRot = 270;
    candidate = b;
  } else if (a.nonEmpty > 0 && a.mean - b.mean >= 0.08) {
    candidateRot = 90;
    candidate = a;
  } else if (b.nonEmpty > 0 && b.mean > a.mean) {
    candidateRot = 270;
    candidate = b;
  } else if (a.nonEmpty > 0) {
    candidateRot = 90;
    candidate = a;
  } else {
    return 0;
  }

  if (candidate.nonEmpty === 0 || candidate.mean < MIN_VERTICAL_PROBE_CONF) {
    return 0;
  }

  if (probesZero && probesZero.length > 0) {
    const z = summarize(probesZero);
    if (z.nonEmpty > 0 && candidate.mean < z.mean + 0.08) {
      return 0;
    }
  }

  return candidateRot;
}

