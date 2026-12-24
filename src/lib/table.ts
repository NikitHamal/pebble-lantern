/* Pure typed-array bordered-table detector, merged-cell (colspan/rowspan) resolver,
   and selective gridline eraser.
   Detects rectangular tables (including light-gray borders) via horizontal/vertical
   run-length projection, verifies each internal cell edge with continuous-run checks
   so merged cells are never sliced or erased, and extracts clean line crops inside
   every cell (including multi-line merged cells and tiny punctuation cells). */

import type { Box } from "./detect";
import { splitBoxBySoftValley } from "./softValley";

export interface TableCellBox {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  cellBox: Box;
  cropBoxes: Box[]; // 0 = empty cell, 1 = single-line cell, 2+ = multi-line merged cell
  cropClampedX: boolean[]; // parallel to cropBoxes: true when horizontal padding was clamped by cell bounds
  cropClampedY: boolean[]; // parallel to cropBoxes: true when vertical padding was clamped by cell bounds
}

export interface DetectedTable {
  box: Box; // [x0, y0, w, h]
  rows: number;
  cols: number;
  rowYs: number[];
  colXs: number[];
  cells: TableCellBox[];
}

interface Segment {
  pos: number; // y for horizontal, x for vertical
  start: number;
  end: number;
}

interface VerticalSegment {
  x: number;
  start: number;
  end: number;
}

interface SpanCluster {
  pos: number;
  min: number;
  max: number;
}

interface CachedRowVerticals {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  spans: SpanCluster[];
}

const MIN_VERTICAL_RUN = 12;
const MIN_BORDER_ERASE_HALF = 2;
const MAX_BORDER_ERASE_HALF = 12;

/** Clusters adjacent 1D spans within `tol` pixels into their mean position while preserving [min, max] bounds. */
function clusterSpans(items: SpanCluster[], tol = 6): SpanCluster[] {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => a.pos - b.pos);
  const out: SpanCluster[] = [];
  let sum = sorted[0].pos;
  let cnt = 1;
  let last = sorted[0].pos;
  let curMin = sorted[0].min;
  let curMax = sorted[0].max;
  for (let i = 1; i < sorted.length; i++) {
    const it = sorted[i];
    if (it.pos - last <= tol) {
      sum += it.pos;
      cnt++;
      last = it.pos;
      if (it.min < curMin) curMin = it.min;
      if (it.max > curMax) curMax = it.max;
    } else {
      out.push({ pos: Math.round(sum / cnt), min: curMin, max: curMax });
      sum = it.pos;
      cnt = 1;
      last = it.pos;
      curMin = it.min;
      curMax = it.max;
    }
  }
  out.push({ pos: Math.round(sum / cnt), min: curMin, max: curMax });
  return out;
}

/** Computes an adaptive ink threshold and paper luminance from page luminance percentiles. */
export function computeAdaptiveInkThreshold(gray: ArrayLike<number>): { inkThr: number; paperLum: number } {
  const n = gray.length;
  if (n === 0) return { inkThr: 185, paperLum: 250 };
  const hist = new Int32Array(256);
  for (let i = 0; i < n; i++) {
    const v = gray[i] < 0 ? 0 : gray[i] > 255 ? 255 : gray[i] | 0;
    hist[v]++;
  }
  const percentile = (p: number): number => {
    const target = Math.max(1, Math.floor(n * p));
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i;
    }
    return 255;
  };
  const p50 = percentile(0.5);
  const p85 = percentile(0.85);
  const p90 = percentile(0.9);
  const spread = Math.max(0, p90 - p50);
  const margin = Math.max(22, Math.min(60, Math.round(spread * 1.5)));
  const inkThr = Math.min(230, Math.max(120, p85 - margin));
  return { inkThr, paperLum: Math.max(200, Math.min(255, p85)) };
}

/** Detects long horizontal dark line segments (tolerating faded gaps and ±1px sub-degree tilt). */
function findHorizontalLines(dark: Uint8Array, W: number, H: number, minLen: number): Segment[] {
  const segs: Segment[] = [];
  const maxGap = 6;
  for (let y = 0; y < H; y++) {
    const yPrev = y > 0 ? (y - 1) * W : y * W;
    const off = y * W;
    const yNext = y + 1 < H ? (y + 1) * W : y * W;
    let x = 0;
    while (x < W) {
      while (x < W && !dark[off + x]) x++;
      if (x >= W) break;
      const start = x;
      let gap = 0;
      let lastDark = x;
      let darkCount = 0;
      while (x < W) {
        if (dark[off + x] || dark[yPrev + x] || dark[yNext + x]) {
          lastDark = x;
          darkCount++;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGap) break;
        }
        x++;
      }
      const len = lastDark - start + 1;
      if (len >= minLen && darkCount / len >= 0.72) {
        segs.push({ pos: y, start, end: lastDark });
      }
    }
  }
  return segs;
}

/** Precomputes all vertical dark runs (>= 12 dark pixels, ±1px band, tolerating <= 5px gaps) in one row-major pass. */
function precomputeVerticalSegments(dark: Uint8Array, W: number, H: number): VerticalSegment[] {
  const curRun = new Int32Array(W);
  const curStart = new Int32Array(W);
  const gap = new Uint8Array(W);
  const lastDarkY = new Int32Array(W);
  const segs: VerticalSegment[] = [];
  let activeCount = 0;

  for (let y = 0; y < H; y++) {
    let off = y * W;
    let xStart = 0;
    if (activeCount === 0) {
      const nextDark = dark.indexOf(1, off);
      if (nextDark === -1) break;
      y = (nextDark / W) | 0;
      off = y * W;
      xStart = Math.max(0, nextDark - off - 1);
    }
    for (let x = xStart; x < W; x++) {
      const hit = dark[off + x] || (x > 0 && dark[off + x - 1]) || (x + 1 < W && dark[off + x + 1]);
      if (hit) {
        if (curRun[x] === 0) {
          curStart[x] = y;
          activeCount++;
        }
        curRun[x]++;
        lastDarkY[x] = y;
        gap[x] = 0;
      } else if (curRun[x] > 0) {
        const g = gap[x] + 1;
        if (g > 5) {
          if (curRun[x] >= MIN_VERTICAL_RUN) {
            segs.push({ x, start: curStart[x], end: lastDarkY[x] });
          }
          curRun[x] = 0;
          gap[x] = 0;
          activeCount--;
        } else {
          gap[x] = g;
        }
      }
    }
  }

  if (activeCount > 0) {
    for (let x = 0; x < W; x++) {
      if (curRun[x] >= MIN_VERTICAL_RUN) {
        segs.push({ x, start: curStart[x], end: lastDarkY[x] });
      }
    }
  }

  segs.sort((a, b) => a.x - b.x || a.start - b.start);
  return segs;
}

