import { describe, expect, it } from "vitest";
import { computeAdaptiveInkThreshold, detectTables } from "../table";

function drawHLine(
  gray: Float32Array,
  W: number,
  y: number,
  x0: number,
  x1: number,
  val = 40,
  gapEvery = 0,
  gapSize = 0,
  slopePerPx = 0
) {
  for (let x = x0; x <= x1; x++) {
    if (gapEvery > 0 && (x - x0) % gapEvery >= gapEvery - gapSize) continue;
    const yy = Math.round(y + (x - x0) * slopePerPx);
    if (yy >= 0 && yy * W + x < gray.length) {
      gray[yy * W + x] = val;
    }
  }
}

function drawVLine(
  gray: Float32Array,
  W: number,
  x: number,
  y0: number,
  y1: number,
  val = 40,
  gapEvery = 0,
  gapSize = 0
) {
  for (let y = y0; y <= y1; y++) {
    if (gapEvery > 0 && (y - y0) % gapEvery >= gapEvery - gapSize) continue;
    gray[y * W + x] = val;
  }
}

describe("detectTables adaptive & relaxed border detection", () => {
  it("detects a standard 3x3 bordered table and preserves merged cells", () => {
    const W = 500,
      H = 300;
    const gray = new Float32Array(W * H).fill(250);
    const ys = [40, 100, 160, 220];
    const xs = [40, 180, 320, 460];

    for (const y of ys) drawHLine(gray, W, y, xs[0], xs[3], 40);
    // Outer left/right borders across all rows
    drawVLine(gray, W, xs[0], ys[0], ys[3], 40);
    drawVLine(gray, W, xs[3], ys[0], ys[3], 40);
    // Internal vertical dividers: omit xs[1] in row 0 so row 0 has a colSpan=2 merged header
    drawVLine(gray, W, xs[1], ys[1], ys[3], 40);
    drawVLine(gray, W, xs[2], ys[0], ys[3], 40);

    const { tables } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);
    expect(tables[0].rows).toBe(3);
    expect(tables[0].cols).toBe(3);
    const mergedHeader = tables[0].cells.find((c) => c.row === 0 && c.col === 0);
    expect(mergedHeader?.colSpan).toBe(2);
  });

  it("detects compact single-row multi-column and two-row bordered schedules", () => {
    const W = 500,
      H = 260;
    const gray = new Float32Array(W * H).fill(250);

    // 1-row x 3-col schedule (only 2 horizontal borders)
    drawHLine(gray, W, 30, 40, 460, 50);
    drawHLine(gray, W, 80, 40, 460, 50);
    for (const x of [40, 180, 320, 460]) drawVLine(gray, W, x, 30, 80, 50);

    // 2-row x 2-col compact schedule below
    for (const y of [130, 175, 220]) drawHLine(gray, W, y, 40, 460, 50);
    for (const x of [40, 250, 460]) drawVLine(gray, W, x, 130, 220, 50);

    const { tables } = detectTables(gray, W, H);
    expect(tables).toHaveLength(2);
    expect(tables[0].rows).toBe(1);
    expect(tables[0].cols).toBe(3);
    expect(tables[1].rows).toBe(2);
    expect(tables[1].cols).toBe(2);
  });

  it("detects light/faded borders and dim phone captures using adaptive luminance percentiles", () => {
    const W = 500,
      H = 240;
    // Dim phone capture: paper ~205, faded gray border ~165 (would fail if paper/ink contrast wasn't adaptive)
    const dim = new Float32Array(W * H).fill(205);
    for (const y of [40, 110, 180]) drawHLine(dim, W, y, 40, 460, 165);
    for (const x of [40, 250, 460]) drawVLine(dim, W, x, 40, 180, 165);

    const { inkThr } = computeAdaptiveInkThreshold(dim);
    expect(inkThr).toBeGreaterThan(165);
    expect(inkThr).toBeLessThan(205);

    const dimRes = detectTables(dim, W, H);
    expect(dimRes.tables).toHaveLength(1);
    expect(dimRes.tables[0].rows).toBe(2);
    expect(dimRes.tables[0].cols).toBe(2);

    // Bright paper (250) with very light gray border (210, > old 185 cutoff)
    const faded = new Float32Array(W * H).fill(250);
    for (const y of [40, 110, 180]) drawHLine(faded, W, y, 40, 460, 210);
    for (const x of [40, 250, 460]) drawVLine(faded, W, x, 40, 180, 210);

    const fadedRes = detectTables(faded, W, H);
    expect(fadedRes.tables).toHaveLength(1);
    expect(fadedRes.tables[0].rows).toBe(2);
    expect(fadedRes.tables[0].cols).toBe(2);
  });

  it("handles faded 4px gaps, residual sub-degree tilt, and partial column dividers (minRowsForCol = 1)", () => {
    const W = 500,
      H = 280;
    const gray = new Float32Array(W * H).fill(250);
    const ys = [40, 100, 160, 220];
    // Slight residual 0.3° tilt (~2px drift across 420px) + 4px faded gaps every 30px
    const slope = Math.tan((0.3 * Math.PI) / 180);
    for (const y of ys) drawHLine(gray, W, y, 40, 460, 60, 30, 4, slope);

    // Outer borders with 3px gaps every 24px
    drawVLine(gray, W, 40, ys[0], ys[3] + 2, 60, 24, 3);
    drawVLine(gray, W, 460, ys[0], ys[3] + 2, 60, 24, 3);
    // Partial column divider present in ONLY 1 row of a 3-row table
    drawVLine(gray, W, 250, ys[2], ys[3] + 2, 60);

    const { tables } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);
    expect(tables[0].rows).toBe(3);
    expect(tables[0].cols).toBe(2);
  });

  it("rejects plain 1x1 rectangular frames and non-tabular text lines", () => {
    const W = 500,
      H = 260;
    const frameOnly = new Float32Array(W * H).fill(250);
    // Simple 1x1 outer page border / stamp box
    drawHLine(frameOnly, W, 20, 30, 470, 40);
    drawHLine(frameOnly, W, 240, 30, 470, 40);
    drawVLine(frameOnly, W, 30, 20, 240, 40);
    drawVLine(frameOnly, W, 470, 20, 240, 40);

    expect(detectTables(frameOnly, W, H).tables).toHaveLength(0);
  });

  it("records cropClampedY for tight table cells and leaves unclamped cells false", () => {
    const W = 400,
      H = 220;
    const gray = new Float32Array(W * H).fill(250);
    // Row 0: y=20..90 (tall cell, 70px), Row 1: y=90..116 (tight cell, 26px)
    const ys = [20, 90, 116];
    const xs = [40, 200, 360];
    for (const y of ys) drawHLine(gray, W, y, xs[0], xs[2], 30);
    for (const x of xs) drawVLine(gray, W, x, ys[0], ys[2], 30);

    // Unclamped ink centered in Row 0, Col 0 (y=48..60, inkH=13, py=3 -> 45..63 inside 21..89)
    for (let y = 48; y <= 60; y++) {
      for (let x = 80; x <= 140; x++) gray[y * W + x] = 30;
    }
    // Tight ink in Row 1, Col 0 touching cell bounds (y=93..113, inkH=21, py=5 -> 88..118 clamped to 91..115)
    for (let y = 93; y <= 113; y++) {
      for (let x = 80; x <= 140; x++) gray[y * W + x] = 30;
    }

    const { tables } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);
    const unclampedCell = tables[0].cells.find((c) => c.row === 0 && c.col === 0);
    const clampedCell = tables[0].cells.find((c) => c.row === 1 && c.col === 0);
    expect(unclampedCell?.cropBoxes).toHaveLength(1);
    expect(unclampedCell?.cropClampedY).toEqual([false]);
    expect(clampedCell?.cropBoxes).toHaveLength(1);
    expect(clampedCell?.cropClampedY).toEqual([true]);
  });

  it("extracts faint handwritten ink inside a table cell on a wide-spread tinted scan while keeping blank cells empty", () => {
    const W = 500;
    const H = 400;
    const gray = new Float32Array(W * H);

    // Wide-spread tinted scan: >50% shaded outer region (~175) pushes p50 down while p85/p90 stay bright (~236),
    // so page-wide computeAdaptiveInkThreshold lowers inkThr (~176) below faint cell ink (~196)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (y < 210) {
          gray[y * W + x] = 175;
        } else {
          // Subtle ±4 paper grain around 236 inside the table area
          const grain = ((x * 7 + y * 13) % 9) - 4;
          gray[y * W + x] = 236 + grain;
        }
      }
    }

    // 2x2 bordered table in the lower region (y=230..360, x=40..460)
    const ys = [230, 295, 360];
    const xs = [40, 250, 460];
    for (const y of ys) drawHLine(gray, W, y, xs[0], xs[2], 35);
    for (const x of xs) drawVLine(gray, W, x, ys[0], ys[2], 35);

    const { inkThr } = computeAdaptiveInkThreshold(gray);
    const pageCellThr = Math.min(220, inkThr + 10);
    // Faint handwritten ink at luminance 196 is lighter than pageCellThr (~186), so page-wide threshold alone misses it
    const faintInkLum = 196;
    expect(faintInkLum).toBeGreaterThan(pageCellThr);
    expect(236 - faintInkLum).toBeGreaterThanOrEqual(30);

    // Row 0, Col 0: faint handwritten entry
    for (let y = 256; y <= 268; y++) {
      for (let x = 90; x <= 180; x++) {
        if ((x + y) % 3 !== 0) gray[y * W + x] = faintInkLum;
      }
    }
    // Row 0, Col 1 & Row 1, Col 0 & Row 1, Col 1: truly blank (only ±4 paper grain)

    const { tables } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);

    const faintCell = tables[0].cells.find((c) => c.row === 0 && c.col === 0);
    const blankCell1 = tables[0].cells.find((c) => c.row === 0 && c.col === 1);
    const blankCell2 = tables[0].cells.find((c) => c.row === 1 && c.col === 0);
    const blankCell3 = tables[0].cells.find((c) => c.row === 1 && c.col === 1);

    expect(faintCell?.cropBoxes).toHaveLength(1);
    expect(blankCell1?.cropBoxes).toHaveLength(0);
    expect(blankCell2?.cropBoxes).toHaveLength(0);
    expect(blankCell3?.cropBoxes).toHaveLength(0);
  });
});
