import { describe, expect, it } from "vitest";
import {
  applySoftBlurBoost,
  estimateSkewAngle,
  flatten,
  mergeRows,
  readingOrder,
  rotateGray,
  shouldSuppressRed,
  splitWideBox,
  suppressRedMarks,
  unrotateBox,
  type Box,
} from "../detect";

describe("suppressRedMarks & mode gating", () => {
  it("preserves crimson/red headers by default (suppress=false) and suppresses only when opted in", () => {
    const w = 10,
      h = 10;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      // White paper background
      rgba[i * 4] = 250;
      rgba[i * 4 + 1] = 250;
      rgba[i * 4 + 2] = 250;
      rgba[i * 4 + 3] = 255;
    }
    // Draw a 5-pixel crimson Nepali header stroke (r=180, g=30, b=30) -> lum ~ 75 (5% coverage < 18%)
    for (let x = 2; x < 7; x++) {
      const i = 5 * w + x;
      rgba[i * 4] = 180;
      rgba[i * 4 + 1] = 30;
      rgba[i * 4 + 2] = 30;
    }
    // Draw blue and black ink pixels
    const blueIdx = 2 * w + 3;
    rgba[blueIdx * 4] = 20;
    rgba[blueIdx * 4 + 1] = 45;
    rgba[blueIdx * 4 + 2] = 150;
    const blackIdx = 2 * w + 6;
    rgba[blackIdx * 4] = 25;
    rgba[blackIdx * 4 + 1] = 25;
    rgba[blackIdx * 4 + 2] = 25;

    const defaultGray = suppressRedMarks(rgba, w, h);
    const suppressedGray = suppressRedMarks(rgba, w, h, true);

    // Default preserves red text as dark ink (~75)
    expect(defaultGray[5 * w + 4]).toBeLessThan(90);
    // Opt-in red suppression lifts red pixel to its red channel (180)
    expect(suppressedGray[5 * w + 4]).toBe(180);
    // Blue and black ink remain dark under opt-in red suppression
    expect(suppressedGray[blueIdx]).toBeLessThan(65);
    expect(suppressedGray[blackIdx]).toBeLessThan(35);
  });

  it("does not suppress dense pink/red backgrounds above 18% coverage even when suppress=true", () => {
    const w = 10,
      h = 10;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      // Pink security pattern across entire page (100% red coverage >= 18%)
      rgba[i * 4] = 235;
      rgba[i * 4 + 1] = 190;
      rgba[i * 4 + 2] = 195;
      rgba[i * 4 + 3] = 255;
    }
    const defaultGray = suppressRedMarks(rgba, w, h, false);
    const optedInGray = suppressRedMarks(rgba, w, h, true);
    expect(optedInGray[0]).toBeCloseTo(defaultGray[0], 4);
  });

  it("gates red suppression strictly to explicit notebook mode and never activates on auto", () => {
    expect(shouldSuppressRed("auto")).toBe(false);
    expect(shouldSuppressRed("auto", true)).toBe(false);
    expect(shouldSuppressRed("auto", false)).toBe(false);
    expect(shouldSuppressRed("line")).toBe(false);
    expect(shouldSuppressRed("scene")).toBe(false);
    expect(shouldSuppressRed("notebook")).toBe(true);
    expect(shouldSuppressRed("notebook", true)).toBe(true);
    expect(shouldSuppressRed("notebook", false)).toBe(false);
  });
});

describe("applySoftBlurBoost", () => {
  it("gently increases midtone separation without clipping faint strokes or highlights", () => {
    const rgba = new Uint8ClampedArray([
      20, 20, 20, 255, // dark ink
      100, 100, 100, 255, // darker midtone
      160, 160, 160, 255, // lighter midtone
      215, 215, 215, 255, // faint stroke / light tint
      235, 235, 235, 200, // near-white highlight with custom alpha
    ]);
    const boosted = applySoftBlurBoost(rgba);

    // Midtone separation increases gently (160 - 100 = 60 -> wider gap)
    expect(boosted[8] - boosted[4]).toBeGreaterThan(60);
    // No hard clipping on dark ink or faint highlights (unlike 1.32x linear clipping)
    expect(boosted[0]).toBeGreaterThan(0);
    expect(boosted[12]).toBeLessThan(255);
    expect(boosted[16]).toBeLessThan(255);
    // Strictly monotonic
    expect(boosted[0]).toBeLessThan(boosted[4]);
    expect(boosted[4]).toBeLessThan(boosted[8]);
    expect(boosted[8]).toBeLessThan(boosted[12]);
    expect(boosted[12]).toBeLessThan(boosted[16]);
    // Preserves alpha channel
    expect(boosted[19]).toBe(200);
  });
});

