import { describe, expect, it } from "vitest";
import { computeAdaptiveInkThreshold, detectTables } from "../table";

// Reference baseline implementation (brute-force column-major band scanning matching PR #12 thresholds).
function baselineDetectTablesPebble(gray: Float32Array, W: number, H: number) {
  const cleanGray = new Float32Array(gray);
  const { inkThr, paperLum } = computeAdaptiveInkThreshold(gray);
  const dark = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) dark[i] = gray[i] < inkThr ? 1 : 0;

  const clusterPositions = (vals: number[], tol = 6): number[] => {
    if (!vals.length) return [];
    const sorted = [...vals].sort((a, b) => a - b);
    const out: number[] = [];
    let sum = sorted[0],
      cnt = 1,
      last = sorted[0];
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
  };

  const minHLine = Math.max(60, Math.floor(W * 0.18));
  const hRaw: { pos: number; start: number; end: number }[] = [];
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
          if (gap > 6) break;
        }
        x++;
      }
      const len = lastDark - start + 1;
      if (len >= minHLine && darkCount / len >= 0.72) hRaw.push({ pos: y, start, end: lastDark });
    }
  }
  if (hRaw.length < 2) return { tables: [], cleanGray };

  const hMerged: { pos: number; start: number; end: number; minPos: number; maxPos: number }[] = [];
  const sortedH = [...hRaw].sort((a, b) => a.pos - b.pos || a.start - b.start);
  const maxCollinearGap = Math.max(24, Math.floor(W * 0.08));
  for (const s of sortedH) {
    let merged = false;
    for (let k = hMerged.length - 1; k >= 0; k--) {
      const prev = hMerged[k];
      if (s.pos - prev.maxPos > 5) break;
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

  const hLines = hMerged
    .filter((s) => s.end - s.start + 1 >= Math.max(100, Math.floor(W * 0.28)))
    .sort((a, b) => a.pos - b.pos);
  if (hLines.length < 2) return { tables: [], cleanGray };

  const findVerticalLinesInBand = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    requireEndpoints = false
  ): number[] => {
    const bandH = y1 - y0 + 1;
    if (bandH < 14) return [];
    const minRun = Math.max(12, Math.floor(bandH * (requireEndpoints ? 0.78 : 0.5)));
    const xs: number[] = [];
    for (let x = x0; x <= x1; x++) {
      const xL = x > 0 ? x - 1 : x;
      const xR = x + 1 < W ? x + 1 : x;
      let bestRun = 0,
        bestDark = 0,
        bestStart = y1,
        bestEnd = y0,
        curStart = y0,
        curDark = 0,
        gap = 0,
        lastDarkY = y0,
        active = false;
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
          if (gap > 5) active = false;
        }
      }
      if (bestRun >= minRun && bestDark / Math.max(1, bestRun) >= 0.72) {
        if (!requireEndpoints || (bestStart <= y0 + 6 && bestEnd >= y1 - 6)) {
          xs.push(x);
        }
      }
    }
    return clusterPositions(xs, 6);
  };

  const hasHorizontalBorder = (y: number, x0: number, x1: number): boolean => {
    const sx = Math.min(x1, x0 + 3),
      ex = Math.max(sx, x1 - 3),
      span = ex - sx + 1;
    if (span < 6) return true;
    let bestRun = 0;
    for (let dy = -2; dy <= 2; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      const off = yy * W;
      let cur = 0,
        gap = 0;
      for (let x = sx; x <= ex; x++) {
        if (dark[off + x]) {
          cur++;
          gap = 0;
          if (cur > bestRun) bestRun = cur;
        } else {
          gap++;
          if (gap > 5) cur = 0;
        }
      }
    }
    return bestRun / span >= 0.68;
  };

  const hasVerticalBorder = (x: number, y0: number, y1: number): boolean => {
    const sy = Math.min(y1, y0 + 2),
      ey = Math.max(sy, y1 - 2),
      span = ey - sy + 1;
    if (span < 6) return true;
    let bestRun = 0;
    for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx >= W) continue;
      let cur = 0,
        gap = 0;
      for (let y = sy; y <= ey; y++) {
        if (dark[y * W + xx]) {
          cur++;
          gap = 0;
          if (cur > bestRun) bestRun = cur;
        } else {
          gap++;
          if (gap > 5) cur = 0;
        }
      }
    }
    return bestRun / span >= 0.68;
  };

  const used = new Uint8Array(hLines.length);
  const tables: {
    box: [number, number, number, number];
    rows: number;
    cols: number;
    rowYs: number[];
    colXs: number[];
    cellShapes: { row: number; col: number; rowSpan: number; colSpan: number }[];
  }[] = [];

  for (let i = 0; i < hLines.length; i++) {
    if (used[i]) continue;
    const groupIdx: number[] = [i];
    let gx0 = hLines[i].start,
      gx1 = hLines[i].end;
    for (let j = i + 1; j < hLines.length; j++) {
      if (used[j]) continue;
      const cand = hLines[j];
      const last = hLines[groupIdx[groupIdx.length - 1]];
      const overlap = Math.min(gx1, cand.end) - Math.max(gx0, cand.start);
      const minSpan = Math.min(gx1 - gx0, cand.end - cand.start);
      const dy = cand.pos - last.pos;
      if (overlap < 0.7 * minSpan || dy < 12 || dy > H * 0.6) continue;
      const vBetween = findVerticalLinesInBand(
        Math.max(0, Math.min(gx0, cand.start) - 4),
        Math.min(W - 1, Math.max(gx1, cand.end) + 4),
        last.pos,
        cand.pos,
        true
      );
      if (vBetween.length >= 2) {
        groupIdx.push(j);
        gx0 = Math.min(gx0, cand.start);
        gx1 = Math.max(gx1, cand.end);
      }
    }
    if (groupIdx.length < 2) continue;

    const rowYs = clusterPositions(
      groupIdx.map((idx) => hLines[idx].pos),
      6
    );
    const nRows = rowYs.length - 1;
    if (nRows < 1) continue;
    const y0 = rowYs[0],
      y1 = rowYs[rowYs.length - 1];

    const allVXs = [...findVerticalLinesInBand(Math.max(0, gx0 - 5), Math.min(W - 1, gx1 + 5), y0, y1, false)];
    for (let r = 0; r < nRows; r++) {
      for (const vx of findVerticalLinesInBand(
        Math.max(0, gx0 - 5),
        Math.min(W - 1, gx1 + 5),
        rowYs[r],
        rowYs[r + 1],
        true
      )) {
        allVXs.push(vx);
      }
    }
    const candXs = clusterPositions(allVXs, 6);
    const minRowsForCol = 1;
    const colXs = candXs.filter((vx) => {
      let count = 0;
      for (let r = 0; r < nRows; r++) if (hasVerticalBorder(vx, rowYs[r], rowYs[r + 1])) count++;
      return count >= minRowsForCol;
    });
    if (colXs.length < 2) continue;
    const nCols = colXs.length - 1;
    if (nRows * nCols < 2) continue;

    for (const idx of groupIdx) used[idx] = 1;

    const hBorder = Array.from({ length: nRows + 1 }, (_, r) =>
      Array.from({ length: nCols }, (_, c) =>
        r === 0 || r === nRows ? true : hasHorizontalBorder(rowYs[r], colXs[c], colXs[c + 1])
      )
    );
    const vBorder = Array.from({ length: nRows }, (_, r) =>
      Array.from({ length: nCols + 1 }, (_, c) =>
        c === 0 || c === nCols ? true : hasVerticalBorder(colXs[c], rowYs[r], rowYs[r + 1])
      )
    );

    const padErase = 2;
    for (let r = 0; r <= nRows; r++) {
      const ry = rowYs[r];
      for (let c = 0; c < nCols; c++) {
        if (!hBorder[r][c]) continue;
        for (let yy = Math.max(0, ry - padErase); yy <= Math.min(H - 1, ry + padErase); yy++) {
          for (let xx = Math.max(0, colXs[c] - padErase); xx <= Math.min(W - 1, colXs[c + 1] + padErase); xx++) {
            cleanGray[yy * W + xx] = paperLum;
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

    const visited = Array.from({ length: nRows }, () => Array(nCols).fill(false));
    const cellShapes: { row: number; col: number; rowSpan: number; colSpan: number }[] = [];
    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        if (visited[r][c]) continue;
        let colSpan = 1;
        while (c + colSpan < nCols && !visited[r][c + colSpan] && !vBorder[r][c + colSpan]) colSpan++;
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
          for (let cc = c; cc < c + colSpan; cc++) visited[rr][cc] = true;
        }
        cellShapes.push({ row: r, col: c, rowSpan, colSpan });
      }
    }
    tables.push({
      box: [colXs[0], y0, colXs[colXs.length - 1] - colXs[0], y1 - y0],
      rows: nRows,
      cols: nCols,
      rowYs,
      colXs,
      cellShapes,
    });
  }
  return { tables, cleanGray };
}

