/* Pure browser canvas preprocessing: manual 90-degree rotation and fast automatic small-angle deskew.
   Downsamples the canvas luminance map to <= 360px before searching [-15°, +15°] so deskew stays
   well under 150ms even on 2200px phone captures. */

import { estimateSkewAngle, flatten } from "./detect";
import { boundedSize } from "./limits";

export type PageRotation = 0 | 90 | 180 | 270;

export function nextPageRotation(rot: PageRotation): PageRotation {
  return (((rot + 90) % 360) as PageRotation);
}

/** Rotates a canvas clockwise by 0, 90, 180, or 270 degrees with white padding. */
export function rotateCanvas90(source: HTMLCanvasElement, rotation: PageRotation): HTMLCanvasElement {
  if (rotation === 0) return source;
  const swap = rotation === 90 || rotation === 270;
  const out = document.createElement("canvas");
  out.width = swap ? source.height : source.width;
  out.height = swap ? source.width : source.height;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.save();
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  ctx.restore();
  return out;
}

/** Estimates page skew in degrees across [-maxAngleDeg, +maxAngleDeg] using a downsampled luminance map. */
export function estimateCanvasSkew(canvas: HTMLCanvasElement, maxAngleDeg = 15): number {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 40 || h < 40) return 0;

  const maxDim = 360;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const sw = Math.max(24, Math.round(w * scale));
  const sh = Math.max(24, Math.round(h * scale));

  const small = document.createElement("canvas");
  small.width = sw;
  small.height = sh;
  const sctx = small.getContext("2d", { willReadFrequently: true })!;
  sctx.fillStyle = "#ffffff";
  sctx.fillRect(0, 0, sw, sh);
  sctx.drawImage(canvas, 0, 0, sw, sh);

  const rgba = sctx.getImageData(0, 0, sw, sh).data;
  const gray = new Float32Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    gray[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  const { fl } = flatten(gray, sw, sh);
  return estimateSkewAngle(fl, sw, sh, maxAngleDeg);
}

/** Rotates a canvas around its center with white padding when detected skew exceeds 0.5 degrees. */
export function deskewCanvas(
  source: HTMLCanvasElement,
  maxAngleDeg = 15
): { canvas: HTMLCanvasElement; skewAngle: number } {
  const skew = estimateCanvasSkew(source, maxAngleDeg);
  if (Math.abs(skew) < 0.5) {
    return { canvas: source, skewAngle: 0 };
  }

  const rad = (-skew * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const rotW = Math.ceil(source.width * cos + source.height * sin);
  const rotH = Math.ceil(source.width * sin + source.height * cos);
  const bounded = boundedSize(rotW, rotH);

  const out = document.createElement("canvas");
  out.width = bounded.width;
  out.height = bounded.height;
  const drawScale = Math.min(1, out.width / rotW, out.height / rotH);
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.save();
  ctx.translate(out.width / 2, out.height / 2);
  if (drawScale < 1) {
    ctx.scale(drawScale, drawScale);
  }
  ctx.rotate(rad);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  ctx.restore();

  return { canvas: out, skewAngle: skew };
}

/** Applies manual 90-degree rotation first, then optional automatic small-angle deskew. */
export function prepareCanvas(
  source: HTMLCanvasElement,
  rotation: PageRotation = 0,
  enableDeskew = true,
  maxAngleDeg = 15
): { canvas: HTMLCanvasElement; rotation: PageRotation; deskewAngle: number } {
  const rotated = rotateCanvas90(source, rotation);
  if (!enableDeskew) {
    return { canvas: rotated, rotation, deskewAngle: 0 };
  }
  const { canvas, skewAngle } = deskewCanvas(rotated, maxAngleDeg);
  return { canvas, rotation, deskewAngle: skewAngle };
}