describe("multi-scale flatten", () => {
  it("suppresses uneven lighting and faint watermark noise while preserving faint ballpoint ink", () => {
    const w = 120,
      h = 80;
    const gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Uneven shadow gradient from 170 on left to 240 on right + faint watermark oscillation
        const bg = 170 + (70 * x) / w;
        const watermark = (x + y) % 6 === 0 ? -12 : 0;
        gray[y * w + x] = bg + watermark;
      }
    }
    // Draw faint blue-ballpoint-like stroke (75 luminance below local paper)
    for (let x = 30; x < 90; x++) {
      for (let y = 38; y <= 40; y++) {
        gray[y * w + x] -= 75;
      }
    }

    const { fl } = flatten(gray, w, h, true);
    expect(fl).toBeInstanceOf(Uint8Array);
    // Paper on shaded left and bright right should both be normalized near ~245-255
    expect(fl[10 * w + 15]).toBeGreaterThan(235);
    expect(fl[10 * w + 105]).toBeGreaterThan(235);
    // Faint ballpoint stroke remains clearly dark (< 180)
    expect(fl[39 * w + 60]).toBeLessThan(180);
  });

  it("downsamples illumination on large pages (> 512 px), removes 1px speckles in place, and preserves thin strokes", () => {
    const w = 800,
      h = 600;
    const gray = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bg = 165 + Math.round((75 * x) / w);
        const watermark = (x + y) % 8 === 0 ? -10 : 0;
        gray[y * w + x] = Math.max(0, Math.min(255, bg + watermark));
      }
    }
    // Faint ballpoint stroke across center
    for (let x = 200; x < 600; x++) {
      for (let y = 298; y <= 300; y++) {
        gray[y * w + x] = Math.max(0, gray[y * w + x] - 75);
      }
    }
    // Isolated 1px dark dust speckle surrounded by paper
    gray[100 * w + 100] = 30;
    // 2px thin Devanagari matra dot (two adjacent dark pixels) must NOT be erased
    gray[120 * w + 100] = 40;
    gray[120 * w + 101] = 40;

    const res = flatten(gray, w, h, true);
    expect(res.fl).toBeInstanceOf(Uint8Array);
    expect("bg" in res).toBe(false);
    // Uneven lighting normalized on both shaded left and bright right
    expect(res.fl[40 * w + 60]).toBeGreaterThan(235);
    expect(res.fl[40 * w + 740]).toBeGreaterThan(235);
    // Faint ballpoint ink preserved
    expect(res.fl[299 * w + 400]).toBeLessThan(180);
    // Isolated 1px speckle removed
    expect(res.fl[100 * w + 100]).toBeGreaterThan(235);
    // 2px thin matra stroke preserved
    expect(res.fl[120 * w + 100]).toBeLessThan(180);
    expect(res.fl[120 * w + 101]).toBeLessThan(180);

    // Non-enhanced mode also returns Uint8Array and normalizes lighting
    const plain = flatten(gray, w, h, false);
    expect(plain.fl).toBeInstanceOf(Uint8Array);
    expect(plain.fl[40 * w + 60]).toBeGreaterThan(235);
    expect(plain.fl[299 * w + 400]).toBeLessThan(180);
  });

  it("produces a flatter pink security background than single-scale flatten while keeping red headers dark", () => {
    const w = 160,
      h = 100;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        // Broad shadow gradient + dense pink guilloche security pattern (>18% red coverage)
        const shadow = 0.78 + (0.22 * x) / w;
        const wave = Math.sin((x + y) * 0.7) > 0 ? 1 : 0.88;
        rgba[i * 4] = Math.round(240 * shadow * wave);
        rgba[i * 4 + 1] = Math.round(198 * shadow * wave);
        rgba[i * 4 + 2] = Math.round(205 * shadow * wave);
        rgba[i * 4 + 3] = 255;
      }
    }
    // Crimson official header stroke across y=24..27, x=40..120
    for (let y = 24; y <= 27; y++) {
      for (let x = 40; x < 120; x++) {
        const i = y * w + x;
        rgba[i * 4] = 175;
        rgba[i * 4 + 1] = 28;
        rgba[i * 4 + 2] = 28;
      }
    }

    const lum = suppressRedMarks(rgba, w, h, false);
    const single = flatten(lum, w, h, false).fl;
    const multi = flatten(lum, w, h, true).fl;

    // Measure background std dev in the bottom region (y=60..90, x=20..140) away from header
    const bgStats = (buf: ArrayLike<number>) => {
      const vals: number[] = [];
      for (let y = 60; y < 90; y++) {
        for (let x = 20; x < 140; x++) vals.push(buf[y * w + x]);
      }
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const variance = vals.reduce((a, v) => a + (v - mean) * (v - mean), 0) / vals.length;
      return { mean, std: Math.sqrt(variance) };
    };

    const sStats = bgStats(single);
    const mStats = bgStats(multi);

    // Multi-scale background is flatter (lower noise variance) than single-scale
    expect(mStats.std).toBeLessThan(sStats.std);
    // Red official header stroke stays clearly dark for OCR recognition
    expect(multi[25 * w + 80]).toBeLessThan(120);
  });
});

