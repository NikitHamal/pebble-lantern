import { describe, expect, it } from "vitest";
import {
  applySoftBlurBoost,
  dbBoxes,
  dbInputSize,
  estimateSkewAngle,
  flatten,
  mergeBoxes,
  mergeRows,
  readingOrder,
  resizeRegion,
  rotateGray,
  shouldSuppressRed,
  shouldSuppressStamps,
  splitBoxBySoftValley,
  splitTallBoxes,
  splitWideBox,
  suppressChromaticStamps,
  whitenYellowPrint,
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

describe("whitenYellowPrint", () => {
  const image = (colors: number[][]) => {
    const rgba = new Uint8ClampedArray(colors.flatMap((c) => [...c, 255]));
    const gray = suppressChromaticStamps(rgba, colors.length, 1, false);
    return { rgba, gray, plain: Array.from(gray) };
  };
  const repeat = (n: number, c: number[]) => Array.from({ length: n }, () => c);

  it("whitens yellow print between white paper and keeps ink printed over it", () => {
    const { rgba, gray } = image([
      ...repeat(50, [253, 253, 248]),
      ...repeat(40, [240, 220, 60]),
      ...repeat(10, [70, 66, 30]),
    ]);
    whitenYellowPrint(rgba, gray);
    expect(gray[60]).toBe(255);
    expect(gray[95]).toBeLessThan(80);
  });

  it("leaves cream paper and pages without yellow print unchanged", () => {
    for (const colors of [
      [...repeat(90, [235, 215, 170]), ...repeat(10, [60, 50, 40])],
      [...repeat(90, [253, 253, 253]), ...repeat(10, [40, 40, 160])],
      [...repeat(50, [253, 253, 253]), ...repeat(50, [250, 190, 200])],
    ]) {
      const { rgba, gray, plain } = image(colors);
      expect(Array.from(whitenYellowPrint(rgba, gray))).toEqual(plain);
    }
  });

  it("preserves vermilion and warm green ink unchanged on pages with 10% yellow security print", () => {
    const { rgba, gray, plain } = image([
      ...repeat(70, [253, 253, 250]), // neutral white paper (70% >= 15%)
      ...repeat(10, [242, 222, 55]),  // yellow security print (10% >= 5%)
      ...repeat(10, [210, 45, 40]),   // vermilion header ink
      ...repeat(10, [50, 140, 40]),   // warm green ink
    ]);
    whitenYellowPrint(rgba, gray);
    // Yellow print is whitened
    expect(gray[75]).toBe(255);
    // Vermilion and warm green pixels keep their exact original luminance
    for (let i = 80; i < 100; i++) {
      expect(gray[i]).toBe(plain[i]);
    }
    expect(gray[85]).toBeLessThan(120);
    expect(gray[95]).toBeLessThan(120);
  });
});

describe("suppressChromaticStamps & shouldSuppressStamps", () => {
  it("softly lifts broad red, blue, violet, and pastel pink stamps toward paper white while keeping overlapping black ink dark", () => {
    const w = 120,
      h = 80;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      // Off-white paper (245)
      rgba[i * 4] = 245;
      rgba[i * 4 + 1] = 245;
      rgba[i * 4 + 2] = 245;
      rgba[i * 4 + 3] = 255;
    }

    const paintRect = (x0: number, y0: number, rw: number, rh: number, r: number, g: number, b: number) => {
      for (let y = y0; y < y0 + rh; y++) {
        for (let x = x0; x < x0 + rw; x++) {
          const p = (y * w + x) * 4;
          rgba[p] = r;
          rgba[p + 1] = g;
          rgba[p + 2] = b;
        }
      }
    };

    // Place broad 10x10 stamp patches well under 12% total coverage (4 * 100 / 9600 = 4.2%)
    paintRect(8, 8, 10, 10, 190, 30, 30);    // broad red stamp -> raw lum ~78
    paintRect(30, 8, 10, 10, 225, 135, 155); // pastel pink stamp -> raw lum ~164
    paintRect(52, 8, 10, 10, 40, 70, 200);   // broad blue stamp -> raw lum ~76
    paintRect(74, 8, 10, 10, 130, 55, 185);  // broad violet stamp -> raw lum ~92

    const redIdx = 12 * w + 12;
    const pinkIdx = 12 * w + 34;
    const blueIdx = 12 * w + 56;
    const violetIdx = 12 * w + 78;

    // Dark black ink overlapped by semi-transparent blue stamp (mx = 60 <= minVal 75)
    const overlappedBlackIdx = 40 * w + 56;
    paintRect(56, 40, 1, 1, 22, 24, 60);
    // Pure black printed text
    const blackIdx = 40 * w + 34;
    paintRect(34, 40, 1, 1, 25, 25, 25);

    const plain = suppressChromaticStamps(rgba, w, h, false);
    const suppressed = suppressChromaticStamps(rgba, w, h);

    // All four chromatic stamp hues are lifted strongly toward paper white (245)
    expect(suppressed[redIdx]).toBeGreaterThan(200);
    expect(suppressed[redIdx]).toBeGreaterThan(plain[redIdx] + 100);
    expect(suppressed[pinkIdx]).toBeGreaterThan(225);
    expect(suppressed[pinkIdx]).toBeGreaterThan(plain[pinkIdx] + 50);
    expect(suppressed[blueIdx]).toBeGreaterThan(205);
    expect(suppressed[blueIdx]).toBeGreaterThan(plain[blueIdx] + 100);
    expect(suppressed[violetIdx]).toBeGreaterThan(200);
    expect(suppressed[violetIdx]).toBeGreaterThan(plain[violetIdx] + 90);

    // Overlapping black ink and pure black ink remain untouched and dark
    expect(suppressed[overlappedBlackIdx]).toBe(plain[overlappedBlackIdx]);
    expect(suppressed[overlappedBlackIdx]).toBeLessThan(40);
    expect(suppressed[blackIdx]).toBe(25);
    // Paper stays unchanged
    expect(suppressed[0]).toBe(245);
  });

  it("preserves thin blue ballpoint, crimson, and vermilion strokes below 120 through suppressChromaticStamps + whitenYellowPrint + flatten while lifting broad rubber stamps above 200", () => {
    const w = 240;
    const h = 180;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 248;
      rgba[i * 4 + 1] = 248;
      rgba[i * 4 + 2] = 245;
      rgba[i * 4 + 3] = 255;
    }

    const paintRect = (x0: number, y0: number, rw: number, rh: number, r: number, g: number, b: number) => {
      for (let y = y0; y < y0 + rh; y++) {
        for (let x = x0; x < x0 + rw; x++) {
          const p = (y * w + x) * 4;
          rgba[p] = r;
          rgba[p + 1] = g;
          rgba[p + 2] = b;
        }
      }
    };

    // Yellow security print band (~10% of page) so whitenYellowPrint activates
    paintRect(10, 120, 220, 20, 240, 220, 60);

    // Thin 2px crimson header strokes (190, 30, 30)
    paintRect(20, 20, 140, 2, 190, 30, 30);
    for (let x = 28; x < 150; x += 14) paintRect(x, 22, 2, 14, 190, 30, 30);

    // Thin 2px vermilion header strokes (210, 45, 40)
    paintRect(20, 50, 140, 2, 210, 45, 40);
    for (let x = 28; x < 150; x += 14) paintRect(x, 52, 2, 14, 210, 45, 40);

    // Thin 2px blue ballpoint handwriting strokes (30, 60, 180)
    paintRect(20, 82, 140, 2, 30, 60, 180);
    for (let x = 28; x < 150; x += 14) paintRect(x, 84, 2, 14, 30, 60, 180);

    // Broad 22x22 red rubber stamp blob and broad 22x22 blue rubber stamp blob (< 3% total)
    paintRect(180, 20, 22, 22, 195, 35, 35);
    paintRect(180, 62, 22, 22, 40, 70, 200);

    const lum = suppressChromaticStamps(rgba, w, h, { suppress: true });
    whitenYellowPrint(rgba, lum);
    const { fl } = flatten(lum, w, h, true);

    // Thin chromatic text strokes stay dark (< 120) after full preprocessing
    expect(fl[20 * w + 60]).toBeLessThan(120); // crimson
    expect(fl[50 * w + 60]).toBeLessThan(120); // vermilion
    expect(fl[82 * w + 60]).toBeLessThan(120); // blue ballpoint

    // Broad rubber stamp regions lift above 200
    expect(fl[30 * w + 190]).toBeGreaterThan(200); // broad red stamp
    expect(fl[72 * w + 190]).toBeGreaterThan(200); // broad blue stamp

    // Yellow security print is whitened
    expect(fl[130 * w + 100]).toBeGreaterThan(235);
  });

  it("returns standard luminance unchanged when chromatic coverage exceeds maxFrac (0.12)", () => {
    const w = 20,
      h = 20;
    const n = w * h;

    // Case 1: Dense pink security background (100% > 12%)
    const pinkPage = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      pinkPage[i * 4] = 235;
      pinkPage[i * 4 + 1] = 185;
      pinkPage[i * 4 + 2] = 195;
      pinkPage[i * 4 + 3] = 255;
    }
    expect(Array.from(suppressChromaticStamps(pinkPage, w, h))).toEqual(
      Array.from(suppressChromaticStamps(pinkPage, w, h, false))
    );

    // Case 2: All-blue handwritten page (15% > 12% blue ballpoint strokes)
    const blueHandwritten = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      blueHandwritten[i * 4] = 248;
      blueHandwritten[i * 4 + 1] = 248;
      blueHandwritten[i * 4 + 2] = 248;
      blueHandwritten[i * 4 + 3] = 255;
    }
    // 60 blue pixels out of 400 = 15% > 12%
    for (let i = 0; i < 60; i++) {
      blueHandwritten[i * 4] = 35;
      blueHandwritten[i * 4 + 1] = 65;
      blueHandwritten[i * 4 + 2] = 180;
    }
    expect(Array.from(suppressChromaticStamps(blueHandwritten, w, h))).toEqual(
      Array.from(suppressChromaticStamps(blueHandwritten, w, h, false))
    );
  });

  it("keeps pure grayscale inputs unchanged and applies soft chroma ramp near chromaThresh", () => {
    const w = 10,
      h = 10;
    const grayRgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const v = (i * 2) % 255;
      grayRgba[i * 4] = v;
      grayRgba[i * 4 + 1] = v;
      grayRgba[i * 4 + 2] = v;
      grayRgba[i * 4 + 3] = 255;
    }
    const out = suppressChromaticStamps(grayRgba, w, h);
    for (let i = 0; i < w * h; i++) {
      expect(out[i]).toBe((i * 2) % 255);
    }

    // Soft ramp on light/pastel blue stamp pixels (lum >= 105): moderate chroma (48 => w=0.5) lifts less than high chroma (110 => w=1.0)
    const rampRgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rampRgba[i * 4] = 240;
      rampRgba[i * 4 + 1] = 240;
      rampRgba[i * 4 + 2] = 240;
      rampRgba[i * 4 + 3] = 255;
    }
    // Moderate pastel blue chroma: r=120, g=120, b=168 -> lum=125, chroma=48, b-g=48 > 16.8, w=0.5
    rampRgba[4] = 120;
    rampRgba[5] = 120;
    rampRgba[6] = 168;
    // Strong pastel blue chroma: r=100, g=100, b=210 -> lum=113, chroma=110, w=1.0
    rampRgba[8] = 100;
    rampRgba[9] = 100;
    rampRgba[10] = 210;

    const rampOut = suppressChromaticStamps(rampRgba, w, h);
    const rampPlain = suppressChromaticStamps(rampRgba, w, h, false);
    expect(rampOut[1]).toBeGreaterThan(rampPlain[1]);
    expect(rampOut[1]).toBeLessThan(rampOut[2]);
    expect(rampOut[2]).toBeGreaterThan(200);
  });

  it("enables stamp suppression by default in auto and notebook modes, honors opt-out, and disables in line/scene modes", () => {
    expect(shouldSuppressStamps("auto")).toBe(true);
    expect(shouldSuppressStamps("auto", true)).toBe(true);
    expect(shouldSuppressStamps("auto", false)).toBe(false);
    expect(shouldSuppressStamps("notebook")).toBe(true);
    expect(shouldSuppressStamps("notebook", true)).toBe(true);
    expect(shouldSuppressStamps("notebook", false)).toBe(false);
    expect(shouldSuppressStamps("line")).toBe(false);
    expect(shouldSuppressStamps("line", true)).toBe(false);
    expect(shouldSuppressStamps("scene")).toBe(false);
    expect(shouldSuppressStamps("scene", true)).toBe(false);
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

function referenceMergeBoxes(input: Box[]): Box[] {
  const bx = input.map((b) => [...b] as Box);
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < bx.length; i++) {
      for (let j = i + 1; j < bx.length; j++) {
        const a = bx[i],
          b = bx[j];
        const oy = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
        const gap = Math.max(a[0], b[0]) - Math.min(a[0] + a[2], b[0] + b[2]);
        if (
          oy > 0.6 * Math.min(a[3], b[3]) &&
          gap < 0.9 * Math.max(a[3], b[3]) &&
          Math.min(a[3], b[3]) > 0.55 * Math.max(a[3], b[3])
        ) {
          const x0 = Math.min(a[0], b[0]),
            y0 = Math.min(a[1], b[1]);
          const x1 = Math.max(a[0] + a[2], b[0] + b[2]),
            y1 = Math.max(a[1] + a[3], b[1] + b[3]);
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

function referenceMergeRows(boxes: Box[], gapH = 2.2, ov = 0.4, dcy = 0.6, maxHeightRatio = 1.8): Box[] {
  const rows: Box[][] = [];
  for (const b of [...boxes].sort((a, c) => a[0] - c[0])) {
    let placed = false;
    const sorted = [...rows].sort((r1, r2) => {
      const l1 = r1[r1.length - 1],
        l2 = r2[r2.length - 1];
      return (
        Math.abs(l1[1] + l1[3] / 2 - (b[1] + b[3] / 2)) - Math.abs(l2[1] + l2[3] / 2 - (b[1] + b[3] / 2))
      );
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
        Math.abs(l[1] + l[3] / 2 - (b[1] + b[3] / 2)) < dcy * maxH &&
        b[0] - (l[0] + l[2]) < gapH * maxH;
      if (same) {
        r.push([...b] as Box);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push([[...b] as Box]);
  }
  const out: Box[] = rows.map((r) => {
    const x0 = Math.min(...r.map((b) => b[0])),
      y0 = Math.min(...r.map((b) => b[1]));
    const x1 = Math.max(...r.map((b) => b[0] + b[2])),
      y1 = Math.max(...r.map((b) => b[1] + b[3]));
    return [x0, y0, x1 - x0, y1 - y0];
  });
  out.sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2));
  return out;
}

function canonicalSort(boxes: Box[]): Box[] {
  return [...boxes].sort((a, b) => a[1] - b[1] || a[0] - b[0] || a[2] - b[2] || a[3] - b[3]);
}

function buildDensePage(lines: number, wordsPerLine: number): Box[] {
  const boxes: Box[] = [];
  for (let r = 0; r < lines; r++) {
    const baseY = 20 + r * 36;
    let x = 24;
    for (let c = 0; c < wordsPerLine; c++) {
      const w = 36 + ((r * 7 + c * 13) % 28);
      const h = 20 + ((r + c) % 4);
      const dy = ((r * 3 + c) % 3) - 1;
      boxes.push([x, baseY + dy, w, h]);
      x += w + 8 + ((r + c) % 6);
    }
  }
  return boxes;
}

function buildTwoColumnForm(lines: number): Box[] {
  const boxes: Box[] = [];
  for (let r = 0; r < lines; r++) {
    const y = 30 + r * 34;
    boxes.push([20, y, 50, 20], [80, y + 1, 60, 20], [150, y, 45, 20]);
    boxes.push([315, y, 55, 20], [380, y - 1, 65, 20], [455, y, 40, 20]);
  }
  return boxes;
}

describe("mergeBoxes & mergeRows equivalence and scaling", () => {
  it("handles empty, single-box, and zero-height inputs without mutating caller data", () => {
    expect(mergeBoxes([])).toEqual([]);
    expect(mergeRows([])).toEqual([]);

    const single: Box[] = [[10, 20, 30, 15]];
    const mbOut = mergeBoxes(single);
    const mrOut = mergeRows(single);
    expect(mbOut).toEqual([[10, 20, 30, 15]]);
    expect(mrOut).toEqual([[10, 20, 30, 15]]);
    expect(mbOut[0]).not.toBe(single[0]);
    expect(mrOut[0]).not.toBe(single[0]);

    const zeroHeight: Box[] = [
      [10, 20, 30, 0],
      [42, 20, 30, 0],
      [74, 20, 30, 18],
      [100, 20, 30, 18],
    ];
    const snapshot = zeroHeight.map((b) => [...b]);
    expect(canonicalSort(mergeBoxes(zeroHeight))).toEqual(canonicalSort(referenceMergeBoxes(zeroHeight)));
    expect(mergeRows(zeroHeight)).toEqual(referenceMergeRows(zeroHeight));
    expect(zeroHeight).toEqual(snapshot);
  });

  it("matches reference outputs on dense pages, two-column forms, transitive merges, and ties", () => {
    const dense = buildDensePage(18, 10);
    const denseSnapshot = dense.map((b) => [...b]);
    expect(canonicalSort(mergeBoxes(dense))).toEqual(canonicalSort(referenceMergeBoxes(dense)));
    expect(mergeRows(dense)).toEqual(referenceMergeRows(dense));
    expect(dense).toEqual(denseSnapshot);

    const twoCol = buildTwoColumnForm(16);
    expect(canonicalSort(mergeBoxes(twoCol))).toEqual(canonicalSort(referenceMergeBoxes(twoCol)));
    expect(mergeRows(twoCol)).toEqual(referenceMergeRows(twoCol));

    const bridge: Box[] = [
      [100, 10, 40, 20],
      [0, 10, 40, 20],
      [50, 10, 40, 20],
    ];
    expect(canonicalSort(mergeBoxes(bridge))).toEqual([[0, 10, 140, 20]]);

    const multiPass: Box[] = [
      [0, 10, 30, 20],
      [100, 12, 30, 20],
      [40, 14, 50, 20],
      [140, 13, 35, 20],
    ];
    expect(canonicalSort(mergeBoxes(multiPass))).toEqual(canonicalSort(referenceMergeBoxes(multiPass)));

    const tieBoxes: Box[] = [
      [10, 95, 40, 20],
      [15, 105, 40, 20],
      [60, 100, 40, 20],
    ];
    expect(mergeRows(tieBoxes)).toEqual(referenceMergeRows(tieBoxes));
  });

  it("scales well below cubic baseline on 1,080 word boxes for mergeBoxes and mergeRows", () => {
    const boxes = buildDensePage(60, 18); // 1,080 word boxes
    expect(boxes).toHaveLength(1080);

    // Warm up JIT before measuring
    mergeBoxes(boxes);
    mergeRows(boxes);

    const t0 = performance.now();
    const mergedBoxes = mergeBoxes(boxes);
    const elapsedMergeBoxes = performance.now() - t0;

    const t1 = performance.now();
    const mergedRows = mergeRows(boxes);
    const elapsedMergeRows = performance.now() - t1;

    expect(mergedBoxes).toHaveLength(60);
    expect(mergedRows).toHaveLength(60);
    expect(elapsedMergeBoxes).toBeLessThan(80);
    expect(elapsedMergeRows).toBeLessThan(80);
  });
});

function paintHorizontalLine(
  gray: Float32Array,
  W: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  val = 35
) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      gray[y * W + x] = val;
    }
  }
}

describe("splitTallBoxes & splitBoxBySoftValley", () => {
  it("splits multi-line boxes when boxes.length < 4 using the absolute single-line fallback", () => {
    const W = 240,
      H = 140;
    const gray = new Float32Array(W * H).fill(250);
    // Two 20px lines separated by a 6px soft valley (with a 2px touching stroke)
    paintHorizontalLine(gray, W, 20, 200, 20, 39, 30);
    paintHorizontalLine(gray, W, 20, 200, 46, 65, 30);
    // Touching descender/ascender bridge across the gap (narrow, 2px wide)
    paintHorizontalLine(gray, W, 90, 91, 40, 45, 50);

    const boxes: Box[] = [[16, 16, 188, 54]]; // boxes.length === 1 (< 4)
    const split = splitTallBoxes(boxes, gray, W, H);
    expect(split).toHaveLength(2);
    expect(split[0][1]).toBe(16);
    expect(split[0][3]).toBeLessThan(35);
    expect(split[1][1]).toBeGreaterThan(35);
    expect(split[1][3]).toBeLessThan(35);
  });

  it("splits narrow stacked form fields where w < 1.5 * h", () => {
    const W = 120,
      H = 140;
    const gray = new Float32Array(W * H).fill(250);
    // Narrow 48px-wide column with 2 stacked lines totaling 64px height (w = 48 < 1.5 * 64 = 96)
    paintHorizontalLine(gray, W, 24, 68, 20, 44, 30);
    paintHorizontalLine(gray, W, 24, 68, 52, 76, 30);

    const boxes: Box[] = [[20, 18, 52, 62]];
    const split = splitTallBoxes(boxes, gray, W, H);
    expect(split).toHaveLength(2);
    for (const b of split) {
      expect(b[3]).toBeLessThan(40);
    }
  });

  it("splits merged 2-line blobs even when over 50% of boxes are merged (25th-percentile baseline)", () => {
    const W = 260,
      H = 500;
    const gray = new Float32Array(W * H).fill(250);
    const boxes: Box[] = [];

    // 2 single-line boxes (height 20px)
    paintHorizontalLine(gray, W, 20, 220, 10, 29, 35);
    boxes.push([18, 10, 204, 20]);
    paintHorizontalLine(gray, W, 20, 220, 40, 59, 35);
    boxes.push([18, 40, 204, 20]);

    // 6 merged 2-line blobs (75% of all 8 boxes! height 46px each)
    for (let i = 0; i < 6; i++) {
      const top = 80 + i * 64;
      paintHorizontalLine(gray, W, 20, 220, top, top + 19, 35);
      paintHorizontalLine(gray, W, 20, 220, top + 26, top + 45, 35);
      boxes.push([18, top, 204, 46]);
    }

    const split = splitTallBoxes(boxes, gray, W, H);
    // 2 original single lines + 6 * 2 split lines = 14 boxes
    expect(split).toHaveLength(14);
    for (const b of split) {
      expect(b[3]).toBeLessThanOrEqual(28);
    }
  });

  it("splits 3-line and 4-line stacked blocks using widened valley search and deeper recursion", () => {
    const W = 200,
      H = 260;
    const gray = new Float32Array(W * H).fill(250);

    // 3-line block: three 18px lines with 4px gaps => height 62px
    for (let i = 0; i < 3; i++) {
      const y = 10 + i * 22;
      paintHorizontalLine(gray, W, 20, 160, y, y + 17, 30);
    }
    const split3 = splitTallBoxes([[18, 10, 144, 62]], gray, W, H);
    expect(split3).toHaveLength(3);
    for (const b of split3) expect(b[3]).toBeLessThan(30);

    // 4-line narrow block: four 18px lines with 4px gaps => height 84px, width 60px
    const gray4 = new Float32Array(W * H).fill(250);
    for (let i = 0; i < 4; i++) {
      const y = 20 + i * 22;
      paintHorizontalLine(gray4, W, 30, 86, y, y + 17, 30);
    }
    const split4 = splitTallBoxes([[28, 20, 60, 84]], gray4, W, H);
    expect(split4).toHaveLength(4);
    for (const b of split4) expect(b[3]).toBeLessThan(30);
  });

  it("does not over-split single-line Devanagari crops with floating top matras and lower vowel signs", () => {
    const W = 240,
      H = 120;
    const gray = new Float32Array(W * H).fill(250);
    // Simulate a tall single-line Devanagari crop (46px total):
    // - Floating top matra / chandrabindu: y=20..25 (6px tall, sparse)
    // - 2px gap: y=26..27
    // - Shirorekha + main consonant body: y=28..57 (30px tall)
    // - 2px gap: y=58..59
    // - Lower vowel sign (ukar): y=60..65 (6px tall, sparse)
    paintHorizontalLine(gray, W, 60, 78, 20, 25, 35);
    paintHorizontalLine(gray, W, 140, 156, 20, 25, 35);
    paintHorizontalLine(gray, W, 24, 210, 28, 57, 35);
    paintHorizontalLine(gray, W, 95, 112, 60, 65, 35);

    const box: Box = [20, 20, 194, 46];
    expect(splitTallBoxes([box], gray, W, H)).toHaveLength(1);
    expect(
      splitBoxBySoftValley(box, gray, W, H, { maxLineHeight: 34, minBandHeight: 10 })
    ).toHaveLength(1);
  });

  const paintDevanagariLine = (
    gray: Float32Array,
    W: number,
    x0: number,
    x1: number,
    y0: number,
    lineH: number
  ) => {
    const topMatraEnd = y0 + Math.max(2, Math.round(lineH * 0.1)) - 1;
    const shiroStart = y0 + Math.round(lineH * 0.14);
    const shiroEnd = y0 + Math.round(lineH * 0.24) - 1;
    const dipStart = shiroEnd + 1;
    const dipEnd = y0 + Math.round(lineH * 0.42) - 1;
    const bodyStart = dipEnd + 1;
    const bodyEnd = y0 + Math.round(lineH * 0.86) - 1;
    const lowerStart = y0 + Math.round(lineH * 0.9);
    const lowerEnd = y0 + lineH - 1;

    // Sparse top matras
    const span = x1 - x0;
    paintHorizontalLine(gray, W, x0 + Math.round(span * 0.2), x0 + Math.round(span * 0.28), y0, topMatraEnd, 35);
    paintHorizontalLine(gray, W, x0 + Math.round(span * 0.65), x0 + Math.round(span * 0.72), y0, topMatraEnd, 35);

    // Dense shirorekha headline bar
    paintHorizontalLine(gray, W, x0, x1, shiroStart, shiroEnd, 25);

    // Continuous vertical consonant stems crossing the intra-line dip beneath the shirorekha
    const stemStep = Math.max(16, Math.round(span / 12));
    const stemWidth = Math.max(2, Math.round(stemStep * 0.18));
    for (let sx = x0 + 6; sx + stemWidth <= x1 - 4; sx += stemStep) {
      paintHorizontalLine(gray, W, sx, sx + stemWidth - 1, dipStart, dipEnd, 35);
    }

    // Consonant body (moderate horizontal density ~55% across the line)
    for (let y = bodyStart; y <= bodyEnd; y++) {
      for (let x = x0; x <= x1; x++) {
        if ((x - x0) % 9 < 5) gray[y * W + x] = 35;
      }
    }

    // Sparse lower vowel sign (ukar)
    paintHorizontalLine(gray, W, x0 + Math.round(span * 0.4), x0 + Math.round(span * 0.52), lowerStart, lowerEnd, 40);
  };

  it("keeps single Devanagari lines from 60px to 120px tall intact on 2000px-to-2400px canvases when boxes.length >= 4 and < 4", () => {
    const cases: { W: number; H: number; lineH: number }[] = [
      { W: 1600, H: 2000, lineH: 60 },
      { W: 1600, H: 2200, lineH: 90 },
      { W: 1800, H: 2400, lineH: 120 },
    ];

    for (const { W, H, lineH } of cases) {
      const gray = new Float32Array(W * H).fill(250);
      const boxes: Box[] = [];
      for (let i = 0; i < 4; i++) {
        const y = 80 + i * (lineH + 140);
        paintDevanagariLine(gray, W, 120, 720, y, lineH);
        boxes.push([116, y, 608, lineH]);
      }

      // boxes.length >= 4 (25th-percentile baseline)
      expect(splitTallBoxes(boxes, gray, W, H)).toHaveLength(4);
      // boxes.length < 4 (H-scaled fallback)
      expect(splitTallBoxes(boxes.slice(0, 2), gray, W, H)).toHaveLength(2);
      expect(splitTallBoxes(boxes.slice(0, 1), gray, W, H)).toHaveLength(1);
    }
  });

  it("does not bisect a single Devanagari line with a dense shirorekha and deep intra-line dip below 0.65 of mean ink, while still splitting stacked 2-line Devanagari blocks", () => {
    const W = 400;
    const H = 260;
    const gray = new Float32Array(W * H).fill(250);

    // Single 84px Devanagari line
    const lineH = 84;
    const y0 = 20;
    paintDevanagariLine(gray, W, 40, 340, y0, lineH);

    // Verify that the intra-line dip genuinely drops below 0.65 * mean ink
    const rowInk: number[] = [];
    for (let yy = 0; yy < lineH; yy++) {
      let s = 0;
      for (let xx = 36; xx < 344; xx++) {
        const ink = 250 - gray[(y0 + yy) * W + xx];
        if (ink > 8) s += ink;
      }
      rowInk.push(s / 308);
    }
    const meanInk = rowInk.reduce((a, b) => a + b, 0) / rowInk.length;
    const dipMin = Math.min(...rowInk.slice(Math.round(lineH * 0.25), Math.round(lineH * 0.42)));
    expect(dipMin).toBeLessThan(0.65 * meanInk);

    // Even with a tight maxLineHeight well below lineH, the shirorekha-aware valley guard rejects bisection
    const singleBox: Box = [36, y0, 308, lineH];
    expect(
      splitBoxBySoftValley(singleBox, gray, W, H, {
        maxLineHeight: 45,
        minBandHeight: 12,
        valleyRatio: 0.65,
      })
    ).toHaveLength(1);

    // Stacked 2-line Devanagari block (two 64px lines separated by a 10px gap) MUST still split cleanly into 2
    const gray2 = new Float32Array(W * H).fill(250);
    paintDevanagariLine(gray2, W, 40, 340, 20, 64);
    paintDevanagariLine(gray2, W, 40, 340, 94, 64);
    const stackedBox: Box = [36, 20, 308, 138];
    const split2 = splitBoxBySoftValley(stackedBox, gray2, W, H, {
      maxLineHeight: 90,
      minBandHeight: 24,
      valleyRatio: 0.65,
      overlapPx: 4,
    });
    expect(split2).toHaveLength(2);
    expect(split2[0][1]).toBe(20);
    expect(split2[0][3]).toBeLessThan(85);
    expect(split2[1][1]).toBeGreaterThan(75);
    expect(split2[1][3]).toBeLessThan(85);
  });
});

describe("mergeRows union-height cap against baseline drift", () => {
  it("stops merging skewed staircasing boxes when union height exceeds the configured cap", () => {
    // 6 words of height 20px drifting +7px vertically per word (each adjacent pair overlaps by 13px > 0.4*20)
    const skewed: Box[] = [
      [10, 100, 40, 20],
      [60, 107, 40, 20],
      [110, 114, 40, 20],
      [160, 121, 40, 20],
      [210, 128, 40, 20],
      [260, 135, 40, 20],
    ];
    // Without union-height cap, all 6 would staircase into a single 55px-tall box.
    // With default maxUnionHeightRatio = 1.8 (cap = 36px for h=20), it splits into multiple rows.
    const rows = mergeRows(skewed, 2.2);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const r of rows) {
      expect(r[3]).toBeLessThanOrEqual(36);
    }

    // Tighter explicit cap (1.4 * 20 = 28px) splits even earlier
    const tighter = mergeRows(skewed, 2.2, 0.4, 0.6, 1.8, 1.4);
    expect(tighter.length).toBeGreaterThan(rows.length);
    for (const r of tighter) {
      expect(r[3]).toBeLessThanOrEqual(28);
    }
  });
});

describe("dbBoxes scale-aware kernel filtering", () => {
  function paintKernel(
    pm: Float32Array,
    nw: number,
    x0: number,
    y0: number,
    bw: number,
    bh: number,
    prob: number
  ) {
    for (let y = y0; y < y0 + bh; y++) {
      for (let x = x0; x < x0 + bw; x++) {
        pm[y * nw + x] = prob;
      }
    }
  }

  it("retains compact 1-character high-confidence kernels (2x5 and 3x3 at 0.85) on 1681x2378 A4 mapped to 896x1280 while rejecting low-probability speckles", () => {
    const W = 1681;
    const H = 2378;
    const { nw, nh } = dbInputSize(W, H);
    expect(nw).toBe(896);
    expect(nh).toBe(1280);

    const pm = new Float32Array(nh * nw);

    // Compact high-confidence 1-char kernels (e.g. single-digit ward number)
    paintKernel(pm, nw, 100, 100, 2, 5, 0.85); // 2x5, area=10, prob=0.85 -> retain
    paintKernel(pm, nw, 300, 100, 3, 3, 0.85); // 3x3, area=9, prob=0.85 -> retain
    paintKernel(pm, nw, 500, 100, 2, 3, 0.85); // 2x3, area=6, prob=0.85 -> retain

    // Larger faint handwritten component
    paintKernel(pm, nw, 100, 300, 8, 4, 0.46); // 8x4, area=32, prob=0.46 -> retain

    // Low-probability speckles and sub-minimum noise that must be rejected
    paintKernel(pm, nw, 100, 500, 2, 5, 0.5); // compact but low prob -> reject
    paintKernel(pm, nw, 300, 500, 3, 3, 0.55); // compact but below compact floor -> reject
    paintKernel(pm, nw, 500, 500, 3, 4, 0.45); // small standard component below DB.boxThresh -> reject
    paintKernel(pm, nw, 700, 500, 2, 2, 0.95); // tiny 2x2 noise (area=4 < 6) -> reject

    const boxes = dbBoxes(pm, nh, nw, W, H);
    expect(boxes).toHaveLength(4);

    // Verify each retained kernel maps near its expected original A4 coordinates
    const hasBoxNear = (origX: number, origY: number) =>
      boxes.some(
        ([x, y, w, h]) =>
          x <= origX + 10 && x + w >= origX - 10 && y <= origY + 10 && y + h >= origY - 10
      );

    expect(hasBoxNear(Math.round((100 / nw) * W), Math.round((100 / nh) * H))).toBe(true);
    expect(hasBoxNear(Math.round((300 / nw) * W), Math.round((100 / nh) * H))).toBe(true);
    expect(hasBoxNear(Math.round((500 / nw) * W), Math.round((100 / nh) * H))).toBe(true);
    expect(hasBoxNear(Math.round((100 / nw) * W), Math.round((300 / nh) * H))).toBe(true);

    // Ensure none of the y=500 speckle row components survived
    const speckleRowY = Math.round((500 / nh) * H);
    expect(boxes.some(([, y, , h]) => y <= speckleRowY && y + h >= speckleRowY)).toBe(false);
  });
});

describe("resizeRegion bicubic upscaling and area-averaging downscaling", () => {
  it("upscales 24px and 32px vertical gradients to 64px smoothly without nearest-neighbor staircasing", () => {
    for (const bh of [24, 32]) {
      const sw = 48;
      const sh = bh + 8;
      const src = new Uint8Array(sw * sh);
      // Smooth vertical ramp across the full image so interior taps see a clean linear gradient
      for (let y = 0; y < sh; y++) {
        const val = Math.round(20 + (210 * y) / (sh - 1));
        for (let x = 0; x < sw; x++) {
          src[y * sw + x] = val;
        }
      }

      const W = 96;
      const H = 64;
      const out = resizeRegion(src, sw, sh, 4, 4, sw - 8, bh, W, H, 250);
      expect(out.length).toBe(W * H);

      const midX = W >> 1;
      let zeroStepRuns = 0;
      let maxStep = 0;
      for (let v = 6; v < H - 6; v++) {
        const prev = out[(v - 1) * W + midX];
        const curr = out[v * W + midX];
        expect(curr).toBeGreaterThanOrEqual(0);
        expect(curr).toBeLessThanOrEqual(1);
        const diff = curr - prev;
        // Interior of monotonic ramp must stay strictly increasing (nearest-neighbor would produce diff === 0 plateaus)
        expect(diff).toBeGreaterThan(0);
        if (Math.abs(diff) < 1e-6) zeroStepRuns++;
        if (diff > maxStep) maxStep = diff;
      }
      expect(zeroStepRuns).toBe(0);
      // Smooth per-row step (avoiding nearest-neighbor jumps of > 2x average step)
      expect(maxStep).toBeLessThan(0.05);
    }
  });

  it("upscales 24px and 32px thin high-contrast strokes to 64px smoothly and clamps cubic ringing to [0, 1]", () => {
    for (const bh of [24, 32]) {
      const sw = 40;
      const sh = bh;
      // Maximum contrast: pure white (255) paper with a 1px pure black (0) horizontal & vertical stroke
      const src = new Uint8Array(sw * sh).fill(255);
      const strokeY = bh >> 1;
      const strokeX = sw >> 1;
      for (let x = 4; x < sw - 4; x++) src[strokeY * sw + x] = 0;
      for (let y = 2; y < sh - 2; y++) src[y * sw + strokeX] = 0;

      const W = Math.round((sw * 64) / bh);
      const H = 64;
      const out = resizeRegion(src, sw, sh, 0, 0, sw, bh, W, H, 255);

      let minVal = Infinity;
      let maxVal = -Infinity;
      for (let i = 0; i < out.length; i++) {
        const val = out[i];
        expect(Number.isFinite(val)).toBe(true);
        if (val < minVal) minVal = val;
        if (val > maxVal) maxVal = val;
      }
      // Cubic overshoot/undershoot must be clamped strictly into [0, 1]
      expect(minVal).toBeGreaterThanOrEqual(0);
      expect(maxVal).toBeLessThanOrEqual(1);
      // Stroke remains dark and background remains white
      expect(minVal).toBeLessThan(0.1);
      expect(maxVal).toBe(1);

      // Verify smooth anti-aliased transition across the horizontal stroke (intermediate gray values exist)
      const probeCol = Math.floor(W * 0.25);
      let intermediateCount = 0;
      for (let v = 0; v < H; v++) {
        const val = out[v * W + probeCol];
        if (val > 0.05 && val < 0.95) intermediateCount++;
      }
      expect(intermediateCount).toBeGreaterThanOrEqual(2);
    }
  });

  it("preserves exact box-averaging parity when downscaling (bw >= W && bh >= H)", () => {
    const sw = 120;
    const sh = 96;
    const src = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        src[y * sw + x] = (x * 7 + y * 13) % 256;
      }
    }

    const referenceBoxAvg = (
      bx: number,
      by: number,
      bw: number,
      bh: number,
      W: number,
      H: number,
      fill: number,
      clip?: Box
    ) => {
      const out = new Float32Array(W * H);
      const sx = bw / W;
      const sy = bh / H;
      const clipX0 = clip ? Math.max(0, clip[0]) : 0;
      const clipY0 = clip ? Math.max(0, clip[1]) : 0;
      const clipX1 = clip ? Math.min(sw, clip[0] + clip[2]) : sw;
      const clipY1 = clip ? Math.min(sh, clip[1] + clip[3]) : sh;
      for (let v = 0; v < H; v++) {
        const ya = by + v * sy;
        const yb = ya + sy;
        const iy0 = Math.floor(ya);
        const iy1 = Math.max(iy0 + 1, Math.ceil(yb));
        for (let u = 0; u < W; u++) {
          const xa = bx + u * sx;
          const xb = xa + sx;
          const ix0 = Math.floor(xa);
          const ix1 = Math.max(ix0 + 1, Math.ceil(xb));
          let s = 0;
          let wsum = 0;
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
    };

    // Strict downscale with clip
    const down = resizeRegion(src, sw, sh, 8, 6, 100, 80, 50, 64, 240, [10, 8, 95, 76]);
    const refDown = referenceBoxAvg(8, 6, 100, 80, 50, 64, 240, [10, 8, 95, 76]);
    expect(down).toEqual(refDown);

    // 1:1 identity scale
    const same = resizeRegion(src, sw, sh, 10, 10, 64, 64, 64, 64, 250);
    const refSame = referenceBoxAvg(10, 10, 64, 64, 64, 64, 250);
    expect(same).toEqual(refSame);
  });

  it("isolates clip bounds during bicubic upscaling so dark neighbors outside clip never bleed in", () => {
    const sw = 80;
    const sh = 60;
    // Entire page outside clip is pitch-black (0) to catch any out-of-clip tap
    const src = new Uint8Array(sw * sh).fill(0);
    const clip: Box = [20, 18, 36, 24];
    const fill = 210;
    for (let y = clip[1]; y < clip[1] + clip[3]; y++) {
      for (let x = clip[0]; x < clip[0] + clip[2]; x++) {
        src[y * sw + x] = fill;
      }
    }

    // Request a padded region around clip, upscaled to 64px height
    const W = 128;
    const H = 64;
    const out = resizeRegion(src, sw, sh, 14, 12, 48, 36, W, H, fill, clip);

    // Because inside clip === fill and outside clip must return fill, every single pixel must equal fill/255
    for (let i = 0; i < out.length; i++) {
      expect(out[i]).toBeCloseTo(fill / 255, 5);
    }
  });

  it("handles mixed-axis crops (bh < H with bw > W, and bw < W with bh > H) with separable per-axis scaling", () => {
    const sw = 240;
    const sh = 120;
    const src = new Uint8Array(sw * sh).fill(255);
    // Horizontal bar and vertical gradient
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        src[y * sw + x] = y >= 10 && y <= 14 ? 0 : Math.round((255 * x) / (sw - 1));
      }
    }

    // Mixed axis 1: bw=200 > W=120 (downscale X), bh=24 < H=64 (upscale Y)
    const wideShort = resizeRegion(src, sw, sh, 10, 0, 200, 24, 120, 64, 250);
    expect(wideShort.length).toBe(120 * 64);
    for (let i = 0; i < wideShort.length; i++) {
      expect(wideShort[i]).toBeGreaterThanOrEqual(0);
      expect(wideShort[i]).toBeLessThanOrEqual(1);
    }
    // Dark bar around y=10..14 maps near v=27..37 in 64px output
    expect(wideShort[32 * 120 + 60]).toBeLessThan(0.1);

    // Mixed axis 2: bw=24 < W=64 (upscale X), bh=100 > H=64 (downscale Y)
    const narrowTall = resizeRegion(src, sw, sh, 20, 10, 24, 100, 64, 64, 250);
    expect(narrowTall.length).toBe(64 * 64);
    for (let i = 0; i < narrowTall.length; i++) {
      expect(narrowTall[i]).toBeGreaterThanOrEqual(0);
      expect(narrowTall[i]).toBeLessThanOrEqual(1);
    }
  });

  it("returns fill / 255 for degenerate zero-size source regions and empty array for zero-size targets", () => {
    const src = new Uint8Array(16 * 16).fill(40);
    const zeroW = resizeRegion(src, 16, 16, 4, 4, 0, 10, 12, 8, 220);
    expect(zeroW.length).toBe(12 * 8);
    for (let i = 0; i < zeroW.length; i++) {
      expect(zeroW[i]).toBeCloseTo(220 / 255, 6);
    }

    const zeroH = resizeRegion(src, 16, 16, 4, 4, 10, 0, 12, 8, 220);
    expect(zeroH.length).toBe(12 * 8);
    for (let i = 0; i < zeroH.length; i++) {
      expect(zeroH[i]).toBeCloseTo(220 / 255, 6);
    }

    expect(resizeRegion(src, 16, 16, 0, 0, 10, 10, 0, 8, 250).length).toBe(0);
    expect(resizeRegion(src, 16, 16, 0, 0, 10, 10, 8, 0, 250).length).toBe(0);
  });
});