/** Returns the first index in sorted `vSegs` whose `x >= targetX`. */
function lowerBoundX(vSegs: VerticalSegment[], targetX: number): number {
  let lo = 0;
  let hi = vSegs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (vSegs[mid].x < targetX) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Checks whether any precomputed vertical segment falls in `[x0..x1]`. */
function hasVerticalSegmentInRange(vSegs: VerticalSegment[], x0: number, x1: number): boolean {
  if (x0 > x1 || !vSegs.length) return false;
  const idx = lowerBoundX(vSegs, x0);
  return idx < vSegs.length && vSegs[idx].x <= x1;
}

/** Detects vertical dark lines that bridge from `y0` to `y1` inside [x0..x1] using precomputed segments. */
function findVerticalLinesInBand(
  dark: Uint8Array,
  W: number,
  vSegs: VerticalSegment[],
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  requireEndpoints = false
): SpanCluster[] {
  const bandH = y1 - y0 + 1;
  if (bandH < 14 || !vSegs.length) return [];
  const minRun = Math.max(MIN_VERTICAL_RUN, Math.floor(bandH * (requireEndpoints ? 0.78 : 0.5)));
  const maxGap = 5;
  const xs: number[] = [];
  let lastCheckedX = -1;

  for (let i = lowerBoundX(vSegs, x0); i < vSegs.length; i++) {
    const seg = vSegs[i];
    const x = seg.x;
    if (x > x1) break;
    if (x === lastCheckedX) continue;

    if (requireEndpoints && (seg.start > y0 + 6 || seg.end < y1 - 6)) continue;
    const overlapStart = seg.start > y0 ? seg.start : y0;
    const overlapEnd = seg.end < y1 ? seg.end : y1;
    if (overlapEnd - overlapStart + 1 < minRun) continue;

    lastCheckedX = x;
    const xL = x > 0 ? x - 1 : x;
    const xR = x + 1 < W ? x + 1 : x;
    let bestRun = 0;
    let bestDark = 0;
    let bestStart = y1;
    let bestEnd = y0;
    let curStart = y0;
    let curDark = 0;
    let gap = 0;
    let lastDarkY = y0;
    let active = false;
    for (let y = y0; y <= y1; y++) {
      const row = y * W;
      if (dark[row + x] || dark[row + xL] || dark[row + xR]) {
        if (!active) {
          active = true;
          curStart = y;
          curDark = 0;
        }
        curDark++;
        lastDarkY = y;
        gap = 0;
        const span = lastDarkY - curStart + 1;
        if (span > bestRun) {
          bestRun = span;
          bestDark = curDark;
          bestStart = curStart;
          bestEnd = lastDarkY;
        }
      } else if (active) {
        gap++;
        if (gap > maxGap) {
          active = false;
        }
      }
    }
    if (bestRun >= minRun && bestDark / Math.max(1, bestRun) >= 0.72) {
      if (!requireEndpoints || (bestStart <= y0 + 6 && bestEnd >= y1 - 6)) {
        xs.push(x);
      }
    }
  }
  // Un-dilate the ±1px xL/xR neighborhood check so [min, max] reflects true rule ink width
  return clusterSpans(
    xs.map((x) => ({ pos: x, min: x, max: x })),
    6
  ).map((c) => (c.max - c.min >= 2 ? { pos: c.pos, min: c.min + 1, max: c.max - 1 } : c));
}

/** Checks whether a continuous dark horizontal border exists near `y` across [x0..x1]. */
function hasHorizontalBorder(dark: Uint8Array, W: number, H: number, y: number, x0: number, x1: number): boolean {
  const sx = Math.min(x1, x0 + 3);
  const ex = Math.max(sx, x1 - 3);
  const span = ex - sx + 1;
  if (span < 6) return true;
  const maxGap = 5;
  let bestRun = 0;
  let bestDark = 0;
  for (let dy = -3; dy <= 3; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= H) continue;
    const yPrev = yy > 0 ? (yy - 1) * W : yy * W;
    const off = yy * W;
    const yNext = yy + 1 < H ? (yy + 1) * W : yy * W;
    let active = false;
    let curStart = sx;
    let curDark = 0;
    let gap = 0;
    for (let x = sx; x <= ex; x++) {
      if (dark[off + x] || dark[yPrev + x] || dark[yNext + x]) {
        if (!active) {
          active = true;
          curStart = x;
          curDark = 0;
        }
        curDark++;
        gap = 0;
        const run = x - curStart + 1;
        if (run > bestRun) {
          bestRun = run;
          bestDark = curDark;
        }
      } else if (active) {
        gap++;
        if (gap > maxGap) active = false;
      }
    }
  }
  return bestRun / span >= 0.7 && bestDark / span >= 0.65;
}

/** Checks whether a continuous dark vertical border exists near `x` across [y0..y1]. */
function hasVerticalBorder(dark: Uint8Array, W: number, x: number, y0: number, y1: number): boolean {
  const sy = Math.min(y1, y0 + 2);
  const ey = Math.max(sy, y1 - 2);
  const span = ey - sy + 1;
  if (span < 6) return true;
  const maxGap = 5;
  let bestRun = 0;
  let bestDark = 0;
  for (let dx = -3; dx <= 3; dx++) {
    const xx = x + dx;
    if (xx < 0 || xx >= W) continue;
    const xL = xx > 0 ? xx - 1 : xx;
    const xR = xx + 1 < W ? xx + 1 : xx;
    let active = false;
    let curStart = sy;
    let curDark = 0;
    let gap = 0;
    for (let y = sy; y <= ey; y++) {
      const row = y * W;
      if (dark[row + xx] || dark[row + xL] || dark[row + xR]) {
        if (!active) {
          active = true;
          curStart = y;
          curDark = 0;
        }
        curDark++;
        gap = 0;
        const run = y - curStart + 1;
        if (run > bestRun) {
          bestRun = run;
          bestDark = curDark;
        }
      } else if (active) {
        gap++;
        if (gap > maxGap) active = false;
      }
    }
  }
  return bestRun / span >= 0.7 && bestDark / span >= 0.65;
}

const BASE_CELL_LINE_BAND_H = 34;

export interface CellLineCropOptions {
  /** Adaptive maximum height (px) for a single cell text band before soft-valley splitting. */
  maxLineBandHeight?: number;
  /** Minimum height (px) required for each resulting split half. */
  minBandHeight?: number;
}

function computeDefaultCellMaxBandH(W: number, H: number): number {
  return Math.max(BASE_CELL_LINE_BAND_H, Math.round(Math.max(W, H) * 0.05));
}

