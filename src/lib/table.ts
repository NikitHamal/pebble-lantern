/* Pure typed-array bordered-table detector, merged-cell (colspan/rowspan) resolver,
   and selective gridline eraser.
   Detects rectangular tables (including light-gray borders) via horizontal/vertical
   run-length projection, verifies each internal cell edge with continuous-run checks
   so merged cells are never sliced or erased, and extracts clean line crops inside
   every cell (including multi-line merged cells and tiny punctuation cells). */

import type { Box } from "./detect";

export interface TableCellBox {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  cellBox: Box;
  cropBoxes: Box[]; // 0 = empty cell, 1 = single-line cell, 2+ = multi-line merged cell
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

interface CachedRowVerticals {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  xs: number[];
}

const MIN_VERTICAL_RUN = 12;

/** Clusters adjacent 1D coordinates within `tol` pixels into their mean position. */
function clusterPositions(vals: number[], tol = 6): number[] {
  if (!vals.length) return [];
  const sorted = [...vals].sort((a, b) => a - b);
  const out: number[] = [];
  let sum = sorted[0], cnt = 1, last = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - last <= tol) {
      sum += sorted[i];
      cnt++;
      last = sorted[i];
    } else {
      out.push(Math.round(sum / cnt));
      sum = sorted[i];
      cnt = 1;
      last = sorted[i];
    }
  }
  out.push(Math.round(sum / cnt));
  return out;
}

/** Detects long horizontal dark line segments (tolerating tiny 3px anti-aliasing gaps). */
function findHorizontalLines(dark: Uint8Array, W: number, H: number, minLen: number): Segment[] {
  const segs: Segment[] = [];
  for (let y = 0; y < H; y++) {
    const off = y * W;
    let x = 0;
    while (x < W) {
      while (x < W && !dark[off + x]) x++;
      if (x >= W) break;
      const start = x;
      let gap = 0;
      let lastDark = x;
      while (x < W) {
        if (dark[off + x]) {
          lastDark = x;
          gap = 0;
        } else {
          gap++;
          if (gap > 3) break;
        }
        x++;
      }
      if (lastDark - start + 1 >= minLen) {
        segs.push({ pos: y, start, end: lastDark });
      }
    }
  }
  return segs;
}

