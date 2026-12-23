import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cropRgba,
  dbInputSize,
  detectSheetCropBox,
  detectTextAxis,
  extractOrientationProbeBoxes,
  flatten,
  rotateFloat180,
  rotateGrayOrthogonal,
  rotateRgba,
  rotateRgbaOrthogonal,
  selectCoarseOrientation,
  suppressRedMarks,
} from "../detect";
import { OcrClient } from "../ocrClient";
import type { PageRotation } from "../pageRotation";

const CHARSET_JSON = JSON.stringify({
  chars: "कखग",
  geometry: { height: 64, wstretch: 1, wmax: 896 },
});
const CHARSET_BYTES = new TextEncoder().encode(CHARSET_JSON);
const MODEL_BYTES = new Uint8Array([11]);
const DET_BYTES = new Uint8Array([22]);

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const testManifest = {
  release: "test",
  assets: [
    {
      name: "glyph-core.int8.onnx",
      url: "https://example.test/models/glyph-core.int8.onnx",
      bytes: MODEL_BYTES.byteLength,
      sha256: sha256Hex(MODEL_BYTES),
    },
    {
      name: "charset.json",
      url: "https://example.test/models/charset.json",
      bytes: CHARSET_BYTES.byteLength,
      sha256: sha256Hex(CHARSET_BYTES),
    },
    {
      name: "det.onnx",
      url: "https://example.test/models/det.onnx",
      bytes: DET_BYTES.byteLength,
      sha256: sha256Hex(DET_BYTES),
    },
  ],
};

vi.mock("../../../models.lock.json", () => ({
  default: testManifest,
}));

/** Inspects a [1, 1, H, W] Float32Array line strip (0=black ink, 1=white paper).
 *  Returns high-confidence logits when the top half contains more ink (upright shirorekha),
 *  and low-confidence logits when upside down. */
function makeOrientationAwareRecSession() {
  return {
    inputNames: ["input"],
    outputNames: ["output"],
    run: vi.fn(async (feeds: Record<string, { data: Float32Array; dims: number[] }>) => {
      const tensor = feeds.input;
      const [, , H, W] = tensor.dims;
      const data = tensor.data;
      let topInk = 0;
      let botInk = 0;
      const mid = H >> 1;
      for (let y = 0; y < H; y++) {
        const off = y * W;
        for (let x = 0; x < W; x++) {
          const darkness = Math.max(0, 0.85 - data[off + x]);
          if (y < mid) topInk += darkness;
          else botInk += darkness;
        }
      }
      const upright = topInk > botInk * 1.15;
      // 4 classes: [blank, क, ख, ग], 3 timesteps
      const logits = upright
        ? new Float32Array([
            -6, 6, -6, -6,
            -6, -6, 6, -6,
            -6, -6, -6, 6,
          ])
        : new Float32Array([
            0.2, 0.3, 0.1, 0.0,
            0.2, 0.1, 0.3, 0.0,
            0.2, 0.0, 0.1, 0.3,
          ]);
      return { output: { dims: [1, 3, 4], data: logits } };
    }),
  };
}

function makeFakeDetSession() {
  return {
    inputNames: ["x"],
    outputNames: ["prob"],
    run: vi.fn(async (feeds: Record<string, { dims: number[] }>) => {
      const [, , nh, nw] = feeds.x.dims;
      const prob = new Float32Array(nh * nw);
      for (let y = Math.floor(nh * 0.25); y < Math.floor(nh * 0.36); y++) {
        for (let x = Math.floor(nw * 0.15); x < Math.floor(nw * 0.85); x++) {
          prob[y * nw + x] = 0.92;
        }
      }
      return { prob: { dims: [1, 1, nh, nw], data: prob } };
    }),
  };
}

vi.mock("onnxruntime-web/wasm", () => ({
  env: { wasm: { wasmPaths: "", numThreads: 1, simd: false } },
  Tensor: class FakeTensor {
    constructor(
      public type: string,
      public data: Float32Array,
      public dims: number[]
    ) {}
  },
  InferenceSession: {
    create: async (buffer: ArrayBuffer) => {
      const byte = new Uint8Array(buffer)[0];
      if (byte === 22) return makeFakeDetSession();
      return makeOrientationAwareRecSession();
    },
  },
}));

/** Draws synthetic Devanagari-like horizontal text lines (heavy top shirorekha bar + lighter lower stems)
 *  inside the rectangle [sx, sy, sw, sh] of an RGBA image. */
