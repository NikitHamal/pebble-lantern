/* Shared soft-valley horizontal projection splitter used by both prose layout
   (detect.ts) and table cell line extraction (table.ts). Kept dependency-free
   so table helpers do not pull detect.ts into the main entry bundle. */

export type Box = [number, number, number, number]; // x, y, w, h

export interface SoftValleySplitOptions {
  /** Maximum height (px) above which a box is considered a candidate for splitting. */
  maxLineHeight: number;
  /** Minimum height (px) required for each resulting split half. Default: 12. */
  minBandHeight?: number;
  /** Maximum recursion depth. Default: 5. */
  maxDepth?: number;
  /** Valley smoothed ink must be below `valleyRatio * mean` and `valleyRatio * min(peakAbove, peakBelow)`. Default: 0.65. */
  valleyRatio?: number;
  /** Vertical overlap (px) added on each side of a split cut. Default: 2. */
  overlapPx?: number;
  /** Minimum width (px) required to attempt splitting. Default: 8. */
  minWidth?: number;
  /** Optional paper luminance override for background subtraction. */
  paperLum?: number;
}

/** Recursively splits a tall box at its deepest smoothed horizontal ink valley. */
export function splitBoxBySoftValley(
  box: Box,
  gray: ArrayLike<number>,
  W: number,
  H: number,
  options: SoftValleySplitOptions
): Box[] {
  const minBandH = options.minBandHeight ?? 12;
  const maxDepth = options.maxDepth ?? 5;
  const valleyRatio = options.valleyRatio ?? 0.65;
  const overlapPx = options.overlapPx ?? 2;
  const minWidth = options.minWidth ?? 8;

  const out: Box[] = [];

  const maybeSplit = (b: Box, depth: number, maxLineH: number) => {
    const [x, y, w, h] = b;
    if (depth >= maxDepth || h <= maxLineH || h < 2 * minBandH || w < minWidth) {
      out.push(b);
      return;
    }

    const x0 = Math.max(0, Math.floor(x));
    const x1 = Math.min(W, Math.ceil(x + w));
    const y0 = Math.max(0, Math.floor(y));
    const y1 = Math.min(H, Math.ceil(y + h));
    const bh = y1 - y0;
    const bw = x1 - x0;
    if (bh < 2 * minBandH || bw < minWidth) {
      out.push(b);
      return;
    }

    // Estimate local paper luminance so dim scans and flattened pages both yield ~0 ink in gaps
    let bgLum = options.paperLum ?? 0;
    if (options.paperLum === undefined) {
      let maxLum = 0;
      for (let yy = 0; yy < bh; yy++) {
        const off = (y0 + yy) * W;
        for (let xx = x0; xx < x1; xx++) {
          const v = gray[off + xx];
          if (v > maxLum) maxLum = v;
        }
      }
      bgLum = maxLum > 180 ? maxLum : 180;
    }

    // Compute raw horizontal ink projection, ignoring minor paper/halo luminance jitter (<= 8)
    const raw = new Float32Array(bh);
    for (let yy = 0; yy < bh; yy++) {
      let s = 0;
      const off = (y0 + yy) * W;
      for (let xx = x0; xx < x1; xx++) {
        const ink = bgLum - gray[off + xx];
        if (ink > 8) s += ink;
      }
      raw[yy] = s / bw;
    }

    // 3-tap [0.25, 0.5, 0.25] smoothing to suppress 1px noise while preserving tight inter-line valleys
    const smooth = new Float32Array(bh);
    let sum = 0;
    let maxSmooth = 0;
    smooth[0] = (2 * raw[0] + raw[1]) / 3;
    sum += smooth[0];
    if (smooth[0] > maxSmooth) maxSmooth = smooth[0];
    for (let yy = 1; yy < bh - 1; yy++) {
      const v = 0.25 * raw[yy - 1] + 0.5 * raw[yy] + 0.25 * raw[yy + 1];
      smooth[yy] = v;
      sum += v;
      if (v > maxSmooth) maxSmooth = v;
    }
    smooth[bh - 1] = (raw[bh - 2] + 2 * raw[bh - 1]) / 3;
    sum += smooth[bh - 1];
    if (smooth[bh - 1] > maxSmooth) maxSmooth = smooth[bh - 1];

    const mean = sum / bh;
    if (mean <= 0.5 || maxSmooth <= 4) {
      out.push(b);
      return;
    }

    const lo = Math.max(minBandH, Math.floor(bh * 0.15));
    const hi = Math.min(bh - minBandH, Math.ceil(bh * 0.85));
    if (hi <= lo) {
      out.push(b);
      return;
    }

    // Prefix and suffix peak ink ensure both halves contain real text (not empty padding or faint diacritic edges)
    const prefMax = new Float32Array(bh);
    prefMax[0] = smooth[0];
    for (let yy = 1; yy < bh; yy++) {
      prefMax[yy] = smooth[yy] > prefMax[yy - 1] ? smooth[yy] : prefMax[yy - 1];
    }
    const suffMax = new Float32Array(bh);
    suffMax[bh - 1] = smooth[bh - 1];
    for (let yy = bh - 2; yy >= 0; yy--) {
      suffMax[yy] = smooth[yy] > suffMax[yy + 1] ? smooth[yy] : suffMax[yy + 1];
    }

    const minRequiredPeak = Math.max(4, 0.15 * maxSmooth);
    let minVal = Infinity;
    for (let yy = lo; yy <= hi; yy++) {
      const peakAbove = prefMax[yy - 1];
      const peakBelow = suffMax[yy + 1];
      const minPeak = peakAbove < peakBelow ? peakAbove : peakBelow;
      if (minPeak < minRequiredPeak) continue;
      const v = smooth[yy];
      if (v < valleyRatio * mean && v < valleyRatio * minPeak && v < minVal) {
        minVal = v;
      }
    }

    if (!Number.isFinite(minVal)) {
      out.push(b);
      return;
    }

    // Group near-tied deepest valley rows into contiguous runs and pick the midpoint closest to bh / 2
    const tol = Math.max(0.5, 0.05 * mean);
    const midTarget = bh * 0.5;
    let bestIdx = -1;
    let bestDist = Infinity;
    let runStart = -1;

    const commitRun = (start: number, end: number) => {
      const mid = (start + end) >> 1;
      const dist = Math.abs(mid - midTarget);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = mid;
      }
    };

    for (let yy = lo; yy <= hi; yy++) {
      const peakAbove = prefMax[yy - 1];
      const peakBelow = suffMax[yy + 1];
      const minPeak = peakAbove < peakBelow ? peakAbove : peakBelow;
      const v = smooth[yy];
      const qualifies =
        minPeak >= minRequiredPeak && v < valleyRatio * mean && v < valleyRatio * minPeak && v <= minVal + tol;
      if (qualifies) {
        if (runStart < 0) runStart = yy;
      } else if (runStart >= 0) {
        commitRun(runStart, yy - 1);
        runStart = -1;
      }
    }
    if (runStart >= 0) commitRun(runStart, hi);

    if (bestIdx < minBandH || bh - bestIdx < minBandH) {
      out.push(b);
      return;
    }

    const cutY = y0 + bestIdx - y;
    const topH = Math.min(h, cutY + overlapPx);
    const botY = Math.max(y, y + cutY - overlapPx);
    const botH = y + h - botY;
    if (topH >= h || botH >= h || topH < minBandH || botH < minBandH) {
      out.push(b);
      return;
    }

    const smallerH = topH < botH ? topH : botH;
    const nextMaxLineH = Math.min(maxLineH, 1.65 * smallerH);
    maybeSplit([x, y, w, topH], depth + 1, nextMaxLineH);
    maybeSplit([x, botY, w, botH], depth + 1, nextMaxLineH);
  };

  maybeSplit(box, 0, options.maxLineHeight);
  return out;
}