/** Extracts 1 or more tight text-line crops inside a cell region on cleanGray. */
export function extractCellLineCrops(
  cleanGray: ArrayLike<number>,
  W: number,
  cx0: number,
  cy0: number,
  cx1: number,
  cy1: number,
  inkThr = 195,
  paperLum?: number,
  options?: CellLineCropOptions
): { cropBoxes: Box[]; cropClampedX: boolean[]; cropClampedY: boolean[] } {
  const cw = cx1 - cx0 + 1;
  const ch = cy1 - cy0 + 1;
  if (cw < 6 || ch < 8) return { cropBoxes: [], cropClampedX: [], cropClampedY: [] };
  const H = Math.floor(cleanGray.length / W);

  // Project ink counts per row to detect stacked lines inside tall / rowspan cells
  const rowCounts = new Int32Array(ch);
  let activeInkThr = inkThr;
  let totalInk = 0;
  let maxRowInk = 0;
  for (let dy = 0; dy < ch; dy++) {
    const off = (cy0 + dy) * W;
    let c = 0;
    for (let x = cx0; x <= cx1; x++) {
      if (cleanGray[off + x] < activeInkThr) c++;
    }
    rowCounts[dy] = c;
    totalInk += c;
    if (c > maxRowInk) maxRowInk = c;
  }
  // When page-wide inkThr misses faint cell ink on tinted/uneven scans, fall back to local cell contrast
  if (totalInk < 4) {
    const hist = new Int32Array(256);
    const cellPixels = cw * ch;
    for (let dy = 0; dy < ch; dy++) {
      const off = (cy0 + dy) * W;
      for (let x = cx0; x <= cx1; x++) {
        const raw = cleanGray[off + x];
        const v = raw < 0 ? 0 : raw > 255 ? 255 : raw | 0;
        hist[v]++;
      }
    }
    const cellPercentile = (p: number): number => {
      const target = Math.max(1, Math.floor(cellPixels * p));
      let acc = 0;
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= target) return i;
      }
      return 255;
    };
    const p50 = cellPercentile(0.5);
    const p75 = cellPercentile(0.75);
    const p90 = cellPercentile(0.9);
    const spread = Math.max(0, p90 - p50);
    const localMargin = Math.max(24, Math.min(55, Math.round(spread * 2.5 + 16)));
    const localThr = Math.min(225, p75 - localMargin);
    if (localThr > activeInkThr) {
      activeInkThr = localThr;
      totalInk = 0;
      maxRowInk = 0;
      for (let dy = 0; dy < ch; dy++) {
        const off = (cy0 + dy) * W;
        let c = 0;
        for (let x = cx0; x <= cx1; x++) {
          if (cleanGray[off + x] < activeInkThr) c++;
        }
        rowCounts[dy] = c;
        totalInk += c;
        if (c > maxRowInk) maxRowInk = c;
      }
    }
  }
  // Allow tiny punctuation cells like '.' or ',' (>= 4 dark pixels)
  if (totalInk < 4) return { cropBoxes: [], cropClampedX: [], cropClampedY: [] };

  // Require a minimum row ink density before resetting a gap run so isolated 1px speckles
  // do not bridge two lines, while falling back to > 0 for ultra-thin punctuation cells.
  const minRowInk = Math.max(2, Math.min(Math.floor(maxRowInk * 0.15), Math.ceil(cw * 0.015)));
  const collectBands = (threshold: number): [number, number][] => {
    const out: [number, number][] = [];
    let inBand = false;
    let bStart = 0;
    let zeroRun = 0;
    for (let dy = 0; dy < ch; dy++) {
      if (rowCounts[dy] >= threshold) {
        if (!inBand) {
          inBand = true;
          bStart = dy;
        }
        zeroRun = 0;
      } else if (inBand) {
        zeroRun++;
        if (zeroRun >= 3) {
          out.push([bStart, dy - zeroRun]);
          inBand = false;
        }
      }
    }
    if (inBand) out.push([bStart, ch - 1 - zeroRun]);
    return out;
  };

  let bands = collectBands(minRowInk);
  if (!bands.length) bands = collectBands(1);
  if (!bands.length) return { cropBoxes: [], cropClampedX: [], cropClampedY: [] };

  // Align stray-fragment merging with the >= 3px gap split threshold (gap <= 2px => b[0] - prev[1] <= 3)
  // so valid 3px gaps (b[0] - prev[1] === 4) stay split, while < 9px diacritic bands are merged into
  // their nearest substantial neighbor below.
  const mergedBands: [number, number][] = [];
  for (const b of bands) {
    if (mergedBands.length && b[0] - mergedBands[mergedBands.length - 1][1] <= 3) {
      mergedBands[mergedBands.length - 1][1] = b[1];
    } else {
      mergedBands.push([b[0], b[1]]);
    }
  }

  // Keep separate line crops whenever at least two bands reach 9px height,
  // merging shorter stray bands into their nearest substantial neighbor band.
  const substantialIndices: number[] = [];
  for (let i = 0; i < mergedBands.length; i++) {
    const [s, e] = mergedBands[i];
    if (e - s + 1 >= 9) substantialIndices.push(i);
  }

  let finalBands: [number, number][];
  if (substantialIndices.length >= 2) {
    const kept: [number, number][] = substantialIndices.map((idx) => [
      mergedBands[idx][0],
      mergedBands[idx][1],
    ]);
    const origSubstantial: [number, number][] = substantialIndices.map((idx) => [
      mergedBands[idx][0],
      mergedBands[idx][1],
    ]);
    for (let i = 0; i < mergedBands.length; i++) {
      const [s, e] = mergedBands[i];
      if (e - s + 1 >= 9) continue;
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let j = 0; j < origSubstantial.length; j++) {
        const [ks, ke] = origSubstantial[j];
        const dist = e < ks ? ks - e : s > ke ? s - ke : 0;
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = j;
        }
      }
      kept[bestIdx][0] = Math.min(kept[bestIdx][0], s);
      kept[bestIdx][1] = Math.max(kept[bestIdx][1], e);
    }
    finalBands = kept;
  } else {
    finalBands = [[mergedBands[0][0], mergedBands[mergedBands.length - 1][1]]];
  }

  // Route any tall cell band (without a pure white gap) through the shared soft-valley splitter
  let maxBandH = options?.maxLineBandHeight ?? computeDefaultCellMaxBandH(W, H);
  if (options?.maxLineBandHeight === undefined && finalBands.length >= 2) {
    let minObsBandH = Infinity;
    for (const [bs, be] of finalBands) {
      const bh = be - bs + 1;
      if (bh < minObsBandH) minObsBandH = bh;
    }
    if (Number.isFinite(minObsBandH)) {
      maxBandH = Math.min(maxBandH, Math.max(BASE_CELL_LINE_BAND_H, Math.round(minObsBandH * 1.65)));
    }
  }
  const minBandH = options?.minBandHeight ?? Math.max(10, Math.round(maxBandH * 0.3));
  const overlapPx = Math.max(2, Math.round(maxBandH * 0.06));

  interface SplitBand {
    bs: number;
    be: number;
    splitAbove: boolean;
    splitBelow: boolean;
  }

  const splitBands: SplitBand[] = [];
  for (const [bs, be] of finalBands) {
    const bh = be - bs + 1;
    if (bh > maxBandH) {
      const subBoxes = splitBoxBySoftValley([cx0, cy0 + bs, cw, bh], cleanGray, W, H, {
        maxLineHeight: maxBandH,
        minBandHeight: minBandH,
        maxDepth: 5,
        valleyRatio: 0.65,
        overlapPx,
        minWidth: 6,
        paperLum,
      });
      if (subBoxes.length > 1) {
        for (let idx = 0; idx < subBoxes.length; idx++) {
          const [, subY, , subH] = subBoxes[idx];
          const splitAbove = idx > 0;
          const splitBelow = idx < subBoxes.length - 1;
          let s = Math.max(bs, Math.floor(subY - cy0));
          let e = Math.min(be, Math.ceil(subY + subH - cy0) - 1);
          if (!splitAbove) {
            while (s <= e && rowCounts[s] === 0) s++;
          }
          if (!splitBelow) {
            while (e >= s && rowCounts[e] === 0) e--;
          }
          if (s <= e) splitBands.push({ bs: s, be: e, splitAbove, splitBelow });
        }
        continue;
      }
    }
    splitBands.push({ bs, be, splitAbove: false, splitBelow: false });
  }

  const cropBoxes: Box[] = [];
  const cropClampedX: boolean[] = [];
  const cropClampedY: boolean[] = [];
  for (const { bs, be, splitAbove, splitBelow } of splitBands) {
    const y0 = cy0 + bs;
    const y1 = cy0 + be;
    let ix0 = cx1, ix1 = cx0;
    let ink = 0;
    for (let y = y0; y <= y1; y++) {
      const off = y * W;
      for (let x = cx0; x <= cx1; x++) {
        if (cleanGray[off + x] < activeInkThr) {
          ink++;
          if (x < ix0) ix0 = x;
          if (x > ix1) ix1 = x;
        }
      }
    }
    if (ink < 4 || ix1 < ix0) continue;
    const inkH = Math.max(10, y1 - y0 + 1);
    const px = Math.round(inkH * 0.45);
    const py = Math.round(inkH * 0.22);
    const pyTop = splitAbove ? Math.max(0, py - overlapPx) : py;
    const pyBot = splitBelow ? Math.max(0, py - overlapPx) : py;
    const rawBx0 = ix0 - px;
    const rawBx1 = ix1 + px;
    const rawBy0 = y0 - pyTop;
    const rawBy1 = y1 + pyBot;
    const bx0 = Math.max(cx0 - 1, rawBx0);
    const by0 = Math.max(cy0 - 1, rawBy0);
    const bx1 = Math.min(cx1 + 1, rawBx1);
    const by1 = Math.min(cy1 + 1, rawBy1);
    const clampedX = rawBx0 < cx0 - 1 || rawBx1 > cx1 + 1;
    const clampedY = rawBy0 < cy0 - 1 || rawBy1 > cy1 + 1;
    cropBoxes.push([bx0, by0, Math.max(6, bx1 - bx0 + 1), Math.max(8, by1 - by0 + 1)]);
    cropClampedX.push(clampedX);
    cropClampedY.push(clampedY);
  }
  return { cropBoxes, cropClampedX, cropClampedY };
}