function drawShirorekhaText(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  lineCount = 7
) {
  const padX = Math.round(sw * 0.1);
  const padY = Math.round(sh * 0.1);
  const usableH = sh - 2 * padY;
  const linePitch = Math.max(24, Math.floor(usableH / lineCount));
  const lineH = Math.max(12, Math.floor(linePitch * 0.5));
  const barH = Math.max(4, Math.floor(lineH * 0.3));

  for (let li = 0; li < lineCount; li++) {
    const ly = sy + padY + li * linePitch;
    if (ly + lineH >= sy + sh - padY) break;
    for (let x = sx + padX; x < sx + sw - padX; x++) {
      // Stagger word gaps and character stems per line (real paragraphs don't align every glyph across rows)
      const rel = x - (sx + padX) + li * 17;
      if (rel % 52 >= 40) continue;
      // Heavy continuous top headline bar (shirorekha)
      for (let dy = 0; dy < barH; dy++) {
        const y = ly + dy;
        if (y >= 0 && y < h && x >= 0 && x < w) {
          const off = (y * w + x) * 4;
          rgba[off] = 25;
          rgba[off + 1] = 25;
          rgba[off + 2] = 25;
        }
      }
      // Sparse vertical stems in the lower portion
      if (rel % 11 < 2) {
        for (let dy = barH; dy < lineH; dy++) {
          const y = ly + dy;
          if (y >= 0 && y < h && x >= 0 && x < w) {
            const off = (y * w + x) * 4;
            rgba[off] = 40;
            rgba[off + 1] = 40;
            rgba[off + 2] = 40;
          }
        }
      }
    }
  }
}

function makeSolidRgba(w: number, h: number, v: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    rgba[off] = v;
    rgba[off + 1] = v;
    rgba[off + 2] = v;
    rgba[off + 3] = 255;
  }
  return rgba;
}

function fillRectRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  v: number
) {
  const x0 = Math.max(0, rx);
  const y0 = Math.max(0, ry);
  const x1 = Math.min(w, rx + rw);
  const y1 = Math.min(h, ry + rh);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = v;
      rgba[off + 1] = v;
      rgba[off + 2] = v;
    }
  }
}

/** Creates a synthetic phone photo of a bright document sheet on a dark desk. */
function makePhonePhotoSheet(
  w: number,
  h: number,
  sheetRect: [number, number, number, number],
  deskLum = 28,
  paperLum = 238
): Uint8ClampedArray {
  const rgba = makeSolidRgba(w, h, deskLum);
  const [sx, sy, sw, sh] = sheetRect;
  fillRectRgba(rgba, w, h, sx, sy, sw, sh, paperLum);
  drawShirorekhaText(rgba, w, h, sx, sy, sw, sh, 7);
  return rgba;
}