describe("automatic skew estimation & deskewing", () => {
  it("estimates skew within ~0.6 deg on a synthetically tilted multi-line document", () => {
    const w = 240,
      h = 180;
    const straight = new Float32Array(w * h).fill(250);
    // Draw 5 crisp horizontal text lines
    for (const y0 of [35, 60, 85, 110, 135]) {
      for (let y = y0; y < y0 + 5; y++) {
        for (let x = 30; x < 210; x++) {
          if ((x >> 2) % 3 !== 0) straight[y * w + x] = 40;
        }
      }
    }

    expect(estimateSkewAngle(straight, w, h, 10)).toBe(0);

    // Tilt clockwise by +4.5 degrees
    const tilted = rotateGray(straight, w, h, 4.5, 250);
    const est = estimateSkewAngle(tilted, w, h, 10);
    expect(est).toBeGreaterThan(3.7);
    expect(est).toBeLessThan(5.3);

    // Verify unrotateBox maps a deskewed box back near original coordinates
    const origBox: Box = [40, 80, 160, 14];
    const mapped = unrotateBox(origBox, w, h, -est);
    expect(mapped[2]).toBeGreaterThan(0);
    expect(mapped[3]).toBeGreaterThan(0);
    expect(mapped[0]).toBeGreaterThanOrEqual(0);
    expect(mapped[1]).toBeGreaterThanOrEqual(0);
  });

  it("estimates skew across ±12 degrees with default ±15 degree range and skips sub-0.5 degree tilt", () => {
    const w = 320,
      h = 240;
    const straight = new Float32Array(w * h).fill(250);
    for (const y0 of [45, 75, 105, 135, 165, 195]) {
      for (let y = y0; y < y0 + 5; y++) {
        for (let x = 45; x < 275; x++) {
          if ((x >> 2) % 3 !== 0) straight[y * w + x] = 35;
        }
      }
    }

    // Tiny 0.2 deg tilt should be skipped (returns 0) to avoid blurring clean PDFs
    const tiny = rotateGray(straight, w, h, 0.2, 250);
    expect(estimateSkewAngle(tiny, w, h)).toBe(0);

    // +11.5 deg tilt
    const plus11 = rotateGray(straight, w, h, 11.5, 250);
    const estPlus = estimateSkewAngle(plus11, w, h);
    expect(estPlus).toBeGreaterThan(10.5);
    expect(estPlus).toBeLessThan(12.5);

    // -12 deg tilt
    const minus12 = rotateGray(straight, w, h, -12, 250);
    const estMinus = estimateSkewAngle(minus12, w, h);
    expect(estMinus).toBeGreaterThan(-13.0);
    expect(estMinus).toBeLessThan(-11.0);
  });

  it("completes skew estimation on a 2200x1600 page within 150ms", () => {
    const w = 2200,
      h = 1600;
    const big = new Float32Array(w * h).fill(248);
    for (let y0 = 200; y0 < 1400; y0 += 120) {
      for (let y = y0; y < y0 + 18; y++) {
        for (let x = 200; x < 2000; x++) {
          if ((x >> 4) % 3 !== 0) big[y * w + x] = 40;
        }
      }
    }
    const t0 = performance.now();
    const angle = estimateSkewAngle(big, w, h);
    const elapsed = performance.now() - t0;
    expect(angle).toBe(0);
    expect(elapsed).toBeLessThan(150);
  });
});