/** Groups horizontal segments into contiguous table bands and resolves merged cells (colspan/rowspan). */
export function detectTables<T extends Uint8Array | Float32Array>(
  gray: T,
  W: number,
  H: number
): {
  tables: DetectedTable[];
  cleanGray: T;
} {
  const cleanGray = gray;
  const { inkThr, paperLum } = computeAdaptiveInkThreshold(gray);
  const dark = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) dark[i] = gray[i] < inkThr ? 1 : 0;

  const minHLine = Math.max(80, Math.floor(W * 0.22));
  const hRaw = findHorizontalLines(dark, W, H, minHLine);
  if (hRaw.length < 2) return { tables: [], cleanGray };

  // Merge vertically adjacent or collinear horizontal segments (thick borders, broken lines, or slight tilt)
  interface MergedSeg extends Segment {
    minPos: number;
    maxPos: number;
  }
  const hMerged: MergedSeg[] = [];
  const sortedH = [...hRaw].sort((a, b) => a.pos - b.pos || a.start - b.start);
  const maxCollinearGap = Math.max(24, Math.floor(W * 0.08));
  for (const s of sortedH) {
    let merged = false;
    for (let k = hMerged.length - 1; k >= 0; k--) {
      const prev = hMerged[k];
      if (s.pos - prev.maxPos > 8) break;
      const overlap = Math.min(s.end, prev.end) - Math.max(s.start, prev.start);
      if (overlap >= -maxCollinearGap) {
        prev.start = Math.min(prev.start, s.start);
        prev.end = Math.max(prev.end, s.end);
        prev.minPos = Math.min(prev.minPos, s.pos);
        prev.maxPos = Math.max(prev.maxPos, s.pos);
        prev.pos = Math.round((prev.minPos + prev.maxPos) / 2);
        merged = true;
        break;
      }
    }
    if (!merged) hMerged.push({ ...s, minPos: s.pos, maxPos: s.pos });
  }

  // Keep substantial horizontal lines (>= 28% width) after collinear merging
  const hLines = hMerged
    .filter((s) => s.end - s.start + 1 >= Math.max(100, Math.floor(W * 0.28)))
    .sort((a, b) => a.pos - b.pos);
  if (hLines.length < 2) return { tables: [], cleanGray };

  const vSegs = precomputeVerticalSegments(dark, W, H);
  if (vSegs.length < 2) return { tables: [], cleanGray };

  const used = new Uint8Array(hLines.length);
  const tables: DetectedTable[] = [];

  for (let i = 0; i < hLines.length; i++) {
    if (used[i]) continue;
    const groupIdx: number[] = [i];
    const groupRowVs: CachedRowVerticals[] = [];
    let gx0 = hLines[i].start;
    let gx1 = hLines[i].end;

    for (let j = i + 1; j < hLines.length; j++) {
      if (used[j]) continue;
      const cand = hLines[j];
      const last = hLines[groupIdx[groupIdx.length - 1]];
      const overlap = Math.min(gx1, cand.end) - Math.max(gx0, cand.start);
      const minSpan = Math.min(gx1 - gx0, cand.end - cand.start);
      const dy = cand.pos - last.pos;
      if (overlap < 0.7 * minSpan || dy < 12 || dy > H * 0.6) continue;

      const bandX0 = Math.max(0, Math.min(gx0, cand.start) - 4);
      const bandX1 = Math.min(W - 1, Math.max(gx1, cand.end) + 4);
      const vBetween = findVerticalLinesInBand(dark, W, vSegs, bandX0, bandX1, last.pos, cand.pos, true);
      if (vBetween.length >= 2) {
        groupIdx.push(j);
        groupRowVs.push({ x0: bandX0, x1: bandX1, y0: last.pos, y1: cand.pos, spans: vBetween });
        gx0 = Math.min(gx0, cand.start);
        gx1 = Math.max(gx1, cand.end);
      }
    }

    if (groupIdx.length < 2) continue;

    const rowClusters = clusterSpans(
      groupIdx.map((idx) => ({
        pos: hLines[idx].pos,
        min: hLines[idx].minPos,
        max: hLines[idx].maxPos,
      })),
      6
    );
    const rowYs = rowClusters.map((c) => c.pos);
    const nRows = rowYs.length - 1;
    if (nRows < 1) continue;
    const y0 = rowYs[0];
    const y1 = rowYs[rowYs.length - 1];

    // Collect candidate vertical dividers and keep partial column dividers (minRowsForCol = 1)
    const tableX0 = Math.max(0, gx0 - 5);
    const tableX1 = Math.min(W - 1, gx1 + 5);
    const allVSpans: SpanCluster[] = [...findVerticalLinesInBand(dark, W, vSegs, tableX0, tableX1, y0, y1, false)];
    for (let r = 0; r < nRows; r++) {
      const cached = groupRowVs[r];
      const rv =
        cached &&
        cached.y0 === rowYs[r] &&
        cached.y1 === rowYs[r + 1] &&
        !hasVerticalSegmentInRange(vSegs, tableX0, cached.x0 - 1) &&
        !hasVerticalSegmentInRange(vSegs, cached.x1 + 1, tableX1)
          ? cached.spans
          : findVerticalLinesInBand(dark, W, vSegs, tableX0, tableX1, rowYs[r], rowYs[r + 1], true);
      for (const vs of rv) allVSpans.push(vs);
    }
    const candXClusters = clusterSpans(allVSpans, 6);
    const minRowsForCol = 1;
    const colClusters = candXClusters.filter((vc) => {
      let count = 0;
      for (let r = 0; r < nRows; r++) {
        if (hasVerticalBorder(dark, W, vc.pos, rowYs[r], rowYs[r + 1])) count++;
      }
      return count >= minRowsForCol;
    });
    const colXs = colClusters.map((c) => c.pos);
    if (colXs.length < 2) continue;

    const nCols = colXs.length - 1;
    // Reject simple 1x1 frames (e.g. page borders or photo boxes) while allowing 1xN and Mx1 schedules
    if (nRows * nCols < 2) continue;

    for (const idx of groupIdx) used[idx] = 1;

    // Determine exact presence of every horizontal & vertical border segment
    const hBorder: boolean[][] = Array.from({ length: nRows + 1 }, (_, r) =>
      Array.from({ length: nCols }, (_, c) =>
        r === 0 || r === nRows ? true : hasHorizontalBorder(dark, W, H, rowYs[r], colXs[c], colXs[c + 1])
      )
    );
    const vBorder: boolean[][] = Array.from({ length: nRows }, (_, r) =>
      Array.from({ length: nCols + 1 }, (_, c) =>
        c === 0 || c === nCols ? true : hasVerticalBorder(dark, W, colXs[c], rowYs[r], rowYs[r + 1])
      )
    );

    // Compute per-rule erasure bounds from measured spans (+1px anti-alias), capped to protect adjacent row/col ink
    const rowEraseMin = new Int32Array(nRows + 1);
    const rowEraseMax = new Int32Array(nRows + 1);
    for (let r = 0; r <= nRows; r++) {
      const { pos: ry, min, max } = rowClusters[r];
      const rawAbove = Math.max(MIN_BORDER_ERASE_HALF, ry - (min - 1));
      const rawBelow = Math.max(MIN_BORDER_ERASE_HALF, max + 1 - ry);
      const capAbove =
        r > 0
          ? Math.max(MIN_BORDER_ERASE_HALF, Math.min(MAX_BORDER_ERASE_HALF, Math.floor((ry - rowYs[r - 1]) * 0.25)))
          : MAX_BORDER_ERASE_HALF;
      const capBelow =
        r < nRows
          ? Math.max(MIN_BORDER_ERASE_HALF, Math.min(MAX_BORDER_ERASE_HALF, Math.floor((rowYs[r + 1] - ry) * 0.25)))
          : MAX_BORDER_ERASE_HALF;
      rowEraseMin[r] = ry - Math.min(rawAbove, capAbove);
      rowEraseMax[r] = ry + Math.min(rawBelow, capBelow);
    }

    const colEraseMin = new Int32Array(nCols + 1);
    const colEraseMax = new Int32Array(nCols + 1);
    for (let c = 0; c <= nCols; c++) {
      const { pos: cx, min, max } = colClusters[c];
      const rawLeft = Math.max(MIN_BORDER_ERASE_HALF, cx - (min - 1));
      const rawRight = Math.max(MIN_BORDER_ERASE_HALF, max + 1 - cx);
      const capLeft =
        c > 0
          ? Math.max(MIN_BORDER_ERASE_HALF, Math.min(MAX_BORDER_ERASE_HALF, Math.floor((cx - colXs[c - 1]) * 0.25)))
          : MAX_BORDER_ERASE_HALF;
      const capRight =
        c < nCols
          ? Math.max(MIN_BORDER_ERASE_HALF, Math.min(MAX_BORDER_ERASE_HALF, Math.floor((colXs[c + 1] - cx) * 0.25)))
          : MAX_BORDER_ERASE_HALF;
      colEraseMin[c] = cx - Math.min(rawLeft, capLeft);
      colEraseMax[c] = cx + Math.min(rawRight, capRight);
    }

    // Selectively erase ONLY borders that actually exist using measured rule spans
    for (let r = 0; r <= nRows; r++) {
      const ey0 = Math.max(0, rowEraseMin[r]);
      const ey1 = Math.min(H - 1, rowEraseMax[r]);
      for (let c = 0; c < nCols; c++) {
        if (!hBorder[r][c]) continue;
        const ex0 = Math.max(0, colEraseMin[c]);
        const ex1 = Math.min(W - 1, colEraseMax[c + 1]);
        for (let yy = ey0; yy <= ey1; yy++) {
          const rowOff = yy * W;
          for (let xx = ex0; xx <= ex1; xx++) {
            cleanGray[rowOff + xx] = paperLum;
          }
        }
      }
    }
    for (let r = 0; r < nRows; r++) {
      const ey0 = Math.max(0, rowEraseMin[r]);
      const ey1 = Math.min(H - 1, rowEraseMax[r + 1]);
      for (let c = 0; c <= nCols; c++) {
        if (!vBorder[r][c]) continue;
        const ex0 = Math.max(0, colEraseMin[c]);
        const ex1 = Math.min(W - 1, colEraseMax[c]);
        for (let yy = ey0; yy <= ey1; yy++) {
          const rowOff = yy * W;
          for (let xx = ex0; xx <= ex1; xx++) {
            cleanGray[rowOff + xx] = paperLum;
          }
        }
      }
    }

    // Derive table-level cell band ceiling from 25th-percentile row height bounded by page scale
    const rowHeights: number[] = [];
    for (let r = 0; r < nRows; r++) {
      rowHeights.push(rowYs[r + 1] - rowYs[r]);
    }
    rowHeights.sort((a, b) => a - b);
    const baseRowH = rowHeights[Math.floor((rowHeights.length - 1) * 0.25)] ?? BASE_CELL_LINE_BAND_H;
    const pageMaxBandH = computeDefaultCellMaxBandH(W, H);
    const tableMaxBandH = Math.max(
      BASE_CELL_LINE_BAND_H,
      Math.min(pageMaxBandH, Math.round(baseRowH * 0.95))
    );
    const tableMinBandH = Math.max(10, Math.round(tableMaxBandH * 0.3));
    const cellCropOptions: CellLineCropOptions = {
      maxLineBandHeight: tableMaxBandH,
      minBandHeight: tableMinBandH,
    };

    // Merge adjacent cells lacking an internal border into proper rectangular colSpan/rowSpan cells
    const visited: boolean[][] = Array.from({ length: nRows }, () => Array(nCols).fill(false));
    const cells: TableCellBox[] = [];

    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        if (visited[r][c]) continue;

        let colSpan = 1;
        while (c + colSpan < nCols && !visited[r][c + colSpan] && !vBorder[r][c + colSpan]) {
          colSpan++;
        }

        let rowSpan = 1;
        while (r + rowSpan < nRows) {
          let canExtend = true;
          for (let cc = c; cc < c + colSpan; cc++) {
            if (visited[r + rowSpan][cc] || hBorder[r + rowSpan][cc]) {
              canExtend = false;
              break;
            }
          }
          if (canExtend && colSpan > 1) {
            for (let cc = c + 1; cc < c + colSpan; cc++) {
              if (vBorder[r + rowSpan][cc]) {
                canExtend = false;
                break;
              }
            }
          }
          if (!canExtend) break;
          rowSpan++;
        }

        for (let rr = r; rr < r + rowSpan; rr++) {
          for (let cc = c; cc < c + colSpan; cc++) {
            visited[rr][cc] = true;
          }
        }

        const x0Cell = colXs[c];
        const y0Cell = rowYs[r];
        const x1Cell = colXs[c + colSpan];
        const y1Cell = rowYs[r + rowSpan];
        const cellBox: Box = [x0Cell, y0Cell, x1Cell - x0Cell, y1Cell - y0Cell];
        const { cropBoxes, cropClampedX, cropClampedY } = extractCellLineCrops(
          cleanGray,
          W,
          colEraseMax[c],
          rowEraseMax[r],
          colEraseMin[c + colSpan],
          rowEraseMin[r + rowSpan],
          Math.min(220, inkThr + 10),
          paperLum,
          cellCropOptions
        );

        cells.push({ row: r, col: c, rowSpan, colSpan, cellBox, cropBoxes, cropClampedX, cropClampedY });
      }
    }

    tables.push({
      box: [colXs[0], y0, colXs[colXs.length - 1] - colXs[0], y1 - y0],
      rows: nRows,
      cols: nCols,
      rowYs,
      colXs,
      cells,
    });
  }

  return { tables, cleanGray };
}

