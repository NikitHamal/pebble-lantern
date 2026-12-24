import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as ort from "onnxruntime-web/wasm";
import {
  canSkipInvertedOrientationProbes,
  cropRgba,
  dbInputSize,
  detectSheetCropBox,
  detectTextAxis,
  detectTextAxisFromFlattened,
  downsampleRgbaToGray,
  extractOrientationProbeBoxes,
  flatten,
  rotateFloat180,
  rotateGrayOrthogonal,
  rotateRgbaOrthogonal,
  selectCoarseOrientation,
  suppressRedMarks,
} from "../detect";
import { OcrClient } from "../ocrClient";
import { makeGroups } from "../recognition";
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

  it("matches detectTextAxis when using detectTextAxisFromFlattened on 960px flattened buffers across all 4 rotations", () => {
    const W = 560;
    const H = 720;
    const upright = makeSolidRgba(W, H, 245);
    drawShirorekhaText(upright, W, H, 0, 0, W, H, 9);

    const cases = [
      { rot: 0 as PageRotation, rgba: upright, width: W, height: H },
      { rot: 180 as PageRotation, ...rotateRgbaOrthogonal(upright, W, H, 180) },
      { rot: 90 as PageRotation, ...rotateRgbaOrthogonal(upright, W, H, 90) },
      { rot: 270 as PageRotation, ...rotateRgbaOrthogonal(upright, W, H, 270) },
    ];

    for (const c of cases) {
      const expected = detectTextAxis(c.rgba, c.width, c.height);
      const { gray, width: sw, height: sh } = downsampleRgbaToGray(c.rgba, c.width, c.height, 960);
      const { fl } = flatten(gray, sw, sh, false);
      const actual = detectTextAxisFromFlattened(fl, sw, sh);
      expect(actual.axis).toBe(expected.axis);
    }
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

    // Exact 0.88 boundary semantics for upright short-circuit
    expect(
      selectCoarseOrientation(
        "horizontal",
        [{ text: "कख", conf: 0.88 }],
        [{ text: "कख", conf: 1.0 }]
      )
    ).toBe(180);
    expect(canSkipInvertedOrientationProbes("horizontal", [{ text: "कख", conf: 0.88 }])).toBe(false);
    expect(canSkipInvertedOrientationProbes("horizontal", [{ text: "कख", conf: 0.8801 }])).toBe(true);
    expect(canSkipInvertedOrientationProbes("horizontal", [{ text: "कख", conf: 0.95 }])).toBe(true);
    expect(canSkipInvertedOrientationProbes("vertical", [{ text: "कख", conf: 0.99 }])).toBe(false);
    expect(canSkipInvertedOrientationProbes("horizontal", [])).toBe(false);
  });
});

