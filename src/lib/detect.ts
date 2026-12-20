/* Pure typed-array page analysis for on-device OCR: shadow flattening, red-margin suppression,
   tall-box splitting, notebook row merging, DB-detector post-processing, and crop resampling. */

export type Box = [number, number, number, number]; // x, y, w, h

function boxMean(a: ArrayLike<number>, w: number, h: number, r: number): Float32Array {
  const W = w + 1;
  const I = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += a[y * w + x];
      I[(y + 1) * W + x + 1] = I[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = (I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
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
): Float32Array {
  const n = w * h;
  const gray = new Float32Array(n);
  let redCount = 0;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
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
): { fl: Float32Array; bg: Float32Array } {
  const n = w * h;
  const rCoarse = Math.max(12, Math.round(Math.max(w, h) / 40));
  const m1 = boxMean(gray, w, h, rCoarse);
  const up1 = new Float32Array(n);
  for (let i = 0; i < n; i++) up1[i] = Math.max(gray[i], m1[i]);
  const bgCoarse = boxMean(up1, w, h, rCoarse);

  if (!enhanced) {
    const fl = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      fl[i] = Math.max(0, Math.min(255, (gray[i] / Math.max(20, bgCoarse[i])) * 250));
    }
    return { fl, bg: bgCoarse };
  }

  // Fine-scale local background tracks guilloche patterns, tinted boxes, and dotted form lines
  const rFine = Math.max(6, Math.min(rCoarse, Math.round(Math.max(w, h) / 140)));
  const mFine = boxMean(gray, w, h, rFine);
  const upFine = new Float32Array(n);
  for (let i = 0; i < n; i++) upFine[i] = Math.max(gray[i], mFine[i]);
  const bgFine = boxMean(upFine, w, h, rFine);

  const bg = new Float32Array(n);
  const fl = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Use the tighter local background when it is below coarse (suppresses tinted security regions),
    // blended smoothly so dense dark ink blocks never pull the background down excessively.
    const localBg = Math.min(bgCoarse[i], bgFine[i]);
    const estBg = 0.55 * bgCoarse[i] + 0.45 * localBg;
    bg[i] = estBg;
    let v = (gray[i] / Math.max(20, estBg)) * 250;
    // Soft-shoulder background lift: suppresses faint watermarks/dotted lines (218..248) toward paper (250)
    // while keeping faint blue/black ballpoint handwriting (<= 218) completely intact.
    if (v > 218 && v < 250) {
      const t = (v - 218) / 32;
      v = 218 + 32 * (t + 0.45 * t * (1 - t));
    }
    fl[i] = Math.max(0, Math.min(255, v));
  }

  // Lightweight isolated-speckle filter: only removes 1px extreme outlier dust/grain
  if (w >= 3 && h >= 3) {
    const cleaned = new Float32Array(fl);
    for (let y = 1; y < h - 1; y++) {
      const off = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = off + x;
        const c = fl[idx];
        const n4 = (fl[idx - 1] + fl[idx + 1] + fl[idx - w] + fl[idx + w]) * 0.25;
        const min4 = Math.min(fl[idx - 1], fl[idx + 1], fl[idx - w], fl[idx + w]);
        // Only suppress a dark 1px dot completely surrounded by near-paper pixels
        if (min4 > 225 && n4 - c > 45) {
          cleaned[idx] = n4;
        }
      }
    }
    return { fl: cleaned, bg };
  }

  return { fl, bg };
}

/** Estimates page skew angle in degrees within [-maxAngleDeg, +maxAngleDeg] using coarse-to-fine
 *  horizontal projection gradient-energy maximization. Positive angle means text slopes downward
 *  to the right (clockwise), so rotating by `-angle` deskews the page. */
export function estimateSkewAngle(
  gray: ArrayLike<number>,
  w: number,
  h: number,
  maxAngleDeg = 10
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

  if (Math.abs(bestAngle) < 0.4 || bestScore < zeroScore * 1.05) {
    return 0;
  }
  return Math.round(bestAngle * 10) / 10;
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

/** Area-averaging resize of a region of a grayscale image to W x H (values 0..1). */
export function resizeRegion(
  src: ArrayLike<number>, sw: number, sh: number,
  bx: number, by: number, bw: number, bh: number,
  W: number, H: number, fill = 250
): Float32Array {
  const out = new Float32Array(W * H);
  const sx = bw / W, sy = bh / H;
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
          const val = x >= 0 && y >= 0 && x < sw && y < sh ? src[y * sw + x] : fill;
          s += val * wx * wy;
          wsum += wx * wy;
        }
      }
      out[v * W + u] = (wsum ? s / wsum : fill) / 255;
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