/** Checks if a text bounding box overlaps significantly with any detected table. */
export function boxInsideTables(box: Box, tables: DetectedTable[]): boolean {
  const [x, y, w, h] = box;
  const cx = x + w / 2;
  const cy = y + h / 2;
  for (const t of tables) {
    const [tx, ty, tw, th] = t.box;
    if (cx >= tx - 4 && cx <= tx + tw + 4 && cy >= ty - 4 && cy <= ty + th + 4) {
      return true;
    }
  }
  return false;
}

/** Escapes pipe characters and collapses newlines for safe GFM table cells. */
export function escapeMarkdownCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").trim();
}

/** Formats a 2D string grid into a clean GitHub-Flavored Markdown table. */
export function toMarkdownTable(grid: string[][]): string {
  if (!grid.length) return "";
  const cols = Math.max(...grid.map((r) => r.length));
  if (cols <= 0) return "";
  const norm = grid.map((r) => Array.from({ length: cols }, (_, i) => escapeMarkdownCell(r[i] ?? "")));
  if (norm.every((r) => r.every((c) => !c))) return "";
  const header = `| ${norm[0].join(" | ")} |`;
  const sep = `| ${Array(cols).fill("---").join(" | ")} |`;
  const body = norm.slice(1).map((r) => `| ${r.join(" | ")} |`);
  return [header, sep, ...body].join("\n");
}