describe("batched orientation probes and upright short-circuit", () => {
  const chars = "कखग";
  const groups = makeGroups(chars);
  const geo = { height: 64, wstretch: 1, wmax: 896 };

  /** Builds a batched dual-input (`["image", "widths"]`) orientation-aware mock session.
   *  Inspects each item in the batch independently: upright shirorekha strips get `uprightLogit`,
   *  inverted strips get `invertedLogit`. */
  function makeBatchedOrientationSession(uprightLogit = 6, invertedLogit = 0.3) {
    const calls: { dims: readonly number[]; widths: bigint[] }[] = [];
    const session = {
      inputNames: ["image", "widths"],
      outputNames: ["logits"],
      run: vi.fn(async (feeds: Record<string, { data: Float32Array | BigInt64Array; dims: number[] }>) => {
        const tensor = feeds.image as { data: Float32Array; dims: number[] };
        const widthsTensor = feeds.widths as { data: BigInt64Array; dims: number[] };
        const [B, , H, bucketW] = tensor.dims;
        const widths = Array.from(widthsTensor.data);
        calls.push({ dims: [...tensor.dims], widths });

        const T = 3;
        const K = 4;
        const out = new Float32Array(B * T * K);
        const plane = H * bucketW;
        const mid = H >> 1;

        for (let b = 0; b < B; b++) {
          const itemW = Number(widths[b]);
          const base = b * plane;
          let topInk = 0;
          let botInk = 0;
          for (let y = 0; y < H; y++) {
            const off = base + y * bucketW;
            for (let x = 0; x < itemW; x++) {
              const darkness = Math.max(0, 0.85 - tensor.data[off + x]);
              if (y < mid) topInk += darkness;
              else botInk += darkness;
            }
          }
          const upright = topInk > botInk * 1.15;
          const itemOff = b * T * K;
          for (let t = 0; t < T; t++) {
            const row = itemOff + t * K;
            if (upright) {
              out[row + 0] = 0;
              out[row + 1] = 0;
              out[row + 2] = 0;
              out[row + 3] = 0;
              out[row + (t + 1)] = uprightLogit;
            } else {
              out[row + 0] = 0;
              out[row + 1] = 0;
              out[row + 2] = 0;
              out[row + 3] = 0;
              out[row + (t + 1)] = invertedLogit;
            }
          }
        }
        return { logits: { dims: [B, T, K], data: out, dispose: vi.fn() } };
      }),
    } as unknown as ort.InferenceSession;
    return { session, calls };
  }

  function makeUprightPage(W = 560, H = 720): Uint8ClampedArray {
    const rgba = makeSolidRgba(W, H, 246);
    drawShirorekhaText(rgba, W, H, 0, 0, W, H, 8);
    return rgba;
  }

  it("skips Phase B and executes exactly 1 batched session.run on upright horizontal pages under MT-WASM and WebGPU", async () => {
    vi.resetModules();
    const { detectCoarseOrientationForWorker } = await import("../ocr.worker");
    const rgba = makeUprightPage();
    const prevThreads = ort.env.wasm.numThreads;
    try {
      // Multi-threaded WASM policy (numThreads > 1): regression guard against >1 batched ONNX pass
      ort.env.wasm.numThreads = 4;
      const mt = makeBatchedOrientationSession(8, 0.2);
      const mtRot = await detectCoarseOrientationForWorker(
        rgba,
        560,
        720,
        Promise.resolve({ session: mt.session, chars, groups, geo }),
        0
      );
      expect(mtRot).toBe(0);
      expect(mt.calls).toHaveLength(1);
      expect(mt.calls[0].dims[0]).toBeGreaterThan(1);
      expect(mt.calls[0].dims[0]).toBeLessThanOrEqual(3);

      // WebGPU policy (even when wasm.numThreads === 1)
      ort.env.wasm.numThreads = 1;
      const gpu = makeBatchedOrientationSession(8, 0.2);
      const gpuRot = await detectCoarseOrientationForWorker(
        rgba,
        560,
        720,
        Promise.resolve({ session: gpu.session, chars, groups, geo }),
        0,
        { executionProvider: "webgpu" }
      );
      expect(gpuRot).toBe(0);
      expect(gpu.calls).toHaveLength(1);
      expect(gpu.calls[0].dims[0]).toBeGreaterThan(1);
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("skips Phase B and executes at most 3 session.run calls on upright horizontal pages under ST-WASM", async () => {
    vi.resetModules();
    const { detectCoarseOrientationForWorker } = await import("../ocr.worker");
    const rgba = makeUprightPage();
    const prevThreads = ort.env.wasm.numThreads;
    try {
      ort.env.wasm.numThreads = 1;
      const st = makeBatchedOrientationSession(8, 0.2);
      const rot = await detectCoarseOrientationForWorker(
        rgba,
        560,
        720,
        Promise.resolve({ session: st.session, chars, groups, geo }),
        0
      );
      expect(rot).toBe(0);
      expect(st.calls.length).toBeGreaterThanOrEqual(1);
      expect(st.calls.length).toBeLessThanOrEqual(3);
      for (const call of st.calls) {
        expect(call.dims[0]).toBe(1);
      }
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it("still executes Phase B and flips to 180 when Phase A mean confidence is exactly 0.88 and Phase B scores 1.0", async () => {
    vi.resetModules();
    const { detectCoarseOrientationForWorker } = await import("../ocr.worker");
    const rgba = makeUprightPage();
    const prevThreads = ort.env.wasm.numThreads;
    try {
      ort.env.wasm.numThreads = 4;
      // With 4 classes and non-target logits = 0, logit = ln(3 * p / (1 - p)) yields softmax prob p.
      // Use p = 0.88 (nudged down by 1 ulp if needed so float32 softmax is <= 0.88, never > 0.88) for Phase A,
      // and logit = 24 (~1.0) for Phase B.
      const logit88 = Math.log((3 * 0.88) / (1 - 0.88));
      const p88 = Math.exp(Math.fround(logit88)) / (Math.exp(Math.fround(logit88)) + 3);
      const safeLogit88 = p88 > 0.88 ? Math.fround(logit88) - 1e-6 : logit88;
      const boundary = makeBatchedOrientationSession(safeLogit88, 24);
      const rot = await detectCoarseOrientationForWorker(
        rgba,
        560,
        720,
        Promise.resolve({ session: boundary.session, chars, groups, geo }),
        0
      );
      expect(rot).toBe(180);
      // 1 batched call for Phase A + 1 batched call for Phase B
      expect(boundary.calls).toHaveLength(2);
    } finally {
      ort.env.wasm.numThreads = prevThreads;
    }
  });

  it.each<{ inputRot: PageRotation; expectedFix: PageRotation }>([
    { inputRot: 90, expectedFix: 270 },
    { inputRot: 180, expectedFix: 180 },
    { inputRot: 270, expectedFix: 90 },
  ])(
    "batches both Phase A and Phase B on $inputRot-degree rotated pages under MT-WASM and returns $expectedFix",
    async ({ inputRot, expectedFix }) => {
      vi.resetModules();
      const { detectCoarseOrientationForWorker } = await import("../ocr.worker");
      const upright = makeUprightPage(520, 680);
      const rotated = rotateRgbaOrthogonal(upright, 520, 680, inputRot);
      const prevThreads = ort.env.wasm.numThreads;
      try {
        ort.env.wasm.numThreads = 4;
        const mock = makeBatchedOrientationSession(8, 0.2);
        const rot = await detectCoarseOrientationForWorker(
          rotated.rgba,
          rotated.width,
          rotated.height,
          Promise.resolve({ session: mock.session, chars, groups, geo }),
          0
        );
        expect(rot).toBe(expectedFix);
        // 1 batched call for Phase A + 1 batched call for Phase B
        expect(mock.calls).toHaveLength(2);
      } finally {
        ort.env.wasm.numThreads = prevThreads;
      }
    }
  );

  it("aborts promptly between buckets when the job is canceled during orientation probing", async () => {
    vi.resetModules();
    const fakeSelf: Record<string, unknown> = {
      crossOriginIsolated: false,
      postMessage: vi.fn(),
      onmessage: null,
    };
    vi.stubGlobal("self", fakeSelf);
    const { detectCoarseOrientationForWorker } = await import("../ocr.worker");
    const rgba = makeUprightPage();
    const prevThreads = ort.env.wasm.numThreads;
    try {
      ort.env.wasm.numThreads = 1; // Forces 3 separate batch-1 buckets on wide strips
      let runCount = 0;
      const session = {
        inputNames: ["image", "widths"],
        outputNames: ["logits"],
        run: vi.fn(async () => {
          runCount++;
          // Cancel job 0 during the very first bucket
          const handler = fakeSelf.onmessage as ((ev: { data: Record<string, unknown> }) => Promise<void>) | null;
          await handler?.({ data: { type: "cancel", jobId: 0 } });
          return {
            logits: {
              dims: [1, 3, 4],
              data: new Float32Array([0, 0.2, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, 0.2]),
              dispose: vi.fn(),
            },
          };
        }),
      } as unknown as ort.InferenceSession;

      const rot = await detectCoarseOrientationForWorker(
        rgba,
        560,
        720,
        Promise.resolve({ session, chars, groups, geo }),
        0
      );
      expect(rot).toBe(0);
      expect(runCount).toBe(1);
    } finally {
      ort.env.wasm.numThreads = prevThreads;
      vi.unstubAllGlobals();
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