function mergeBoxes(input: Box[]): Box[] {
  const bx = input.map((b) => [...b] as Box);
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < bx.length; i++) {
      for (let j = i + 1; j < bx.length; j++) {
        const a = bx[i], b = bx[j];
        const oy = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
        const gap = Math.max(a[0], b[0]) - Math.min(a[0] + a[2], b[0] + b[2]);
        if (oy > 0.6 * Math.min(a[3], b[3]) && gap < 0.9 * Math.max(a[3], b[3]) && Math.min(a[3], b[3]) > 0.55 * Math.max(a[3], b[3])) {
          const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]);
          const x1 = Math.max(a[0] + a[2], b[0] + b[2]), y1 = Math.max(a[1] + a[3], b[1] + b[3]);
          bx[i] = [x0, y0, x1 - x0, y1 - y0];
          bx.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
  }
  return bx;
}

/** Splits vertically merged handwritten line boxes at the deepest horizontal ink valley. */
export function splitTallBoxes(boxes: Box[], flGray: ArrayLike<number>, W: number, H: number): Box[] {
  if (boxes.length < 4) return boxes;
  const hs = boxes.map((b) => b[3]).sort((a, b) => a - b);
  const medH = hs[hs.length >> 1];
  const out: Box[] = [];
  const maybeSplit = (b: Box, depth: number) => {
    const [x, y, w, h] = b;
    if (depth >= 2 || h <= 1.65 * medH || w < 1.5 * h) { out.push(b); return; }
    const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(W, Math.ceil(x + w));
    const y0 = Math.max(0, Math.floor(y)), y1 = Math.min(H, Math.ceil(y + h));
    const bh = y1 - y0, bw = x1 - x0;
    if (bh < 24 || bw < 12) { out.push(b); return; }
    const prof = new Float32Array(bh);
    let sum = 0;
    for (let yy = 0; yy < bh; yy++) {
      let s = 0;
      const off = (y0 + yy) * W;
      for (let xx = x0; xx < x1; xx++) s += 255 - flGray[off + xx];
      prof[yy] = s / bw;
      sum += prof[yy];
    }
    const mean = sum / bh;
    const a = Math.floor(bh * 0.28), c = Math.floor(bh * 0.72);
    if (c <= a + 2) { out.push(b); return; }
    let idx = a, best = prof[a];
    for (let yy = a + 1; yy < c; yy++) if (prof[yy] < best) { best = prof[yy]; idx = yy; }
    if (best < 0.65 * mean && idx >= 12 && bh - idx >= 12) {
      maybeSplit([x, y, w, idx + 2], depth + 1);
      maybeSplit([x, y + idx - 2, w, h - idx + 2], depth + 1);
    } else {
      out.push(b);
    }
  };
  for (const b of boxes) maybeSplit(b, 0);
  return out;
}

/** Groups detector boxes into handwritten text rows without jumping across page gutters. */
export function mergeRows(boxes: Box[], gapH = 2.2, ov = 0.4, dcy = 0.6, maxHeightRatio = 1.8): Box[] {
  const rows: Box[][] = [];
  for (const b of [...boxes].sort((a, c) => a[0] - c[0])) {
    let placed = false;
    const sorted = [...rows].sort((r1, r2) => {
      const l1 = r1[r1.length - 1], l2 = r2[r2.length - 1];
      return Math.abs((l1[1] + l1[3] / 2) - (b[1] + b[3] / 2)) - Math.abs((l2[1] + l2[3] / 2) - (b[1] + b[3] / 2));
    });
    for (const r of sorted) {
      const l = r[r.length - 1];
      const minH = Math.min(l[3], b[3]);
      const maxH = Math.max(l[3], b[3]);
      const oy = Math.min(l[1] + l[3], b[1] + b[3]) - Math.max(l[1], b[1]);
      const same =
        minH > 0 &&
        maxH / minH <= maxHeightRatio &&
        oy > ov * minH &&
        Math.abs((l[1] + l[3] / 2) - (b[1] + b[3] / 2)) < dcy * maxH &&
        b[0] - (l[0] + l[2]) < gapH * maxH;
      if (same) { r.push([...b] as Box); placed = true; break; }
    }
    if (!placed) rows.push([[...b] as Box]);
  }
  const out: Box[] = rows.map((r) => {
    const x0 = Math.min(...r.map((b) => b[0])), y0 = Math.min(...r.map((b) => b[1]));
    const x1 = Math.max(...r.map((b) => b[0] + b[2])), y1 = Math.max(...r.map((b) => b[1] + b[3]));
    return [x0, y0, x1 - x0, y1 - y0];
  });
  out.sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2));
  return out;
}

