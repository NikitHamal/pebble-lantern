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
    const tol = Math.max(0.5, 0.05 * mean);
    const midTarget = bh * 0.5;

    // Reject candidate cuts caused by intra-line Devanagari anatomy:
    // (1) a narrow top-bar (shirorekha) peak with continuous vertical stems crossing the valley, or
    // (2) asymmetric halves that do not show two distinct full-line ink bodies.
    const isValidInterLineValley = (cut: number): boolean => {
      if (cut < minBandH || bh - cut < minBandH) return false;

      const peakAbove = prefMax[cut - 1];
      const peakBelow = suffMax[cut + 1];

      let aboveSum = 0;
      let peakAboveRow = 0;
      let peakAboveVal = -1;
      for (let yy = 0; yy < cut; yy++) {
        const v = smooth[yy];
        aboveSum += v;
        if (v > peakAboveVal) {
          peakAboveVal = v;
          peakAboveRow = yy;
        }
      }
      const aboveMean = aboveSum / cut;
      const aboveCoreThr = Math.max(4, Math.min(0.35 * peakAbove, 0.6 * aboveMean));
      let aboveCoreRows = 0;
      for (let yy = 0; yy < cut; yy++) {
        if (smooth[yy] >= aboveCoreThr) aboveCoreRows++;
      }

      let belowSum = 0;
      const belowLen = bh - cut - 1;
      for (let yy = cut + 1; yy < bh; yy++) {
        belowSum += smooth[yy];
      }
      const belowMean = belowLen > 0 ? belowSum / belowLen : 0;
      const belowCoreThr = Math.max(4, Math.min(0.35 * peakBelow, 0.6 * belowMean));
      let belowCoreRows = 0;
      for (let yy = cut + 1; yy < bh; yy++) {
        if (smooth[yy] >= belowCoreThr) belowCoreRows++;
      }

      const minCore = aboveCoreRows < belowCoreRows ? aboveCoreRows : belowCoreRows;
      const maxCore = aboveCoreRows > belowCoreRows ? aboveCoreRows : belowCoreRows;
      const minRequiredCore = Math.max(6, Math.round(minBandH * 0.65));
      if (minCore < minRequiredCore || maxCore === 0 || minCore / maxCore < 0.32) {
        return false;
      }

      // Narrow top-bar (shirorekha) guard: when the upper peak is vertically thin relative to
      // the box and lower body, check for multiple continuous vertical stems crossing the valley.
      const maxTopBarRows = Math.max(12, Math.round(bh * 0.22));
      if (
        aboveCoreRows <= maxTopBarRows &&
        aboveCoreRows < belowCoreRows * 0.55 &&
        peakAbove >= 0.7 * peakBelow
      ) {
        const stemHalfWin = Math.max(2, Math.min(5, Math.round(bh * 0.05)));
        const sy0 = Math.max(0, cut - stemHalfWin);
        const sy1 = Math.min(bh - 1, cut + stemHalfWin);
        const spanRows = sy1 - sy0 + 1;
        const minContinuousRows = Math.max(2, Math.ceil(spanRows * 0.85));
        const stemInkCutoff = 16;

        let inkedWidth = 0;
        const peakRowOff = (y0 + peakAboveRow) * W;
        for (let xx = x0; xx < x1; xx++) {
          if (bgLum - gray[peakRowOff + xx] > stemInkCutoff) inkedWidth++;
        }

        let stemCols = 0;
        let stemRuns = 0;
        let inStem = false;
        for (let xx = x0; xx < x1; xx++) {
          let darkRows = 0;
          for (let yy = sy0; yy <= sy1; yy++) {
            if (bgLum - gray[(y0 + yy) * W + xx] > stemInkCutoff) darkRows++;
          }
          if (darkRows >= minContinuousRows) {
            stemCols++;
            if (!inStem) {
              stemRuns++;
              inStem = true;
            }
          } else {
            inStem = false;
          }
        }

        if (stemRuns >= 3 || (stemRuns >= 2 && inkedWidth > 0 && stemCols >= Math.max(4, inkedWidth * 0.08))) {
          return false;
        }
      }

      return true;
    };

    // Collect contiguous qualifying valley intervals and keep only those passing the valley guard.
    const validCandidates: { mid: number; val: number }[] = [];
    const evaluateInterval = (start: number, end: number) => {
      let localMin = Infinity;
      for (let yy = start; yy <= end; yy++) {
        if (smooth[yy] < localMin) localMin = smooth[yy];
      }
      let bestMid = -1;
      let bestDist = Infinity;
      let subStart = -1;
      const commitSub = (s: number, e: number) => {
        const mid = (s + e) >> 1;
        const dist = Math.abs(mid - midTarget);
        if (dist < bestDist) {
          bestDist = dist;
          bestMid = mid;
        }
      };
      for (let yy = start; yy <= end; yy++) {
        if (smooth[yy] <= localMin + tol) {
          if (subStart < 0) subStart = yy;
        } else if (subStart >= 0) {
          commitSub(subStart, yy - 1);
          subStart = -1;
        }
      }
      if (subStart >= 0) commitSub(subStart, end);

      if (bestMid >= 0 && isValidInterLineValley(bestMid)) {
        validCandidates.push({ mid: bestMid, val: localMin });
      }
    };

    let intervalStart = -1;
    for (let yy = lo; yy <= hi; yy++) {
      const peakAbove = prefMax[yy - 1];
      const peakBelow = suffMax[yy + 1];
      const minPeak = peakAbove < peakBelow ? peakAbove : peakBelow;
      const v = smooth[yy];
      const qualifies = minPeak >= minRequiredPeak && v < valleyRatio * mean && v < valleyRatio * minPeak;
      if (qualifies) {
        if (intervalStart < 0) intervalStart = yy;
      } else if (intervalStart >= 0) {
        evaluateInterval(intervalStart, yy - 1);
        intervalStart = -1;
      }
    }
    if (intervalStart >= 0) evaluateInterval(intervalStart, hi);

    if (!validCandidates.length) {
      out.push(b);
      return;
    }

    let minVal = Infinity;
    for (const c of validCandidates) {
      if (c.val < minVal) minVal = c.val;
    }

    let bestIdx = -1;
    let bestDist = Infinity;
    for (const c of validCandidates) {
      if (c.val <= minVal + tol) {
        const dist = Math.abs(c.mid - midTarget);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = c.mid;
        }
      }
    }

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