describe("bright-sheet localization (detectSheetCropBox & cropRgba)", () => {
  it("crops a bright document sheet surrounded on 4 sides by a dark desk with 1.2% inset and prevents flatten edge amplification", () => {
    const W = 1000;
    const H = 800;
    const sheet: [number, number, number, number] = [180, 120, 640, 560];
    const rgba = makePhonePhotoSheet(W, H, sheet, 22, 238);

    const cropBox = detectSheetCropBox(rgba, W, H);
    expect(cropBox).not.toBeNull();
    const [cx, cy, cw, ch] = cropBox!;

    // Crop box must stay strictly inside the sheet (stripping dark desk edges via 1.2% inset)
    expect(cx).toBeGreaterThanOrEqual(sheet[0]);
    expect(cy).toBeGreaterThanOrEqual(sheet[1]);
    expect(cx + cw).toBeLessThanOrEqual(sheet[0] + sheet[2]);
    expect(cy + ch).toBeLessThanOrEqual(sheet[1] + sheet[3]);
    // Should preserve > 85% of the sheet dimensions
    expect(cw).toBeGreaterThan(sheet[2] * 0.85);
    expect(ch).toBeGreaterThan(sheet[3] * 0.85);

    const cropped = cropRgba(rgba, W, H, cropBox!);
    expect(cropped.width).toBe(cw);
    expect(cropped.height).toBe(ch);

    // No dark desk border pixels should remain along the cropped perimeter
    const borderLum: number[] = [];
    for (let x = 0; x < cropped.width; x++) {
      borderLum.push(cropped.rgba[x * 4]);
      borderLum.push(cropped.rgba[((cropped.height - 1) * cropped.width + x) * 4]);
    }
    const minBorder = Math.min(...borderLum);
    expect(minBorder).toBeGreaterThan(180);

    // Flatten on the cropped sheet should keep clean paper background without dark-border amplification
    const croppedGray = suppressRedMarks(cropped.rgba, cropped.width, cropped.height, false);
    const { fl } = flatten(croppedGray, cropped.width, cropped.height, true);
    let paperPixels = 0;
    for (let i = 0; i < fl.length; i++) {
      if (fl[i] >= 220) paperPixels++;
    }
    expect(paperPixels / fl.length).toBeGreaterThan(0.75);

    // DBNet effective resolution on a small card improves when cropped
    const uncroppedDb = dbInputSize(2000, 1500);
    const croppedDb = dbInputSize(Math.round(cw * 2), Math.round(ch * 1.875));
    const uncroppedCardPx = (sheet[2] * 2) * (uncroppedDb.nw / 2000);
    const croppedCardPx = croppedDb.nw;
    expect(croppedCardPx).toBeGreaterThan(uncroppedCardPx * 1.3);
  });

  it("crops a bright sheet surrounded on 3 sides by a dark desk (touching 1 frame edge)", () => {
    const W = 800;
    const H = 600;
    // Touches bottom edge (y + h == H), dark desk on top, left, and right
    const rgba = makePhonePhotoSheet(W, H, [120, 100, 560, 500], 25, 240);
    const cropBox = detectSheetCropBox(rgba, W, H);
    expect(cropBox).not.toBeNull();
    expect(cropBox![0]).toBeGreaterThanOrEqual(120);
    expect(cropBox![1]).toBeGreaterThanOrEqual(100);
    expect(cropBox![2]).toBeLessThanOrEqual(560);
  });

  it("skips cropping on already-cropped clean flatbed scans", () => {
    const W = 800;
    const H = 1000;
    const rgba = makeSolidRgba(W, H, 248);
    drawShirorekhaText(rgba, W, H, 0, 0, W, H, 10);
    expect(detectSheetCropBox(rgba, W, H)).toBeNull();
  });

  it("skips cropping on full-frame pages with corner shadows or half-page shadow", () => {
    const W = 800;
    const H = 600;
    // Corner shadow in top-left only
    const cornerShadow = makeSolidRgba(W, H, 242);
    for (let y = 0; y < 220; y++) {
      for (let x = 0; x < 260; x++) {
        if (x + y < 260) {
          const off = (y * W + x) * 4;
          cornerShadow[off] = 70;
          cornerShadow[off + 1] = 70;
          cornerShadow[off + 2] = 70;
        }
      }
    }
    drawShirorekhaText(cornerShadow, W, H, 0, 0, W, H, 7);
    expect(detectSheetCropBox(cornerShadow, W, H)).toBeNull();

    // Strong half-page shadow (left 40% dark, right 60% bright — only 1 dark side)
    const halfShadow = makeSolidRgba(W, H, 242);
    fillRectRgba(halfShadow, W, H, 0, 0, Math.floor(W * 0.38), H, 75);
    drawShirorekhaText(halfShadow, W, H, 0, 0, W, H, 7);
    expect(detectSheetCropBox(halfShadow, W, H)).toBeNull();
  });

  it("skips cropping when dark borders appear on only 1 or 2 sides", () => {
    const W = 800;
    const H = 600;
    // 2 dark sides (top and left only)
    const twoSides = makePhonePhotoSheet(W, H, [140, 110, W - 140, H - 110], 25, 240);
    expect(detectSheetCropBox(twoSides, W, H)).toBeNull();
  });

  it("skips cropping when bright-minus-dark contrast is below 40 luminance levels", () => {
    const W = 800;
    const H = 600;
    const lowContrast = makePhonePhotoSheet(W, H, [140, 100, 520, 400], 185, 210);
    expect(detectSheetCropBox(lowContrast, W, H)).toBeNull();
  });

  it("skips cropping when bright region is smaller than 20% of the frame", () => {
    const W = 800;
    const H = 600;
    // 200x150 = 30,000 px = 6.25% of frame
    const tiny = makePhonePhotoSheet(W, H, [300, 225, 200, 150], 20, 245);
    expect(detectSheetCropBox(tiny, W, H)).toBeNull();
  });

  it("retains 100% of both cards in a 1200x1600 two-card dark-desk scan while ignoring tiny desk glare", () => {
    const W = 1200;
    const H = 1600;
    const card1: [number, number, number, number] = [150, 120, 900, 560];
    const card2: [number, number, number, number] = [180, 860, 840, 560];
    const rgba = makeSolidRgba(W, H, 24);
    fillRectRgba(rgba, W, H, ...card1, 238);
    drawShirorekhaText(rgba, W, H, ...card1, 7);
    fillRectRgba(rgba, W, H, ...card2, 238);
    drawShirorekhaText(rgba, W, H, ...card2, 7);
    // Tiny stray glare speck in top-left desk corner (should not expand union box to frame edge)
    fillRectRgba(rgba, W, H, 10, 10, 18, 18, 240);

    const cropBox = detectSheetCropBox(rgba, W, H);
    expect(cropBox).not.toBeNull();
    const [cx, cy, cw, ch] = cropBox!;

    // Outer dark desk margins are trimmed
    expect(cx).toBeGreaterThan(100);
    expect(cy).toBeGreaterThan(80);
    expect(cx + cw).toBeLessThan(W - 100);
    expect(cy + ch).toBeLessThan(H - 100);

    // 100% of both cards are retained inside the union crop box
    for (const [rx, ry, rw, rh] of [card1, card2]) {
      const ix0 = Math.max(cx, rx);
      const iy0 = Math.max(cy, ry);
      const ix1 = Math.min(cx + cw, rx + rw);
      const iy1 = Math.min(cy + ch, ry + rh);
      const retainedArea = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
      expect(retainedArea).toBe(rw * rh);
    }
  });

  it("clips fewer than 2 pixels on any bright card edge on a 1600x1200 tight single-card scan", () => {
    const W = 1600;
    const H = 1200;
    const card: [number, number, number, number] = [280, 180, 1040, 840];
    const rgba = makePhonePhotoSheet(W, H, card, 22, 238);

    const cropBox = detectSheetCropBox(rgba, W, H);
    expect(cropBox).not.toBeNull();
    const [cx, cy, cw, ch] = cropBox!;

    // No dark desk border outside the card
    expect(cx).toBeGreaterThanOrEqual(card[0]);
    expect(cy).toBeGreaterThanOrEqual(card[1]);
    expect(cx + cw).toBeLessThanOrEqual(card[0] + card[2]);
    expect(cy + ch).toBeLessThanOrEqual(card[1] + card[3]);

    // Fewer than 2 pixels clipped on every bright card edge (< 0.5% width/height loss)
    const clipLeft = cx - card[0];
    const clipTop = cy - card[1];
    const clipRight = card[0] + card[2] - (cx + cw);
    const clipBottom = card[1] + card[3] - (cy + ch);
    expect(clipLeft).toBeLessThan(2);
    expect(clipTop).toBeLessThan(2);
    expect(clipRight).toBeLessThan(2);
    expect(clipBottom).toBeLessThan(2);
    expect((card[2] - cw) / card[2]).toBeLessThan(0.005);
    expect((card[3] - ch) / card[3]).toBeLessThan(0.005);
  });
});