function rowReadingOrder(boxes: Box[]): Box[] {
  const bx = [...boxes].sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2));
  const rows: { cy: number; h: number; items: Box[] }[] = [];
  for (const b of bx) {
    const cy = b[1] + b[3] / 2,
      last = rows[rows.length - 1];
    if (last && Math.abs(cy - last.cy) < 0.5 * Math.max(b[3], last.h)) {
      last.items.push(b);
    } else {
      rows.push({ cy, h: b[3], items: [b] });
    }
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a[0] - b[0]));
}

function countDistinctRows(boxes: Box[]): number {
  if (!boxes.length) return 0;
  const sorted = [...boxes].sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2));
  let count = 1;
  let lastCy = sorted[0][1] + sorted[0][3] / 2;
  let lastH = sorted[0][3];
  for (let i = 1; i < sorted.length; i++) {
    const cy = sorted[i][1] + sorted[i][3] / 2;
    if (Math.abs(cy - lastCy) >= 0.5 * Math.max(sorted[i][3], lastH)) {
      count++;
      lastCy = cy;
      lastH = sorted[i][3];
    }
  }
  return count;
}

/** Recursive XY-cut / column-aware reading order:
 *  1. Splits left-to-right across a clear full-height vertical column gutter ONLY when both sides
 *     have >= 2 stacked rows (so single-row `Label   Value` pairs remain ordered left-to-right
 *     while true multi-column blocks read column-by-column).
 *  2. If no full-height vertical gutter exists (e.g. a full-width header/footer spans across columns),
 *     splits top-to-bottom across the largest horizontal whitespace gap and recurses. */
export function readingOrder(boxes: Box[]): Box[] {
  if (boxes.length <= 2) return rowReadingOrder(boxes);
  const hs = boxes.map((b) => b[3]).sort((a, b) => a - b);
  const medH = hs[hs.length >> 1] || 16;

  const xyCut = (region: Box[], depth: number): Box[] => {
    if (region.length <= 2 || depth >= 6) return rowReadingOrder(region);

    // 1. Try vertical column cut first (only if both sides have >= 2 rows and a clear column gutter)
    const byX = [...region].sort((a, b) => a[0] - b[0]);
    let maxRight = byX[0][0] + byX[0][2];
    let bestXGap = 0;
    let bestXIdx = -1;
    const minGutter = Math.max(28, medH * 2.0);
    for (let i = 1; i < byX.length; i++) {
      const gap = byX[i][0] - maxRight;
      if (gap > bestXGap && gap >= minGutter) {
        const leftPart = byX.slice(0, i);
        const rightPart = byX.slice(i);
        if (countDistinctRows(leftPart) >= 2 && countDistinctRows(rightPart) >= 2) {
          bestXGap = gap;
          bestXIdx = i;
        }
      }
      const right = byX[i][0] + byX[i][2];
      if (right > maxRight) maxRight = right;
    }
    if (bestXIdx > 0) {
      return [
        ...xyCut(byX.slice(0, bestXIdx), depth + 1),
        ...xyCut(byX.slice(bestXIdx), depth + 1),
      ];
    }

    // 2. Try horizontal band cut (separates full-width headers/footers from multi-column bodies)
    const byY = [...region].sort((a, b) => a[1] - b[1]);
    let maxBottom = byY[0][1] + byY[0][3];
    let bestYGap = 0;
    let bestYIdx = -1;
    for (let i = 1; i < byY.length; i++) {
      const gap = byY[i][1] - maxBottom;
      if (gap > bestYGap) {
        bestYGap = gap;
        bestYIdx = i;
      }
      const bot = byY[i][1] + byY[i][3];
      if (bot > maxBottom) maxBottom = bot;
    }
    if (bestYIdx > 0 && bestYGap >= Math.max(6, medH * 0.4)) {
      return [
        ...xyCut(byY.slice(0, bestYIdx), depth + 1),
        ...xyCut(byY.slice(bestYIdx), depth + 1),
      ];
    }

    return rowReadingOrder(region);
  };

  return xyCut(boxes, 0);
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
    if (bw < 3 || bh < 3 || area < 12 || sum / area < DB.boxThresh) continue;
    const dd = (area * DB.unclip) / (2 * (bw + bh));
    const ax0 = Math.max(0, Math.floor((x0 - dd) / sx)), ay0 = Math.max(0, Math.floor((y0 - dd) / sy));
    const ax1 = Math.min(W, Math.ceil((x0 + bw + dd) / sx)), ay1 = Math.min(H, Math.ceil((y0 + bh + dd) / sy));
    if (ax1 - ax0 >= 6 && ay1 - ay0 >= 6) boxes.push([ax0, ay0, ax1 - ax0, ay1 - ay0]);
  }
  return readingOrder(mergeBoxes(boxes));
}