export type TableCellResult = {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  text: string;
  english?: string;
  englishOverridden?: boolean;
  translationProvenance?: string;
  cropBoxes?: Box[];
  recognitionBox?: Box;
  confidence?: number;
  rawConfidence?: number;
  usedPadTta?: boolean;
  initialRawOcr?: string;
  userEdited?: boolean;
};

export type TableResult = {
  box: Box;
  rows: number;
  cols: number;
  grid: string[][];
  englishGrid?: string[][];
  cells: TableCellResult[];
  markdown: string;
  englishMarkdown?: string;
};

function cloneBox(b: Box): Box {
  return [b[0], b[1], b[2], b[3]];
}

/** Returns structured table cells, synthesizing 1x1 cells from grid when cells is empty. */
export function ensureTableCells(table: TableResult): TableCellResult[] {
  if (table.cells && table.cells.length > 0) {
    return table.cells.map((c) => ({
      row: c.row,
      col: c.col,
      rowSpan: Math.max(1, c.rowSpan || 1),
      colSpan: Math.max(1, c.colSpan || 1),
      text: c.text ?? "",
      ...(c.english !== undefined ? { english: c.english } : {}),
      ...(c.englishOverridden ? { englishOverridden: true } : {}),
      ...(c.translationProvenance !== undefined ? { translationProvenance: c.translationProvenance } : {}),
      ...(c.cropBoxes !== undefined ? { cropBoxes: c.cropBoxes.map(cloneBox) } : {}),
      ...(c.recognitionBox !== undefined ? { recognitionBox: cloneBox(c.recognitionBox) } : {}),
      ...(c.confidence !== undefined ? { confidence: c.confidence } : {}),
      ...(c.rawConfidence !== undefined ? { rawConfidence: c.rawConfidence } : {}),
      ...(c.usedPadTta !== undefined ? { usedPadTta: c.usedPadTta } : {}),
      ...(c.initialRawOcr !== undefined ? { initialRawOcr: c.initialRawOcr } : {}),
      ...(c.userEdited !== undefined ? { userEdited: c.userEdited } : {}),
    }));
  }
  const rows = Math.max(table.rows || 0, table.grid.length);
  const cols = Math.max(
    table.cols || 0,
    table.grid.reduce((m, r) => Math.max(m, r.length), 0)
  );
  const synthesized: TableCellResult[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const english = table.englishGrid?.[r]?.[c];
      synthesized.push({
        row: r,
        col: c,
        rowSpan: 1,
        colSpan: 1,
        text: table.grid[r]?.[c] ?? "",
        ...(english !== undefined ? { english } : {}),
      });
    }
  }
  return synthesized;
}

export interface BuiltTableDerived {
  grid: string[][];
  markdown: string;
  englishGrid?: string[][];
  englishMarkdown?: string;
}

/**
 * Resolves the display/export English text for a table cell:
 * - Preserves manual English overrides verbatim (including intentional empty strings).
 * - Falls back to `cell.text` when a cell has not yet been translated.
 */