describe("orthogonal rotation and 4-way orientation analysis helpers", () => {
  it("rotates RGBA and grayscale losslessly across 0, 90, 180, and 270 degrees", () => {
    const w = 4;
    const h = 3;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = i * 10;
      rgba[i * 4 + 1] = i * 10 + 1;
      rgba[i * 4 + 2] = i * 10 + 2;
      rgba[i * 4 + 3] = 255;
    }

    const r90 = rotateRgbaOrthogonal(rgba, w, h, 90);
    expect(r90.width).toBe(h);
    expect(r90.height).toBe(w);
    // Top-left (0,0) -> top-right (h-1, 0)
    expect(r90.rgba[(0 * h + (h - 1)) * 4]).toBe(0);

    const r270Back = rotateRgbaOrthogonal(r90.rgba, r90.width, r90.height, 270);
    expect(r270Back.width).toBe(w);
    expect(r270Back.height).toBe(h);
    expect(Array.from(r270Back.rgba)).toEqual(Array.from(rgba));

    const r180 = rotateRgbaOrthogonal(rgba, w, h, 180);
    const r180Back = rotateRgbaOrthogonal(r180.rgba, r180.width, r180.height, 180);
    expect(Array.from(r180Back.rgba)).toEqual(Array.from(rgba));

    const gray = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const g90 = rotateGrayOrthogonal(gray, 3, 2, 90);
    expect(g90.width).toBe(2);
    expect(g90.height).toBe(3);
    const gBack = rotateGrayOrthogonal(g90.gray, g90.width, g90.height, 270);
    expect(Array.from(gBack.gray)).toEqual(Array.from(gray));

    const strip = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    expect(Array.from(rotateFloat180(strip))).toEqual(Array.from(new Float32Array([0.4, 0.3, 0.2, 0.1])));
  });

  it("distinguishes horizontal (0/180 deg) from vertical (90/270 deg) text pages", () => {
    const W = 560;
    const H = 720;
    const upright = makeSolidRgba(W, H, 245);
    drawShirorekhaText(upright, W, H, 0, 0, W, H, 9);

    expect(detectTextAxis(upright, W, H).axis).toBe("horizontal");

    const rot180 = rotateRgbaOrthogonal(upright, W, H, 180);
    expect(detectTextAxis(rot180.rgba, rot180.width, rot180.height).axis).toBe("horizontal");

    const rot90 = rotateRgbaOrthogonal(upright, W, H, 90);
    expect(detectTextAxis(rot90.rgba, rot90.width, rot90.height).axis).toBe("vertical");

    const rot270 = rotateRgbaOrthogonal(upright, W, H, 270);
    expect(detectTextAxis(rot270.rgba, rot270.width, rot270.height).axis).toBe("vertical");
  });

  it("extracts up to 3 high-ink text strips while ignoring square stamps", () => {
    const W = 600;
    const H = 700;
    const page = makeSolidRgba(W, H, 246);
    drawShirorekhaText(page, W, H, 0, 0, W, H, 8);
    // Add a square stamp in the corner
    fillRectRgba(page, W, H, 40, 560, 70, 70, 30);

    const gray = suppressRedMarks(page, W, H, false);
    const boxes = extractOrientationProbeBoxes(gray, W, H, 3);
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    expect(boxes.length).toBeLessThanOrEqual(3);
    for (const [, , bw, bh] of boxes) {
      expect(bw / bh).toBeGreaterThan(1.8);
    }
  });

  it("enforces safety margins in selectCoarseOrientation so upright pages never falsely flip 180 deg", () => {
    // Weak or ambiguous scores on horizontal pages always stay at 0
    expect(
      selectCoarseOrientation(
        "horizontal",
        [{ text: "कख", conf: 0.35 }],
        [{ text: "कख", conf: 0.42 }]
      )
    ).toBe(0);
    expect(
      selectCoarseOrientation(
        "horizontal",
        [{ text: "कख", conf: 0.78 }],
        [{ text: "कख", conf: 0.85 }]
      )
    ).toBe(0);
    expect(
      selectCoarseOrientation(
        "horizontal",
        [{ text: "", conf: 0.0 }],
        [{ text: "क", conf: 0.9 }] // single char is too weak for a 180 flip
      )
    ).toBe(0);

    // Clear 180-degree win flips to 180
    expect(
      selectCoarseOrientation(
        "horizontal",
        [
          { text: "कख", conf: 0.38 },
          { text: "ग", conf: 0.32 },
        ],
        [
          { text: "कखग", conf: 0.91 },
          { text: "कखग", conf: 0.89 },
        ]
      )
    ).toBe(180);

    // Vertical pages select 90 vs 270
    expect(
      selectCoarseOrientation(
        "vertical",
        [{ text: "कखग", conf: 0.92 }],
        [{ text: "कख", conf: 0.41 }]
      )
    ).toBe(90);
    expect(
      selectCoarseOrientation(
        "vertical",
        [{ text: "कख", conf: 0.38 }],
        [{ text: "कखग", conf: 0.91 }]
      )
    ).toBe(270);

    // Vertical axis falls back to 0 when probes are empty, below 0.08 confidence, or beaten by 0-degree probes
    expect(selectCoarseOrientation("vertical", [], [])).toBe(0);
    expect(
      selectCoarseOrientation(
        "vertical",
        [{ text: "कख", conf: 0.06 }],
        [{ text: "कख", conf: 0.05 }]
      )
    ).toBe(0);
    expect(
      selectCoarseOrientation(
        "vertical",
        [{ text: "कखग", conf: 0.48 }],
        [{ text: "कख", conf: 0.32 }],
        [{ text: "कखग", conf: 0.91 }]
      )
    ).toBe(0);
    expect(
      selectCoarseOrientation(
        "vertical",
        [{ text: "कखग", conf: 0.92 }],
        [{ text: "कख", conf: 0.35 }],
        [{ text: "कख", conf: 0.30 }]
      )
    ).toBe(90);
  });

  it("keeps upright bordered tables horizontal in detectTextAxis by suppressing gridlines and chromatic stamps", () => {
    const W = 720;
    const H = 960;
    const page = makeSolidRgba(W, H, 246);
    // Draw a tall bordered ledger table with strong vertical column rules and horizontal row rules
    const tx = 60;
    const ty = 80;
    const tw = 600;
    const th = 800;
    const cols = 6;
    const rows = 10;
    for (let c = 0; c <= cols; c++) {
      const x = tx + Math.round((c * tw) / cols);
      fillRectRgba(page, W, H, x, ty, 3, th, 20);
    }
    for (let r = 0; r <= rows; r++) {
      const y = ty + Math.round((r * th) / rows);
      fillRectRgba(page, W, H, tx, y, tw, 3, 20);
    }
    // Draw horizontal text inside table cells (staggered per row like real table entries)
    for (let r = 0; r < rows; r++) {
      const ry = ty + Math.round((r * th) / rows) + 12;
      const stagger = (r * 7) % 13;
      for (let c = 0; c < cols; c++) {
        const cx0 = tx + Math.round((c * tw) / cols) + 6 + stagger;
        const cw0 = Math.round(tw / cols) - 12 - stagger;
        drawShirorekhaText(page, W, H, cx0, ry, cw0, 52, 1);
      }
    }
    // Add a vertical red chromatic stamp along the side
    for (let y = 160; y < 780; y++) {
      for (let x = 22; x < 34; x++) {
        const off = (y * W + x) * 4;
        page[off] = 210;
        page[off + 1] = 35;
        page[off + 2] = 35;
      }
    }

    const uprightAxis = detectTextAxis(page, W, H);
    expect(uprightAxis.axis).toBe("horizontal");

    const rotated90 = rotateRgbaOrthogonal(page, W, H, 90);
    expect(detectTextAxis(rotated90.rgba, rotated90.width, rotated90.height).axis).toBe("vertical");
  });

  it("extracts at least 2 valid text-line probe boxes on a dense 25px-pitch A4 card and a 6-degree skewed page", () => {
    // 1. Dense 25px-pitch A4 card (1200x1600)
    const W = 1200;
    const H = 1600;
    const dense = makeSolidRgba(W, H, 246);
    const padX = 120;
    const linePitch = 25;
    const lineH = 15;
    const barH = 4;
    for (let li = 0; li < 48; li++) {
      const ly = 140 + li * linePitch;
      if (ly + lineH >= H - 100) break;
      for (let x = padX; x < W - padX; x++) {
        const rel = x - padX + li * 13;
        if (rel % 44 >= 34) continue;
        for (let dy = 0; dy < barH; dy++) {
          const off = ((ly + dy) * W + x) * 4;
          dense[off] = 25;
          dense[off + 1] = 25;
          dense[off + 2] = 25;
        }
        if (rel % 9 < 2) {
          for (let dy = barH; dy < lineH; dy++) {
            const off = ((ly + dy) * W + x) * 4;
            dense[off] = 40;
            dense[off + 1] = 40;
            dense[off + 2] = 40;
          }
        }
      }
    }
    const denseGray = suppressRedMarks(dense, W, H, false);
    const denseBoxes = extractOrientationProbeBoxes(denseGray, W, H, 3);
    expect(denseBoxes.length).toBeGreaterThanOrEqual(2);
    for (const [, , bw, bh] of denseBoxes) {
      expect(bw / bh).toBeGreaterThanOrEqual(1.8);
    }

    // 2. 6-degree skewed page (900x1100)
    const SW = 900;
    const SH = 1100;
    const base = makeSolidRgba(SW, SH, 246);
    drawShirorekhaText(base, SW, SH, 80, 100, SW - 160, SH - 200, 14);
    const skewedRgba = rotateRgba(base, SW, SH, 6, 246);
    const skewedGray = suppressRedMarks(skewedRgba, SW, SH, false);
    const skewedBoxes = extractOrientationProbeBoxes(skewedGray, SW, SH, 3);
    expect(skewedBoxes.length).toBeGreaterThanOrEqual(2);
    for (const [, , bw, bh] of skewedBoxes) {
      expect(bw / bh).toBeGreaterThanOrEqual(1.8);
    }
  });
});

