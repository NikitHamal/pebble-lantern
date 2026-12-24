import { describe, expect, it } from "vitest";
import { computeAdaptiveInkThreshold, detectTables, extractCellLineCrops } from "../table";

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

  it("extractCellLineCrops splits two stacked lines separated by a 3px gap", () => {
    const W = 200,
      H = 100;
    const gray = new Float32Array(W * H).fill(250);
    // Cell interior: x=10..180, y=10..80
    // Line 1: y=20..33 (14px), 3px white gap: y=34..36, Line 2: y=37..50 (14px)
    for (let y = 20; y <= 33; y++) {
      for (let x = 25; x <= 155; x++) gray[y * W + x] = 30;
    }
    for (let y = 37; y <= 50; y++) {
      for (let x = 25; x <= 155; x++) gray[y * W + x] = 30;
    }

    const { cropBoxes, cropClampedY } = extractCellLineCrops(gray, W, 10, 10, 180, 80, 195);
    expect(cropBoxes).toHaveLength(2);
    expect(cropClampedY).toEqual([false, false]);
    expect(cropBoxes[0][1] + cropBoxes[0][3]).toBeLessThanOrEqual(42);
    expect(cropBoxes[1][1]).toBeGreaterThanOrEqual(32);
  });

  it("extractCellLineCrops splits two stacked lines bridged by one stray dark pixel", () => {
    const W = 200,
      H = 100;
    const gray = new Float32Array(W * H).fill(250);
    // Line 1: y=18..31 (14px), 4px gap: y=32..35 with a single stray dark pixel at (90, 33), Line 2: y=36..49 (14px)
    for (let y = 18; y <= 31; y++) {
      for (let x = 20; x <= 160; x++) gray[y * W + x] = 30;
    }
    for (let y = 36; y <= 49; y++) {
      for (let x = 20; x <= 160; x++) gray[y * W + x] = 30;
    }
    // Single stray dark pixel right in the middle of the gap
    gray[33 * W + 90] = 20;

    const { cropBoxes } = extractCellLineCrops(gray, W, 10, 10, 180, 80, 195);
    expect(cropBoxes).toHaveLength(2);
    expect(cropBoxes[0][3]).toBeLessThan(26);
    expect(cropBoxes[1][3]).toBeLessThan(26);
  });

  it("splits tall table cell crops without a pure white gap via soft-valley fallback and preserves cropClampedY", () => {
    const W = 400,
      H = 220;
    const gray = new Float32Array(W * H).fill(250);
    const ys = [20, 106, 180];
    const xs = [40, 220, 360];
    for (const y of ys) drawHLine(gray, W, y, xs[0], xs[2], 30);
    for (const x of xs) drawVLine(gray, W, x, ys[0], ys[2], 30);

    // Row 0, Col 0 spans y=20..106 (interior y=22..104):
    // Line 1: y=24..45 (22px, tight to top border -> clampedY = true)
    // Soft valley (no pure white gap): y=46..50 with 10px-wide touching descender strokes (above minRowInk!)
    // Line 2: y=51..74 (24px, plenty of room to bottom border y=104 -> clampedY = false)
    for (let y = 24; y <= 45; y++) {
      for (let x = 60; x <= 200; x++) {
        if ((x - 60) % 6 < 3) gray[y * W + x] = 30;
      }
    }
    for (let y = 46; y <= 50; y++) {
      for (let x = 110; x <= 119; x++) gray[y * W + x] = 45;
    }
    for (let y = 51; y <= 74; y++) {
      for (let x = 60; x <= 200; x++) {
        if ((x - 60) % 6 < 3) gray[y * W + x] = 30;
      }
    }

    const { tables } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);
    const tallCell = tables[0].cells.find((c) => c.row === 0 && c.col === 0)!;
    expect(tallCell.cropBoxes).toHaveLength(2);
    // First line is close to the top border (clamped), second line has ample vertical room (unclamped)
    expect(tallCell.cropClampedY).toEqual([true, false]);
    expect(tallCell.cropBoxes[0][3]).toBeLessThan(40);
    expect(tallCell.cropBoxes[1][3]).toBeLessThan(40);
  });

  it("keeps single-line Devanagari table cells with floating top matras and descenders intact", () => {
    const W = 220,
      H = 100;
    const gray = new Float32Array(W * H).fill(250);
    // Floating top matra (5px, y=22..26), 3px gap (y=27..29), main line body (22px, y=30..51),
    // 3px gap (y=52..54), lower vowel sign (5px, y=55..59) => total 38px > 34px soft-valley check
    for (let y = 22; y <= 26; y++) {
      for (let x = 65; x <= 82; x++) gray[y * W + x] = 30;
    }
    for (let y = 30; y <= 51; y++) {
      for (let x = 24; x <= 190; x++) gray[y * W + x] = 30;
    }
    for (let y = 55; y <= 59; y++) {
      for (let x = 100; x <= 116; x++) gray[y * W + x] = 30;
    }

    const { cropBoxes } = extractCellLineCrops(gray, W, 10, 10, 205, 85, 195);
    expect(cropBoxes).toHaveLength(1);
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

  it("keeps single-line Devanagari table cells from 40px to 90px tall intact on high-resolution canvases while splitting stacked two-line cells with non-zero vertical overlap", () => {
    const W = 1800;
    const H = 2200;
    const gray = new Float32Array(W * H).fill(250);

    // 3x2 bordered table on a high-res canvas:
    // Row 0 (h=130): Col 0 has a 48px single Devanagari line; Col 1 has an 88px single Devanagari line
    // Row 1 (h=130): Col 0 has a 68px single Devanagari line; Col 1 is empty
    // Row 2 (h=220): Col 0 has two stacked 68px lines bridged by a narrow touching stroke (total 148px)
    const ys = [120, 250, 380, 600];
    const xs = [120, 880, 1640];
    for (const y of ys) drawHLine(gray, W, y, xs[0], xs[2], 30);
    for (const x of xs) drawVLine(gray, W, x, ys[0], ys[3], 30);

    const paintCellDevanagari = (x0: number, x1: number, y0: number, lineH: number) => {
      const shiroStart = y0 + Math.round(lineH * 0.12);
      const shiroEnd = y0 + Math.round(lineH * 0.24) - 1;
      const dipStart = shiroEnd + 1;
      const dipEnd = y0 + Math.round(lineH * 0.42) - 1;
      const bodyStart = dipEnd + 1;
      const bodyEnd = y0 + lineH - 1;

      // Paint 3 Devanagari words separated by 24px word spaces so shirorekha bars are realistic word-length
      const wordW = Math.floor((x1 - x0 - 48) / 3);
      for (let w = 0; w < 3; w++) {
        const wx0 = x0 + w * (wordW + 24);
        const wx1 = wx0 + wordW;
        for (let y = shiroStart; y <= shiroEnd; y++) {
          for (let x = wx0; x <= wx1; x++) gray[y * W + x] = 25;
        }
        for (let sx = wx0 + 8; sx + 4 <= wx1 - 8; sx += 28) {
          for (let y = dipStart; y <= dipEnd; y++) {
            for (let x = sx; x < sx + 4; x++) gray[y * W + x] = 35;
          }
        }
        for (let y = bodyStart; y <= bodyEnd; y++) {
          for (let x = wx0; x <= wx1; x++) {
            if ((x - wx0) % 8 < 5) gray[y * W + x] = 35;
          }
        }
      }
    };

    // Single-line cells (48px, 88px, 68px)
    paintCellDevanagari(180, 760, 160, 48);
    paintCellDevanagari(940, 1520, 140, 88);
    paintCellDevanagari(180, 760, 280, 68);

    // Stacked two-line cell in Row 2 Col 0 (y=404..471 and y=484..551, bridged by a single 10px touching stroke)
    paintCellDevanagari(180, 760, 404, 68);
    for (let y = 472; y <= 483; y++) {
      for (let x = 420; x <= 429; x++) gray[y * W + x] = 45;
    }
    paintCellDevanagari(180, 760, 484, 68);

    const { tables } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);

    const cell48 = tables[0].cells.find((c) => c.row === 0 && c.col === 0)!;
    const cell88 = tables[0].cells.find((c) => c.row === 0 && c.col === 1)!;
    const cell68 = tables[0].cells.find((c) => c.row === 1 && c.col === 0)!;
    const stackedCell = tables[0].cells.find((c) => c.row === 2 && c.col === 0)!;

    expect(cell48.cropBoxes).toHaveLength(1);
    expect(cell88.cropBoxes).toHaveLength(1);
    expect(cell68.cropBoxes).toHaveLength(1);

    // Stacked two-line cell splits into 2 crops with non-zero vertical overlap
    expect(stackedCell.cropBoxes).toHaveLength(2);
    const [topCrop, botCrop] = stackedCell.cropBoxes;
    expect(topCrop[1] + topCrop[3]).toBeGreaterThan(botCrop[1]);

    // Direct extractCellLineCrops caller on the same high-res canvas also keeps 88px single-line cell intact
    const direct = extractCellLineCrops(gray, W, xs[1] + 2, ys[0] + 2, xs[2] - 2, ys[1] - 2, 195, 250);
    expect(direct.cropBoxes).toHaveLength(1);
  });

  it("erases 2px, 6px, 8px, and 10px borders cleanly on upright 2000x1200 3x3 tables with 0/9 false empty-cell crops and tight populated crops", () => {
    const W = 2000;
    const H = 1200;
    const x0 = 150;
    const x1 = W - 150;
    const y0 = 120;
    const y1 = H - 120;
    const xs = Array.from({ length: 4 }, (_, c) => Math.round(x0 + (c * (x1 - x0)) / 3));
    const ys = Array.from({ length: 4 }, (_, r) => Math.round(y0 + (r * (y1 - y0)) / 3));

    const buildThickTable = (borderPx: number, populate: boolean) => {
      const gray = new Float32Array(W * H).fill(248);
      const drawRect = (rx0: number, ry0: number, rx1: number, ry1: number, val: number) => {
        for (let y = Math.max(0, ry0); y <= Math.min(H - 1, ry1); y++) {
          for (let x = Math.max(0, rx0); x <= Math.min(W - 1, rx1); x++) {
            gray[y * W + x] = val;
          }
        }
      };
      for (const y of ys) drawRect(xs[0], y, xs[3] + borderPx - 1, y + borderPx - 1, 25);
      for (const x of xs) drawRect(x, ys[0], x + borderPx - 1, ys[3] + borderPx - 1, 25);
      if (populate) {
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            const cx = Math.round((xs[c] + xs[c + 1]) / 2);
            const cy = Math.round((ys[r] + ys[r + 1]) / 2);
            drawRect(cx - 50, cy - 10, cx + 50, cy + 10, 35);
          }
        }
      }
      return gray;
    };

    for (const borderPx of [2, 6, 8, 10]) {
      const emptyRes = detectTables(buildThickTable(borderPx, false), W, H);
      expect(emptyRes.tables).toHaveLength(1);
      expect(emptyRes.tables[0].cells).toHaveLength(9);
      for (const cell of emptyRes.tables[0].cells) {
        expect(cell.cropBoxes).toHaveLength(0);
      }

      const popRes = detectTables(buildThickTable(borderPx, true), W, H);
      expect(popRes.tables).toHaveLength(1);
      expect(popRes.tables[0].cells).toHaveLength(9);
      for (const cell of popRes.tables[0].cells) {
        expect(cell.cropBoxes).toHaveLength(1);
        expect(cell.cropClampedX).toEqual([false]);
        expect(cell.cropClampedY).toEqual([false]);
        const [, , cw, ch] = cell.cropBoxes[0];
        // Text ink is 101x21; padded crop should stay tight (~119x31), not inflated to cell dimensions
        expect(cw).toBeLessThan(160);
        expect(ch).toBeLessThan(60);
      }
    }
  });

  it("caps adaptive border erasure half-width to preserve shirorekha and matras in compact Devanagari rows", () => {
    const W = 500;
    const H = 200;
    const gray = new Float32Array(W * H).fill(250);
    // Compact 28px rows with 4px borders: y=30..33, y=58..61, y=86..89
    const ys = [30, 58, 86];
    const xs = [40, 250, 460];
    for (const y of ys) {
      for (let dy = 0; dy < 4; dy++) drawHLine(gray, W, y + dy, xs[0], xs[2] + 3, 25);
    }
    for (const x of xs) {
      for (let dx = 0; dx < 4; dx++) drawVLine(gray, W, x + dx, ys[0], ys[2] + 3, 25);
    }
    // Place Devanagari shirorekha + body + lower matra in Row 0 Col 0 (interior y=35..56)
    for (let y = 39; y <= 41; y++) {
      for (let x = 90; x <= 180; x++) gray[y * W + x] = 30;
    }
    for (let y = 42; y <= 50; y++) {
      for (let x = 90; x <= 180; x++) if ((x - 90) % 6 < 3) gray[y * W + x] = 35;
    }
    for (let y = 52; y <= 54; y++) {
      for (let x = 120; x <= 145; x++) gray[y * W + x] = 35;
    }

    const { tables, cleanGray } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);
    const cell = tables[0].cells.find((c) => c.row === 0 && c.col === 0)!;
    expect(cell.cropBoxes).toHaveLength(1);
    // Shirorekha (y=39) and lower matra (y=54) must still be dark in cleanGray
    expect(cleanGray[39 * W + 120]).toBeLessThan(100);
    expect(cleanGray[54 * W + 130]).toBeLessThan(100);
  });
});