export function resolveCellEnglishText(
  cell: Pick<TableCellResult, "text" | "english" | "englishOverridden">
): string {
  if (cell.englishOverridden) {
    return cell.english ?? "";
  }
  const en = cell.english?.trim();
  return en || cell.text;
}

/**
 * Shared grid and Markdown builder used by both the OCR worker and `rebuildTableDerived`.
 * - Builds `markdown` and `englishMarkdown` from anchor-only grids so spanned banner text
 *   does not repeat across every Markdown column.
 * - Expands non-empty anchor values across covered `rowSpan` and `colSpan` slots in
 *   `grid` and `englishGrid`.
 */
export function buildTableDerivedFromCells(
  cells: readonly TableCellResult[],
  rows: number,
  cols: number,
  includeEnglish: boolean
): BuiltTableDerived {
  const anchorGrid: string[][] = Array.from({ length: rows }, () => Array(cols).fill(""));
  const anchorEnglishGrid: string[][] | undefined = includeEnglish
    ? Array.from({ length: rows }, () => Array(cols).fill(""))
    : undefined;

  for (const cell of cells) {
    if (cell.row >= 0 && cell.row < rows && cell.col >= 0 && cell.col < cols) {
      anchorGrid[cell.row][cell.col] = cell.text;
      if (anchorEnglishGrid) {
        anchorEnglishGrid[cell.row][cell.col] = resolveCellEnglishText(cell);
      }
    }
  }

  const markdown = toMarkdownTable(anchorGrid);
  const englishMarkdown = anchorEnglishGrid ? toMarkdownTable(anchorEnglishGrid) : undefined;

  const grid = anchorGrid.map((r) => [...r]);
  const englishGrid = anchorEnglishGrid ? anchorEnglishGrid.map((r) => [...r]) : undefined;

  for (const cell of cells) {
    const rStart = Math.max(0, cell.row);
    const cStart = Math.max(0, cell.col);
    const rEnd = Math.min(rows, cell.row + Math.max(1, cell.rowSpan || 1));
    const cEnd = Math.min(cols, cell.col + Math.max(1, cell.colSpan || 1));

    if (cell.text) {
      for (let r = rStart; r < rEnd; r++) {
        for (let c = cStart; c < cEnd; c++) {
          if (!grid[r][c]) grid[r][c] = cell.text;
        }
      }
    }

    if (englishGrid) {
      const enVal = resolveCellEnglishText(cell);
      if (enVal) {
        for (let r = rStart; r < rEnd; r++) {
          for (let c = cStart; c < cEnd; c++) {
            if (!englishGrid[r][c]) englishGrid[r][c] = enVal;
          }
        }
      }
    }
  }

  return {
    grid,
    markdown,
    ...(englishGrid ? { englishGrid } : {}),
    ...(englishMarkdown !== undefined ? { englishMarkdown } : {}),
  };
}

/**
 * Returns preferred English Markdown for a table using the shared derived fallback so
 * partial translations never emit blanked tables, while preserving manual empty overrides.
 */
export function getPreferredEnglishTableMarkdown(table: TableResult): string {
  const hasCellEnglish =
    table.cells &&
    table.cells.length > 0 &&
    table.cells.some((c) => c.english !== undefined || c.englishOverridden);

  if (hasCellEnglish) {
    const cells = ensureTableCells(table);
    const rows = Math.max(
      table.rows || 0,
      table.grid.length,
      cells.reduce((m, c) => Math.max(m, c.row + Math.max(1, c.rowSpan || 1)), 0)
    );
    const cols = Math.max(
      table.cols || 0,
      table.grid.reduce((m, r) => Math.max(m, r.length), 0),
      cells.reduce((m, c) => Math.max(m, c.col + Math.max(1, c.colSpan || 1)), 0)
    );
    const derived = buildTableDerivedFromCells(cells, rows, cols, true);
    if (derived.englishMarkdown && derived.englishMarkdown.trim()) {
      return derived.englishMarkdown.trim();
    }
    if (cells.some((c) => c.englishOverridden)) {
      return "";
    }
  }

  if (table.englishMarkdown && table.englishMarkdown.trim()) {
    return table.englishMarkdown.trim();
  }
  if (table.englishGrid && table.englishGrid.length > 0) {
    const md = toMarkdownTable(table.englishGrid);
    if (md) return md;
  }
  return table.markdown && table.markdown.trim()
    ? table.markdown.trim()
    : toMarkdownTable(table.grid);
}

const DATA_LIKE_CELL_RE =
  /^(?:(?:रु\.?|रू\.?|NPR|Rs\.?)\s*)?[०-९0-9][०-९0-9,./:\-\s]*(?:\/-|%)?$/i;
const EXPLICIT_AREA_VALUE_RE =
  /[०-९0-9].*(?:रोपनी|आना|पैसा|दाम|बिघा|विघा|कट्ठा|कठ्ठा|धुर|वर्ग\s*मि(?:टर|\.)?|व\.?\s*मि\.?|ropani|aana|bigha|kattha|dhur|sq\.?\s*m)/i;
const HEADER_LABEL_RE =
  /क्षेत्रफल|area|मिति|date|वि\.?\s*सं\.?|बि\.?\s*सं\.?|(?<![A-Za-z])B\.?\s*S\.?(?![A-Za-z])|कित्ता|नक्सा|सिट|किसिम|वडा|आर्थिक\s*वर्ष|आ\.?\s*व\.?|क्र\.?\s*सं\.?|सि\.?\s*नं\.?|नं\.|रकम|आयकर|कर|विवरण|कैफियत|प्रकार|शीर्षक|दर|परिमाण|इकाई|fiscal|plot|kitta|ward|amount|tax|remarks|particulars|description|s\.?\s*n\.?/i;
const PARENTHETICAL_MARKER_RE = /^\([^)]+\)$/;
const MAX_LEADING_HEADER_ROWS = 4;

function isDataLikeHeaderCandidate(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return DATA_LIKE_CELL_RE.test(trimmed) || EXPLICIT_AREA_VALUE_RE.test(trimmed);
}

/**
 * Collects column header text across leading header rows strictly above `targetRow`
 * whose `col` and `colSpan` cover `targetCol`.
 * Includes row 0 and consecutive non-data header rows (such as sub-headers beneath a
 * full-width spanned banner or rows with header labels) and stops at the first data row
 * so Devanagari data rows are never mistaken for column headers.
 */