function drawInk(pixels: Float32Array, W: number, x0: number, y0: number, w: number, h: number) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) pixels[y * W + x] = 30;
  }
}

function assertMatchesBaseline(pixels: Float32Array, W: number, H: number) {
  const actual = detectTables(pixels.slice(), W, H);
  const expected = baselineDetectTablesPebble(pixels, W, H);
  expect(actual.tables.length).toBe(expected.tables.length);
  for (let i = 0; i < expected.tables.length; i++) {
    expect(actual.tables[i].box).toEqual(expected.tables[i].box);
    expect(actual.tables[i].rows).toBe(expected.tables[i].rows);
    expect(actual.tables[i].cols).toBe(expected.tables[i].cols);
    expect(actual.tables[i].rowYs).toEqual(expected.tables[i].rowYs);
    expect(actual.tables[i].colXs).toEqual(expected.tables[i].colXs);
    expect(
      actual.tables[i].cells.map(({ row, col, rowSpan, colSpan }) => ({ row, col, rowSpan, colSpan }))
    ).toEqual(expected.tables[i].cellShapes);
  }
  expect(actual.cleanGray).toEqual(expected.cleanGray);
  return actual;
}

describe("detectTables vertical run precomputation equivalence and performance", () => {
  it("matches baseline bit-for-bit on a 0-table ruled page", () => {
    const W = 600,
      H = 500;
    const pixels = new Float32Array(W * H).fill(250);
    for (let i = 0; i < 12; i++) {
      const y = 30 + i * 35;
      for (let x = 40; x <= 560; x++) pixels[y * W + x] = 30;
    }
    const res = assertMatchesBaseline(pixels, W, H);
    expect(res.tables).toEqual([]);
  });

  it("matches baseline bit-for-bit on 2x2 and 4x5 bordered tables with cell ink", () => {
    const W = 800,
      H = 600;
    const build = (xs: number[], ys: number[]) => {
      const pixels = new Float32Array(W * H).fill(250);
      for (const y of ys) for (let x = xs[0]; x <= xs[xs.length - 1]; x++) pixels[y * W + x] = 20;
      for (const x of xs) for (let y = ys[0]; y <= ys[ys.length - 1]; y++) pixels[y * W + x] = 20;
      for (let r = 0; r < ys.length - 1; r++) {
        for (let c = 0; c < xs.length - 1; c++) {
          drawInk(pixels, W, xs[c] + 12, ys[r] + 14, 24, 10);
        }
      }
      return pixels;
    };

    const res2x2 = assertMatchesBaseline(build([40, 320, 620], [40, 140, 240]), W, H);
    expect(res2x2.tables).toHaveLength(1);
    expect(res2x2.tables[0]).toMatchObject({ rows: 2, cols: 2 });

    const res4x5 = assertMatchesBaseline(build([40, 180, 320, 460, 600, 740], [40, 130, 220, 310, 400]), W, H);
    expect(res4x5.tables).toHaveLength(1);
    expect(res4x5.tables[0]).toMatchObject({ rows: 4, cols: 5 });
  });

  it("matches baseline bit-for-bit on merged colSpan and rowSpan cells", () => {
    const W = 700,
      H = 500;
    const pixels = new Float32Array(W * H).fill(250);
    const xs = [50, 220, 420, 620];
    const ys = [40, 140, 240, 340];

    // Draw horizontal borders except row 2 col 0 (creating a rowSpan=2 in col 0, rows 1..2)
    for (let r = 0; r < ys.length; r++) {
      for (let c = 0; c < xs.length - 1; c++) {
        if (r === 2 && c === 0) continue;
        for (let x = xs[c]; x <= xs[c + 1]; x++) pixels[ys[r] * W + x] = 25;
      }
    }
    // Draw vertical borders except row 0 col 1 (creating a colSpan=2 in row 0, cols 0..1)
    for (let c = 0; c < xs.length; c++) {
      for (let r = 0; r < ys.length - 1; r++) {
        if (r === 0 && c === 1) continue;
        for (let y = ys[r]; y <= ys[r + 1]; y++) pixels[y * W + xs[c]] = 25;
      }
    }
    drawInk(pixels, W, 80, 165, 60, 12);
    drawInk(pixels, W, 80, 275, 60, 12);

    const res = assertMatchesBaseline(pixels, W, H);
    expect(res.tables).toHaveLength(1);
    expect(res.tables[0].cells).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 0, col: 0, rowSpan: 1, colSpan: 2 }),
        expect.objectContaining({ row: 1, col: 0, rowSpan: 2, colSpan: 1 }),
      ])
    );
  });

  it("matches baseline bit-for-bit on vertical borders with 2-pixel anti-aliasing gaps", () => {
    const W = 640,
      H = 420;
    const pixels = new Float32Array(W * H).fill(250);
    const xs = [40, 240, 440, 600];
    const ys = [40, 140, 240, 340];

    for (const y of ys) {
      for (let x = xs[0]; x <= xs[xs.length - 1]; x++) pixels[y * W + x] = 20;
    }
    for (const x of xs) {
      for (let y = ys[0]; y <= ys[ys.length - 1]; y++) {
        if ((y - ys[0]) % 25 === 10 || (y - ys[0]) % 25 === 11) continue;
        pixels[y * W + x] = 20;
      }
    }
    for (let y = ys[0]; y <= ys[ys.length - 1]; y++) {
      if ((y - ys[0]) % 10 >= 7) continue;
      pixels[y * W + 140] = 20;
    }

    const res = assertMatchesBaseline(pixels, W, H);
    expect(res.tables).toHaveLength(1);
    expect(res.tables[0]).toMatchObject({ rows: 3, cols: 3 });
  });

  it("finishes within budget on a 1600x2400 page with 40 ruled lines", () => {
    const W = 1600,
      H = 2400;
    const pixels = new Float32Array(W * H).fill(250);
    const top = 120,
      bottom = H - 120;
    const step = Math.floor((bottom - top) / 39);
    const x0 = Math.floor(W * 0.08),
      x1 = Math.floor(W * 0.92);
    for (let i = 0; i < 40; i++) {
      const y = top + i * step;
      for (let dy = 0; dy < 2; dy++) {
        const off = (y + dy) * W;
        for (let x = x0; x <= x1; x++) pixels[off + x] = 40;
      }
    }

    detectTables(pixels, W, H);
    const t0 = performance.now();
    const res = detectTables(pixels, W, H);
    const elapsedMs = performance.now() - t0;

    expect(res.tables).toEqual([]);
    expect(elapsedMs).toBeLessThan(250);

    for (let s = 0; s < 5; s++) {
      const sx = 200 + s * 250;
      for (let y = 130; y < 150; y++) pixels[y * W + sx] = 40;
    }
    const t1 = performance.now();
    const resWithStrokes = detectTables(pixels, W, H);
    const elapsedWithStrokesMs = performance.now() - t1;

    expect(resWithStrokes.tables).toEqual([]);
    expect(elapsedWithStrokesMs).toBeLessThan(250);
  });

  it("keeps separate crops for multi-line cells even when a short stray band (< 9px) is present", () => {
    const W = 500,
      H = 300;
    const pixels = new Float32Array(W * H).fill(250);
    const xs = [40, 260, 460];
    const ys = [30, 160, 260];

    for (const y of ys) for (let x = xs[0]; x <= xs[2]; x++) pixels[y * W + x] = 25;
    for (const x of xs) for (let y = ys[0]; y <= ys[2]; y++) pixels[y * W + x] = 25;

    // Cell (0, 0) spans y=30..160:
    // - Short stray band (7px tall) at y=42..48
    // - Line 1 (12px tall) at y=58..69
    // - Line 2 (12px tall) at y=98..109
    drawInk(pixels, W, 70, 42, 30, 7);
    drawInk(pixels, W, 70, 58, 120, 12);
    drawInk(pixels, W, 70, 98, 120, 12);

    // Cell (0, 1) spans y=30..160:
    // Single substantial line (12px tall) + one short matra band (7px tall) -> must stay 1 combined crop
    drawInk(pixels, W, 290, 52, 40, 7);
    drawInk(pixels, W, 290, 68, 120, 12);

    const { tables } = detectTables(pixels, W, H);
    expect(tables).toHaveLength(1);

    const multiLineCell = tables[0].cells.find((c) => c.row === 0 && c.col === 0)!;
    expect(multiLineCell.cropBoxes).toHaveLength(2);
    // First crop covers stray band + line 1, second crop covers line 2
    expect(multiLineCell.cropBoxes[0][1]).toBeLessThan(50);
    expect(multiLineCell.cropBoxes[1][1]).toBeGreaterThan(85);

    const singleLineWithMatra = tables[0].cells.find((c) => c.row === 0 && c.col === 1)!;
    expect(singleLineWithMatra.cropBoxes).toHaveLength(1);
  });

  it("sets cropClampedX to true when horizontal padding hits narrow cell borders and false otherwise", () => {
    const W = 420;
    const H = 200;
    const pixels = new Float32Array(W * H).fill(250);
    // Col 0: narrow 24px cell (x=40..64), Col 1: wide 260px cell (x=64..324)
    // Row 0: tall 80px cell (y=30..110) so vertical padding is unclamped in both cells
    const xs = [40, 64, 324];
    const ys = [30, 110, 170];
    for (const y of ys) for (let x = xs[0]; x <= xs[2]; x++) pixels[y * W + x] = 25;
    for (const x of xs) for (let y = ys[0]; y <= ys[2]; y++) pixels[y * W + x] = 25;

    // Narrow cell (0, 0): ink x=46..58, y=60..77 (inkH=18 -> px=8 -> rawBx0=38 < 41, rawBx1=66 > 63 -> clampedX=true, clampedY=false)
    drawInk(pixels, W, 46, 60, 13, 18);
    // Wide cell (0, 1): ink x=150..210, y=60..77 (inkH=18 -> px=8 -> 142..218 inside 65..323 -> clampedX=false, clampedY=false)
    drawInk(pixels, W, 150, 60, 61, 18);

    const { tables } = detectTables(pixels, W, H);
    expect(tables).toHaveLength(1);

    const narrowCell = tables[0].cells.find((c) => c.row === 0 && c.col === 0);
    const wideCell = tables[0].cells.find((c) => c.row === 0 && c.col === 1);

    expect(narrowCell?.cropBoxes).toHaveLength(1);
    expect(narrowCell?.cropClampedX).toEqual([true]);
    expect(narrowCell?.cropClampedY).toEqual([false]);

    expect(wideCell?.cropBoxes).toHaveLength(1);
    expect(wideCell?.cropClampedX).toEqual([false]);
    expect(wideCell?.cropClampedY).toEqual([false]);
  });
});