describe("splitWideBox", () => {
  it("splits a wide line at a clean vertical whitespace gutter", () => {
    const w = 400,
      h = 40;
    const gray = new Float32Array(w * h).fill(250);
    // Left word [10..150], clean whitespace gutter [151..180], right word [181..380]
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x <= 150; x++) gray[y * w + x] = 40;
      for (let x = 181; x <= 380; x++) gray[y * w + x] = 40;
    }

    const pieces = splitWideBox(gray, w, h, [10, 10, 370, 20], 10); // maxWidth = 200
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    // Cut should fall inside the whitespace gutter [151..180]
    const cutX = pieces[0][0] + pieces[0][2];
    expect(cutX).toBeGreaterThanOrEqual(150);
    expect(cutX).toBeLessThanOrEqual(182);
    expect(pieces[1][0]).toBe(cutX); // non-overlapping gutter cut
  });

  it("falls back to lowest-ink overlap splitting when no pure whitespace gutter exists", () => {
    const w = 400,
      h = 40;
    const gray = new Float32Array(w * h).fill(250);
    // Continuous ink with a thin faint connecting line across [10..380]
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x <= 380; x++) {
        gray[y * w + x] = x >= 155 && x <= 165 ? (y === 20 ? 120 : 250) : 40;
      }
    }

    const pieces = splitWideBox(gray, w, h, [10, 10, 370, 20], 10); // maxWidth = 200
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    // Overlapping fallback: second piece starts before first piece ends
    expect(pieces[1][0]).toBeLessThan(pieces[0][0] + pieces[0][2]);
  });
});

describe("multi-column mergeRows & XY-cut readingOrder", () => {
  it("keeps multi-column label:value fields separated at gapH=0.8 while notebook gapH=2.2 merges them", () => {
    const label: Box = [20, 100, 80, 20];
    const value: Box = [130, 100, 120, 20]; // gap = 30px = 1.5 * h
    expect(mergeRows([label, value], 0.8)).toHaveLength(2);
    expect(mergeRows([label, value], 2.2)).toHaveLength(1);
  });

  it("prevents merging boxes with mismatched heights (ratio > 1.8) on the same horizontal band", () => {
    const heading: Box = [20, 90, 120, 40]; // h = 40
    const field: Box = [150, 101, 100, 18]; // h = 18 -> ratio = 40/18 = 2.22 > 1.8, gap = 10px
    expect(mergeRows([heading, field], 0.8)).toHaveLength(2);
    expect(mergeRows([heading, field], 2.2)).toHaveLength(2);

    // Similar heights (ratio = 28/20 = 1.4 <= 1.8) still merge when within gapH
    const similarA: Box = [20, 96, 120, 28];
    const similarB: Box = [150, 100, 100, 20];
    expect(mergeRows([similarA, similarB], 0.8)).toHaveLength(1);
  });

  it("orders full-width header first, then reads multi-row two-column regions column-by-column", () => {
    const header: Box = [20, 10, 460, 22];
    const left1: Box = [20, 60, 150, 20];
    const left2: Box = [20, 95, 150, 20];
    const right1: Box = [260, 60, 150, 20];
    const right2: Box = [260, 95, 150, 20];

    const ordered = readingOrder([right2, left2, right1, header, left1]);
    expect(ordered).toEqual([header, left1, left2, right1, right2]);
  });
});