export function resolveColumnHeaderContext(
  cells: readonly TableCellResult[],
  targetRow: number,
  targetCol: number
): string | undefined {
  if (targetRow <= 0 || cells.length === 0) return undefined;

  const rowsMap = new Map<number, TableCellResult[]>();
  for (const cell of cells) {
    if (cell.row < 0 || cell.row >= targetRow) continue;
    let bucket = rowsMap.get(cell.row);
    if (!bucket) {
      bucket = [];
      rowsMap.set(cell.row, bucket);
    }
    bucket.push(cell);
  }

  let lastHeaderRow = 0;
  const maxScanRow = Math.min(targetRow - 1, MAX_LEADING_HEADER_ROWS - 1);

  for (let r = 1; r <= maxScanRow; r++) {
    const rowCells = rowsMap.get(r) ?? [];
    const nonEmptyCells = rowCells.filter((c) => c.text.trim().length > 0);
    if (nonEmptyCells.length === 0) break;
    if (nonEmptyCells.some((c) => isDataLikeHeaderCandidate(c.text))) break;

    const prevRowCells = rowsMap.get(r - 1) ?? [];
    const prevNonEmptyCount = prevRowCells.filter((c) => c.text.trim().length > 0).length;
    const prevHasHorizontalSpan = prevRowCells.some((c) => Math.max(1, c.colSpan || 1) > 1);
    const prevSpansIntoRow = prevRowCells.some(
      (c) => c.row + Math.max(1, c.rowSpan || 1) > r
    );
    const prevLooksLikeBanner = prevNonEmptyCount > 0 && prevNonEmptyCount < nonEmptyCells.length;
    const rowHasSpan = rowCells.some(
      (c) => Math.max(1, c.colSpan || 1) > 1 || Math.max(1, c.rowSpan || 1) > 1
    );
    const rowHasHeaderLabel = nonEmptyCells.some(
      (c) => HEADER_LABEL_RE.test(c.text.trim()) || PARENTHETICAL_MARKER_RE.test(c.text.trim())
    );

    if (
      prevHasHorizontalSpan ||
      prevSpansIntoRow ||
      prevLooksLikeBanner ||
      rowHasSpan ||
      rowHasHeaderLabel
    ) {
      lastHeaderRow = r;
    } else {
      break;
    }
  }

  const parts: string[] = [];
  const seen = new Set<string>();
  for (let r = 0; r <= lastHeaderRow; r++) {
    const rowCells = (rowsMap.get(r) ?? []).slice().sort((a, b) => a.col - b.col);
    for (const cell of rowCells) {
      const span = Math.max(1, cell.colSpan || 1);
      if (targetCol >= cell.col && targetCol < cell.col + span) {
        const text = cell.text.trim();
        if (text && !seen.has(text)) {
          seen.add(text);
          parts.push(text);
        }
      }
    }
  }

  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** Rebuilds derived Nepali and English grids and Markdown tables from structured cells while preserving spans. */
export function rebuildTableDerived(table: TableResult): TableResult {
  const cells = ensureTableCells(table);
  const rows = Math.max(
    table.rows || 0,
    table.grid.length,
    cells.reduce((m, c) => Math.max(m, c.row + Math.max(1, c.rowSpan || 1)), 0)
  );
  const cols = Math.max(
    table.cols || 0,
    table.grid.reduce((m, r) => Math.max(m, r.length), 0),
    cells.reduce((m, c) => Math.max(m, c.col + Math.max(1, c.colSpan || 1)), 0)
  );

  const hasEnglish =
    cells.some((c) => c.english !== undefined || c.englishOverridden) ||
    Boolean(table.englishGrid && table.englishGrid.length > 0);
  const derived = buildTableDerivedFromCells(cells, rows, cols, hasEnglish);

  return {
    ...table,
    rows,
    cols,
    cells,
    grid: derived.grid,
    markdown: derived.markdown,
    ...(derived.englishGrid ? { englishGrid: derived.englishGrid } : {}),
    ...(derived.englishMarkdown !== undefined ? { englishMarkdown: derived.englishMarkdown } : {}),
  };
}

/** Updates a single table cell by (row, col) and regenerates derived grids and Markdown while preserving spans. */
export function updateTableCell(
  table: TableResult,
  row: number,
  col: number,
  patch: {
    text?: string;
    english?: string;
    englishOverridden?: boolean;
    userEdited?: boolean;
    translationProvenance?: string;
  }
): TableResult {
  const baseCells = ensureTableCells(table);
  let matched = false;
  const nextCells = baseCells.map((cell) => {
    if (cell.row !== row || cell.col !== col) return cell;
    matched = true;
    const isTextChanged = patch.text !== undefined && patch.text !== cell.text;
    const next: TableCellResult = {
      ...cell,
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.english !== undefined ? { english: patch.english } : {}),
    };
    if (patch.text !== undefined && next.initialRawOcr === undefined) {
      next.initialRawOcr = cell.text;
    }
    if (patch.userEdited !== undefined) {
      next.userEdited = patch.userEdited;
    } else if (isTextChanged) {
      next.userEdited = true;
    }
    if (patch.englishOverridden !== undefined) {
      if (patch.englishOverridden) {
        next.englishOverridden = true;
      } else {
        delete next.englishOverridden;
      }
    } else if (patch.english !== undefined && patch.text === undefined) {
      next.englishOverridden = true;
    } else if (patch.text !== undefined) {
      delete next.englishOverridden;
    }
    if (patch.translationProvenance !== undefined) {
      if (patch.translationProvenance) {
        next.translationProvenance = patch.translationProvenance;
      } else {
        delete next.translationProvenance;
      }
    } else if (patch.text !== undefined) {
      delete next.translationProvenance;
    }
    return next;
  });

  if (!matched && row >= 0 && col >= 0) {
    nextCells.push({
      row,
      col,
      rowSpan: 1,
      colSpan: 1,
      text: patch.text ?? "",
      ...(patch.text !== undefined ? { initialRawOcr: "" } : {}),
      ...(patch.userEdited !== undefined
        ? { userEdited: patch.userEdited }
        : patch.text !== undefined && patch.text !== ""
          ? { userEdited: true }
          : {}),
      ...(patch.english !== undefined ? { english: patch.english } : {}),
      ...(patch.englishOverridden || (patch.english !== undefined && patch.text === undefined)
        ? { englishOverridden: true }
        : {}),
      ...(patch.translationProvenance ? { translationProvenance: patch.translationProvenance } : {}),
    });
  }

  return rebuildTableDerived({ ...table, cells: nextCells });
}

const GFM_TABLE_SEP_LINE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const GFM_TABLE_ROW_LINE = /^\s*\|.*\|\s*$/;

/** Removes GitHub-Flavored Markdown table blocks from prose text so tables are never duplicated or sent as raw pipes. */
export function stripMarkdownTables(text: string): string {
  if (!text || !text.includes("|")) return text;
  const lines = text.split("\n");
  const keep = new Array<boolean>(lines.length).fill(true);

  for (let i = 0; i < lines.length; i++) {
    if (!GFM_TABLE_SEP_LINE.test(lines[i])) continue;
    keep[i] = false;
    if (i > 0 && GFM_TABLE_ROW_LINE.test(lines[i - 1])) {
      keep[i - 1] = false;
    }
    let j = i + 1;
    while (j < lines.length && GFM_TABLE_ROW_LINE.test(lines[j])) {
      keep[j] = false;
      j++;
    }
    i = j - 1;
  }

  return lines
    .filter((_, idx) => keep[idx])
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