/** Precomputes all vertical dark runs (>= 12 dark pixels, tolerating <= 2px gaps) in one row-major pass. */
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
      xStart = nextDark - off;
    }
    for (let x = xStart; x < W; x++) {
      if (dark[off + x]) {
        if (curRun[x] === 0) {
          curStart[x] = y;
          activeCount++;
        }
        curRun[x]++;
        lastDarkY[x] = y;
        gap[x] = 0;
      } else if (curRun[x] > 0) {
        const g = gap[x] + 1;
        if (g > 2) {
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
): number[] {
  const bandH = y1 - y0 + 1;
  if (bandH < 14 || !vSegs.length) return [];
  const minRun = Math.max(MIN_VERTICAL_RUN, Math.floor(bandH * (requireEndpoints ? 0.85 : 0.55)));
  const xs: number[] = [];
  let lastCheckedX = -1;

  for (let i = lowerBoundX(vSegs, x0); i < vSegs.length; i++) {
    const seg = vSegs[i];
    const x = seg.x;
    if (x > x1) break;
    if (x === lastCheckedX) continue;

    if (requireEndpoints && (seg.start > y0 + 4 || seg.end < y1 - 4)) continue;
    const overlapStart = seg.start > y0 ? seg.start : y0;
    const overlapEnd = seg.end < y1 ? seg.end : y1;
    if (overlapEnd - overlapStart + 1 < minRun) continue;

    lastCheckedX = x;
    let bestRun = 0;
    let bestStart = y1;
    let bestEnd = y0;
    let cur = 0;
    let curStart = y0;
    let gap = 0;
    let lastDarkY = y0;
    for (let y = y0; y <= y1; y++) {
      if (dark[y * W + x]) {
        if (cur === 0) curStart = y;
        cur++;
        lastDarkY = y;
        gap = 0;
        if (cur > bestRun) {
          bestRun = cur;
          bestStart = curStart;
          bestEnd = lastDarkY;
        }
      } else {
        gap++;
        if (gap > 2) {
          cur = 0;
        }
      }
    }
    if (bestRun >= minRun) {
      if (!requireEndpoints || (bestStart <= y0 + 4 && bestEnd >= y1 - 4)) {
        xs.push(x);
      }
    }
  }
  return clusterPositions(xs, 6);
}

/** Checks whether a continuous dark horizontal border exists along a single row near `y` across [x0..x1]. */
function hasHorizontalBorder(dark: Uint8Array, W: number, H: number, y: number, x0: number, x1: number): boolean {
  const sx = Math.min(x1, x0 + 3);
  const ex = Math.max(sx, x1 - 3);
  const span = ex - sx + 1;
  if (span < 6) return true;
  let bestRun = 0;
  for (let dy = -2; dy <= 2; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= H) continue;
    const off = yy * W;
    let cur = 0;
    let gap = 0;
    for (let x = sx; x <= ex; x++) {
      if (dark[off + x]) {
        cur++;
        gap = 0;
        if (cur > bestRun) bestRun = cur;
      } else {
        gap++;
        if (gap > 2) cur = 0;
      }
    }
  }
  return bestRun / span >= 0.8;
}

/** Checks whether a continuous dark vertical border exists along a single column near `x` across [y0..y1]. */
function hasVerticalBorder(dark: Uint8Array, W: number, x: number, y0: number, y1: number): boolean {
  const sy = Math.min(y1, y0 + 2);
  const ey = Math.max(sy, y1 - 2);
  const span = ey - sy + 1;
  if (span < 6) return true;
  let bestRun = 0;
  for (let dx = -2; dx <= 2; dx++) {
    const xx = x + dx;
    if (xx < 0 || xx >= W) continue;
    let cur = 0;
    let gap = 0;
    for (let y = sy; y <= ey; y++) {
      if (dark[y * W + xx]) {
        cur++;
        gap = 0;
        if (cur > bestRun) bestRun = cur;
      } else {
        gap++;
        if (gap > 2) cur = 0;
      }
    }
  }
  return bestRun / span >= 0.8;
}

/** Extracts 1 or more tight text-line crops inside a cell region on cleanGray. */
function extractCellLineCrops(
  cleanGray: Float32Array,
  W: number,
  cx0: number,
  cy0: number,
  cx1: number,
  cy1: number
): Box[] {
  const cw = cx1 - cx0 + 1;
  const ch = cy1 - cy0 + 1;
  if (cw < 6 || ch < 8) return [];

  // Project ink counts per row to detect stacked lines inside tall / rowspan cells
  const rowCounts = new Int32Array(ch);
  let totalInk = 0;
  for (let dy = 0; dy < ch; dy++) {
    const off = (cy0 + dy) * W;
    let c = 0;
    for (let x = cx0; x <= cx1; x++) {
      if (cleanGray[off + x] < 195) c++;
    }
    rowCounts[dy] = c;
    totalInk += c;
  }
  // Allow tiny punctuation cells like '.' or ',' (>= 4 dark pixels)
  if (totalInk < 4) return [];

  // Find contiguous vertical ink bands separated by >= 3px blank gaps
  const bands: [number, number][] = [];
  let inBand = false;
  let bStart = 0;
  let zeroRun = 0;
  for (let dy = 0; dy < ch; dy++) {
    if (rowCounts[dy] > 0) {
      if (!inBand) {
        inBand = true;
        bStart = dy;
      }
      zeroRun = 0;
    } else if (inBand) {
      zeroRun++;
      if (zeroRun >= 3) {
        bands.push([bStart, dy - zeroRun]);
        inBand = false;
      }
    }
  }
  if (inBand) bands.push([bStart, ch - 1 - zeroRun]);
  if (!bands.length) return [];

  // Merge tiny stray fragments (e.g. a floating Devanagari top matra / dot) into the nearest main line band
  const mergedBands: [number, number][] = [];
  for (const b of bands) {
    const bh = b[1] - b[0] + 1;
    if (mergedBands.length && (bh < 6 || b[0] - mergedBands[mergedBands.length - 1][1] <= 4)) {
      mergedBands[mergedBands.length - 1][1] = b[1];
    } else {
      mergedBands.push([b[0], b[1]]);
    }
  }

  // Only keep multiple bands if there are genuinely >= 2 substantial lines (height >= 9px each)
  const finalBands: [number, number][] =
    mergedBands.length > 1 && mergedBands.every(([s, e]) => e - s + 1 >= 9)
      ? mergedBands
      : [[mergedBands[0][0], mergedBands[mergedBands.length - 1][1]]];

  const crops: Box[] = [];
  for (const [bs, be] of finalBands) {
    const y0 = cy0 + bs;
    const y1 = cy0 + be;
    let ix0 = cx1, ix1 = cx0;
    let ink = 0;
    for (let y = y0; y <= y1; y++) {
      const off = y * W;
      for (let x = cx0; x <= cx1; x++) {
        if (cleanGray[off + x] < 195) {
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
    const bx0 = Math.max(cx0 - 1, ix0 - px);
    const by0 = Math.max(cy0 - 1, y0 - py);
    const bx1 = Math.min(cx1 + 1, ix1 + px);
    const by1 = Math.min(cy1 + 1, y1 + py);
    crops.push([bx0, by0, Math.max(6, bx1 - bx0 + 1), Math.max(8, by1 - by0 + 1)]);
  }
  return crops;
}

/** Groups horizontal segments into contiguous table bands and resolves merged cells (colspan/rowspan). */
export function detectTables(gray: Float32Array, W: number, H: number): {
  tables: DetectedTable[];
  cleanGray: Float32Array;
} {
  const cleanGray = new Float32Array(gray);
  const dark = new Uint8Array(W * H);
  // Flattened paper is ~250; black & light-gray gridlines (#B8B8B8) are < 185
  for (let i = 0; i < W * H; i++) dark[i] = gray[i] < 185 ? 1 : 0;

  const minHLine = Math.max(80, Math.floor(W * 0.22));
  const hRaw = findHorizontalLines(dark, W, H, minHLine);
  if (hRaw.length < 3) return { tables: [], cleanGray };

  // Merge vertically adjacent or collinear horizontal segments (thick 2-4px borders or slightly broken lines)
  const hMerged: Segment[] = [];
  const sortedH = [...hRaw].sort((a, b) => a.pos - b.pos || a.start - b.start);
  const maxCollinearGap = Math.max(24, Math.floor(W * 0.08));
  for (const s of sortedH) {
    let merged = false;
    for (let k = hMerged.length - 1; k >= 0; k--) {
      const prev = hMerged[k];
      if (s.pos - prev.pos > 5) break;
      const overlap = Math.min(s.end, prev.end) - Math.max(s.start, prev.start);
      if (overlap >= -maxCollinearGap) {
        prev.start = Math.min(prev.start, s.start);
        prev.end = Math.max(prev.end, s.end);
        prev.pos = Math.round((prev.pos + s.pos) / 2);
        merged = true;
        break;
      }
    }
    if (!merged) hMerged.push({ ...s });
  }

  // Keep substantial horizontal lines (>= 28% width) after collinear merging
  const hLines = hMerged
    .filter((s) => s.end - s.start + 1 >= Math.max(100, Math.floor(W * 0.28)))
    .sort((a, b) => a.pos - b.pos);
  if (hLines.length < 3) return { tables: [], cleanGray };

  const vSegs = precomputeVerticalSegments(dark, W, H);
  if (vSegs.length < 3) return { tables: [], cleanGray };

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
      if (vBetween.length >= 3) {
        groupIdx.push(j);
        groupRowVs.push({ x0: bandX0, x1: bandX1, y0: last.pos, y1: cand.pos, xs: vBetween });
        gx0 = Math.min(gx0, cand.start);
        gx1 = Math.max(gx1, cand.end);
      }
    }

    if (groupIdx.length < 3) continue;

    const rowYs = clusterPositions(
      groupIdx.map((idx) => hLines[idx].pos),
      6
    );
    const nRows = rowYs.length - 1;
    const y0 = rowYs[0];
    const y1 = rowYs[rowYs.length - 1];

    // Collect candidate vertical dividers and require multi-row consensus for 3+ row tables
    const tableX0 = Math.max(0, gx0 - 5);
    const tableX1 = Math.min(W - 1, gx1 + 5);
    const allVXs: number[] = [...findVerticalLinesInBand(dark, W, vSegs, tableX0, tableX1, y0, y1, false)];
    for (let r = 0; r < nRows; r++) {
      const cached = groupRowVs[r];
      const rv =
        cached &&
        cached.y0 === rowYs[r] &&
        cached.y1 === rowYs[r + 1] &&
        !hasVerticalSegmentInRange(vSegs, tableX0, cached.x0 - 1) &&
        !hasVerticalSegmentInRange(vSegs, cached.x1 + 1, tableX1)
          ? cached.xs
          : findVerticalLinesInBand(dark, W, vSegs, tableX0, tableX1, rowYs[r], rowYs[r + 1], true);
      for (const vx of rv) allVXs.push(vx);
    }
    const candXs = clusterPositions(allVXs, 6);
    const minRowsForCol = nRows >= 3 ? 2 : 1;
    const colXs = candXs.filter((vx) => {
      let count = 0;
      for (let r = 0; r < nRows; r++) {
        if (hasVerticalBorder(dark, W, vx, rowYs[r], rowYs[r + 1])) count++;
      }
      return count >= minRowsForCol;
    });
    if (colXs.length < 3) continue;

    for (const idx of groupIdx) used[idx] = 1;

    const nCols = colXs.length - 1;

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

    // Selectively erase ONLY borders that actually exist (thin ±2px pad protects matras in compact rows)
    const padErase = 2;
    for (let r = 0; r <= nRows; r++) {
      const ry = rowYs[r];
      for (let c = 0; c < nCols; c++) {
        if (!hBorder[r][c]) continue;
        for (let yy = Math.max(0, ry - padErase); yy <= Math.min(H - 1, ry + padErase); yy++) {
          for (let xx = Math.max(0, colXs[c] - padErase); xx <= Math.min(W - 1, colXs[c + 1] + padErase); xx++) {
            cleanGray[yy * W + xx] = 250;
          }
        }
      }
    }
    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c <= nCols; c++) {
        if (!vBorder[r][c]) continue;
        const cx = colXs[c];
        for (let yy = Math.max(0, rowYs[r] - padErase); yy <= Math.min(H - 1, rowYs[r + 1] + padErase); yy++) {
          for (let xx = Math.max(0, cx - padErase); xx <= Math.min(W - 1, cx + padErase); xx++) {
            cleanGray[yy * W + xx] = 250;
          }
        }
      }
    }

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
        const cropBoxes = extractCellLineCrops(cleanGray, W, x0Cell + 2, y0Cell + 2, x1Cell - 2, y1Cell - 2);

        cells.push({ row: r, col: c, rowSpan, colSpan, cellBox, cropBoxes });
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