describe("ocr.worker sheet cropping and 4-way orientation end-to-end protocol", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("glyph-core.int8.onnx")) return new Response(MODEL_BYTES);
        if (url.endsWith("charset.json")) return new Response(CHARSET_BYTES);
        if (url.endsWith("det.onnx")) return new Response(DET_BYTES);
        return new Response(null, { status: 404 });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function loadWorker() {
    vi.resetModules();
    const posted: Array<{ msg: Record<string, unknown>; transfer?: Transferable[] }> = [];
    const fakeSelf: Record<string, unknown> = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>, transfer?: Transferable[]) => {
        posted.push({ msg, transfer });
      }),
      onmessage: null,
    };
    vi.stubGlobal("self", fakeSelf);
    await import("../ocr.worker");
    const dispatch = async (msg: Record<string, unknown>) => {
      const handler = fakeSelf.onmessage as ((ev: { data: Record<string, unknown> }) => Promise<void>) | null;
      if (!handler) throw new Error("Worker onmessage handler not registered");
      await handler({ data: msg });
    };
    return { posted, dispatch };
  }

  it("crops a bright sheet on a dark desk and emits transferable prepared with cropped=true", async () => {
    const { posted, dispatch } = await loadWorker();
    const W = 800;
    const H = 640;
    const rgba = makePhonePhotoSheet(W, H, [140, 100, 520, 440], 20, 240);

    await dispatch({
      type: "run",
      jobId: 10,
      baseUrl: "https://example.test/",
      rgba: rgba.buffer,
      width: W,
      height: H,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    const prepared = posted.find((p) => p.msg.type === "prepared");
    const done = posted.find((p) => p.msg.type === "done");
    expect(prepared).toBeDefined();
    expect(done).toBeDefined();
    expect(prepared!.msg.cropped).toBe(true);
    expect(prepared!.msg.width as number).toBeLessThan(W);
    expect(prepared!.msg.height as number).toBeLessThan(H);
    expect(prepared!.transfer).toEqual([prepared!.msg.rgba]);

    const lines = done!.msg.lines as Array<{ box: [number, number, number, number] }>;
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.box[0] + line.box[2]).toBeLessThanOrEqual(prepared!.msg.width as number);
      expect(line.box[1] + line.box[3]).toBeLessThanOrEqual(prepared!.msg.height as number);
    }
  });

  it.each<{ inputRot: PageRotation; expectedFix: PageRotation }>([
    { inputRot: 90, expectedFix: 270 },
    { inputRot: 180, expectedFix: 180 },
    { inputRot: 270, expectedFix: 90 },
  ])(
    "auto-orients a $inputRot-degree rotated page back upright (coarseRotation=$expectedFix) and aligns boxes",
    async ({ inputRot, expectedFix }) => {
      const { posted, dispatch } = await loadWorker();
      const baseW = 520;
      const baseH = 680;
      const upright = makeSolidRgba(baseW, baseH, 246);
      drawShirorekhaText(upright, baseW, baseH, 0, 0, baseW, baseH, 8);
      const rotatedInput = rotateRgbaOrthogonal(upright, baseW, baseH, inputRot);

      await dispatch({
        type: "run",
        jobId: 20 + inputRot,
        baseUrl: "https://example.test/",
        rgba: rotatedInput.rgba.buffer,
        width: rotatedInput.width,
        height: rotatedInput.height,
        mode: "auto",
        options: { deskew: true, denoise: true },
      });

      const prepared = posted.find((p) => p.msg.type === "prepared");
      const done = posted.find((p) => p.msg.type === "done");
      expect(prepared).toBeDefined();
      expect(done).toBeDefined();
      expect(prepared!.msg.coarseRotation).toBe(expectedFix);
      // Restored dimensions should match original upright portrait aspect (width < height)
      expect(prepared!.msg.width as number).toBe(baseW);
      expect(prepared!.msg.height as number).toBe(baseH);
      expect(prepared!.transfer).toEqual([prepared!.msg.rgba]);

      const lines = done!.msg.lines as Array<{ box: [number, number, number, number] }>;
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line.box[0]).toBeGreaterThanOrEqual(0);
        expect(line.box[1]).toBeGreaterThanOrEqual(0);
        expect(line.box[0] + line.box[2]).toBeLessThanOrEqual(baseW);
        expect(line.box[1] + line.box[3]).toBeLessThanOrEqual(baseH);
      }
    }
  );

  it("crops a 90-degree rotated bright sheet on a dark desk and rotates it upright in a single prepared message", async () => {
    const { posted, dispatch } = await loadWorker();
    const W = 720;
    const H = 880;
    const uprightPhoto = makePhonePhotoSheet(W, H, [110, 120, 500, 640], 22, 240);
    const sidewaysPhoto = rotateRgbaOrthogonal(uprightPhoto, W, H, 90);

    await dispatch({
      type: "run",
      jobId: 29,
      baseUrl: "https://example.test/",
      rgba: sidewaysPhoto.rgba.buffer,
      width: sidewaysPhoto.width,
      height: sidewaysPhoto.height,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    const preparedMessages = posted.filter((p) => p.msg.type === "prepared");
    expect(preparedMessages).toHaveLength(1);
    const prepared = preparedMessages[0];
    expect(prepared.msg.cropped).toBe(true);
    expect(prepared.msg.coarseRotation).toBe(270);
    // Restored portrait sheet: height > width and smaller than original frame
    expect(prepared.msg.height as number).toBeGreaterThan(prepared.msg.width as number);
    expect(prepared.msg.width as number).toBeLessThan(W);
    expect(prepared.msg.height as number).toBeLessThan(H);
    expect(prepared.transfer).toEqual([prepared.msg.rgba]);
  });

  it("bypasses sheet cropping and 4-way orientation in line mode", async () => {
    const { posted, dispatch } = await loadWorker();
    const W = 500;
    const H = 100;
    // Surrounded by dark border AND rotated 180 deg — line mode must ignore both
    const rgba = makePhonePhotoSheet(W, H, [60, 16, 380, 68], 20, 242);
    const flipped = rotateRgbaOrthogonal(rgba, W, H, 180);

    await dispatch({
      type: "run",
      jobId: 30,
      baseUrl: "https://example.test/",
      rgba: flipped.rgba.buffer,
      width: W,
      height: H,
      mode: "line",
      options: { deskew: true, autoCrop: true, autoOrient: true, denoise: true },
    });

    expect(posted.some((p) => p.msg.type === "prepared")).toBe(false);
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });

  it("respects autoCrop=false and autoOrient=false opt-out options", async () => {
    const { posted, dispatch } = await loadWorker();
    const W = 640;
    const H = 520;
    const rgba = makePhonePhotoSheet(W, H, [120, 90, 400, 340], 20, 240);
    const rot90 = rotateRgbaOrthogonal(rgba, W, H, 90);

    await dispatch({
      type: "run",
      jobId: 31,
      baseUrl: "https://example.test/",
      rgba: rot90.rgba.buffer,
      width: rot90.width,
      height: rot90.height,
      mode: "auto",
      options: { deskew: true, autoCrop: false, autoOrient: false, denoise: true },
    });

    const prepared = posted.find((p) => p.msg.type === "prepared");
    expect(prepared?.msg.cropped).toBeUndefined();
    expect(prepared?.msg.coarseRotation).toBeUndefined();
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });

  it("forwards cropped and coarseRotation metadata through OcrClient onPrepared", () => {
    let workerInstance: { onmessage: ((ev: MessageEvent) => void) | null; postMessage: ReturnType<typeof vi.fn> } | null = null;
    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage = vi.fn();
      constructor() {
        workerInstance = this;
      }
    }
    vi.stubGlobal("Worker", MockWorker);

    const client = new OcrClient();
    const onPrepared = vi.fn();
    const jobId = client.run(
      { rgba: new ArrayBuffer(16), width: 2, height: 2 },
      "auto",
      {
        onStatus: () => {},
        onPrepared,
        onLine: () => {},
        onTable: () => {},
        onDone: () => {},
        onError: () => {},
      },
      { deskew: true }
    );

    const buf = new ArrayBuffer(32);
    workerInstance!.onmessage!({
      data: {
        type: "prepared",
        jobId,
        deskewAngle: 0,
        width: 4,
        height: 2,
        rgba: buf,
        cropped: true,
        coarseRotation: 90,
      },
    } as MessageEvent);

    expect(onPrepared).toHaveBeenCalledWith({
      deskewAngle: 0,
      width: 4,
      height: 2,
      rgba: buf,
      cropped: true,
      coarseRotation: 90,
    });
  });

  it("keeps an upright bordered table at 0 degrees in the worker without false 90-degree rotation", async () => {
    const { posted, dispatch } = await loadWorker();
    const W = 640;
    const H = 840;
    const tablePage = makeSolidRgba(W, H, 246);
    const tx = 50;
    const ty = 60;
    const tw = 540;
    const th = 720;
    for (let c = 0; c <= 5; c++) {
      fillRectRgba(tablePage, W, H, tx + Math.round((c * tw) / 5), ty, 3, th, 20);
    }
    for (let r = 0; r <= 8; r++) {
      fillRectRgba(tablePage, W, H, tx, ty + Math.round((r * th) / 8), tw, 3, 20);
    }
    for (let r = 0; r < 8; r++) {
      const ry = ty + Math.round((r * th) / 8) + 12;
      for (let c = 0; c < 5; c++) {
        drawShirorekhaText(tablePage, W, H, tx + Math.round((c * tw) / 5) + 6, ry, Math.round(tw / 5) - 12, 56, 1);
      }
    }

    await dispatch({
      type: "run",
      jobId: 40,
      baseUrl: "https://example.test/",
      rgba: tablePage.buffer,
      width: W,
      height: H,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    const prepared = posted.find((p) => p.msg.type === "prepared");
    expect(prepared?.msg.coarseRotation).toBeUndefined();
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });

  it("detects 180-degree flips on a 6-degree skewed upside-down card with chromatic stamp and yellow security print", async () => {
    const { posted, dispatch } = await loadWorker();
    const W = 720;
    const H = 900;
    const card = makeSolidRgba(W, H, 246);
    // Yellow security print stripes covering ~15% of the page
    for (let y = 100; y < 800; y += 20) {
      for (let dy = 0; dy < 4; dy++) {
        for (let x = 80; x < 640; x++) {
          const off = ((y + dy) * W + x) * 4;
          card[off] = 248;
          card[off + 1] = 236;
          card[off + 2] = 85;
        }
      }
    }
    drawShirorekhaText(card, W, H, 60, 80, W - 120, H - 160, 10);
    // Red rubber stamp over the lower-right corner
    for (let y = 660; y < 740; y++) {
      for (let x = 520; x < 600; x++) {
        const off = (y * W + x) * 4;
        card[off] = 215;
        card[off + 1] = 45;
        card[off + 2] = 45;
      }
    }

    // Flip 180 degrees and skew by 6 degrees
    const upsideDown = rotateRgbaOrthogonal(card, W, H, 180);
    const skewedUpsideDown = rotateRgba(upsideDown.rgba, W, H, 6, 246);

    await dispatch({
      type: "run",
      jobId: 41,
      baseUrl: "https://example.test/",
      rgba: skewedUpsideDown.buffer,
      width: W,
      height: H,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    const prepared = posted.find((p) => p.msg.type === "prepared");
    expect(prepared).toBeDefined();
    expect(prepared!.msg.coarseRotation).toBe(180);
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });

  it("detects 180-degree flips on an upside-down dense 25px-pitch card", async () => {
    const { posted, dispatch } = await loadWorker();
    const W = 800;
    const H = 1000;
    const dense = makeSolidRgba(W, H, 246);
    const padX = 90;
    const linePitch = 25;
    const lineH = 15;
    const barH = 5;
    for (let li = 0; li < 30; li++) {
      const ly = 110 + li * linePitch;
      if (ly + lineH >= H - 90) break;
      for (let x = padX; x < W - padX; x++) {
        const rel = x - padX + li * 13;
        if (rel % 44 >= 34) continue;
        for (let dy = 0; dy < barH; dy++) {
          const off = ((ly + dy) * W + x) * 4;
          dense[off] = 25;
          dense[off + 1] = 25;
          dense[off + 2] = 25;
        }
        if (rel % 9 < 2) {
          for (let dy = barH; dy < lineH; dy++) {
            const off = ((ly + dy) * W + x) * 4;
            dense[off] = 40;
            dense[off + 1] = 40;
            dense[off + 2] = 40;
          }
        }
      }
    }
    const upsideDown = rotateRgbaOrthogonal(dense, W, H, 180);

    await dispatch({
      type: "run",
      jobId: 42,
      baseUrl: "https://example.test/",
      rgba: upsideDown.rgba.buffer,
      width: W,
      height: H,
      mode: "auto",
      options: { deskew: true, denoise: true },
    });

    const prepared = posted.find((p) => p.msg.type === "prepared");
    expect(prepared).toBeDefined();
    expect(prepared!.msg.coarseRotation).toBe(180);
    expect(posted.some((p) => p.msg.type === "done")).toBe(true);
  });

  it("keeps sheet cropping + axis detection + probe extraction well under 300ms on a 1600x1200 phone photo", () => {
    const W = 1600;
    const H = 1200;
    const rgba = makePhonePhotoSheet(W, H, [280, 180, 1040, 840], 24, 238);

    const t0 = performance.now();
    const cropBox = detectSheetCropBox(rgba, W, H);
    expect(cropBox).not.toBeNull();
    const cropped = cropRgba(rgba, W, H, cropBox!);
    const axisRes = detectTextAxis(cropped.rgba, cropped.width, cropped.height);
    const gray = suppressRedMarks(cropped.rgba, cropped.width, cropped.height, false);
    const probes = extractOrientationProbeBoxes(gray, cropped.width, cropped.height, 3);
    const elapsedMs = performance.now() - t0;

    expect(axisRes.axis).toBe("horizontal");
    expect(probes.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(300);
  });
});
