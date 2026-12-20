/* Lightweight page rotation helper kept separate from detect.ts / canvas deskew math. */

export type PageRotation = 0 | 90 | 180 | 270;

export function nextPageRotation(rot: PageRotation): PageRotation {
  return (((rot + 90) % 360) as PageRotation);
}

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
