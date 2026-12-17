/* Pure typed-array page analysis for on-device OCR: shadow flattening, red-margin suppression,
   tall-box splitting, notebook row merging, DB-detector post-processing, and crop resampling. */

export type Box = [number, number, number, number]; // x, y, w, h

function boxMean(a: ArrayLike<number>, w: number, h: number, r: number): Float32Array {
  const W = w + 1;
  const I = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += a[y * w + x];
      I[(y + 1) * W + x + 1] = I[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = (I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

/** Converts RGBA to luminance while suppressing red/pink notebook margins and red-ink annotations
 *  (which are bright in the red channel while blue/black/graphite ink stays dark). Guards against all-red pages. */
export function suppressRedMarks(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const n = w * h;
  const gray = new Float32Array(n);
  let redCount = 0;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    if (r > 80 && r - Math.max(g, b) > 22) redCount++;
  }
  if (redCount > 0 && redCount / Math.max(1, n) < 0.18) {
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      if (r > 80 && r - Math.max(g, b) > 22) gray[i] = r;
    }
  }
  return gray;
}

/** Paper-relative brightness: divides out shadows and uneven lighting so paper is ~250 everywhere and ink stays dark. */
export function flatten(gray: ArrayLike<number>, w: number, h: number): { fl: Float32Array; bg: Float32Array } {
  const r = Math.max(12, Math.round(Math.max(w, h) / 40));
  const m1 = boxMean(gray, w, h, r);
  const up = new Float32Array(w * h);
  for (let i = 0; i < up.length; i++) up[i] = Math.max(gray[i], m1[i]);
  const bg = boxMean(up, w, h, r);
  const fl = new Float32Array(w * h);
  for (let i = 0; i < fl.length; i++) fl[i] = Math.max(0, Math.min(255, (gray[i] / Math.max(20, bg[i])) * 250));
  return { fl, bg };
}

/** Area-averaging resize of a region of a grayscale image to W x H (values 0..1). */
export function resizeRegion(
  src: ArrayLike<number>, sw: number, sh: number,
  bx: number, by: number, bw: number, bh: number,
  W: number, H: number, fill = 250
): Float32Array {
  const out = new Float32Array(W * H);
  const sx = bw / W, sy = bh / H;
  for (let v = 0; v < H; v++) {
    const ya = by + v * sy, yb = ya + sy;
    const iy0 = Math.floor(ya), iy1 = Math.max(iy0 + 1, Math.ceil(yb));
    for (let u = 0; u < W; u++) {
      const xa = bx + u * sx, xb = xa + sx;
      const ix0 = Math.floor(xa), ix1 = Math.max(ix0 + 1, Math.ceil(xb));
      let s = 0, wsum = 0;
      for (let y = iy0; y < iy1; y++) {
        const wy = Math.min(yb, y + 1) - Math.max(ya, y);
        if (wy <= 0) continue;
        for (let x = ix0; x < ix1; x++) {
          const wx = Math.min(xb, x + 1) - Math.max(xa, x);
          if (wx <= 0) continue;
          const val = x >= 0 && y >= 0 && x < sw && y < sh ? src[y * sw + x] : fill;
          s += val * wx * wy;
          wsum += wx * wy;
        }
      }
      out[v * W + u] = (wsum ? s / wsum : fill) / 255;
    }
  }
  return out;
}

export const DB = { thresh: 0.3, boxThresh: 0.55, unclip: 1.6, maxSide: 1280, minSide: 640 };

export function dbInputSize(w: number, h: number) {
  let s = 1;
  if (Math.max(h, w) > DB.maxSide) s = DB.maxSide / Math.max(h, w);
  else if (Math.min(h, w) < DB.minSide) s = Math.min(DB.minSide / Math.min(h, w), DB.maxSide / Math.max(h, w));
  return { nh: Math.max(32, Math.round((h * s) / 32) * 32), nw: Math.max(32, Math.round((w * s) / 32) * 32) };
}

function mergeBoxes(input: Box[]): Box[] {
  const bx = input.map((b) => [...b] as Box);
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < bx.length; i++) {
      for (let j = i + 1; j < bx.length; j++) {
        const a = bx[i], b = bx[j];
        const oy = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
        const gap = Math.max(a[0], b[0]) - Math.min(a[0] + a[2], b[0] + b[2]);
        if (oy > 0.6 * Math.min(a[3], b[3]) && gap < 0.9 * Math.max(a[3], b[3]) && Math.min(a[3], b[3]) > 0.55 * Math.max(a[3], b[3])) {
          const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]);
          const x1 = Math.max(a[0] + a[2], b[0] + b[2]), y1 = Math.max(a[1] + a[3], b[1] + b[3]);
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

/** Splits vertically merged handwritten line boxes at the deepest horizontal ink valley. */
export function splitTallBoxes(boxes: Box[], flGray: ArrayLike<number>, W: number, H: number): Box[] {
  if (boxes.length < 4) return boxes;
  const hs = boxes.map((b) => b[3]).sort((a, b) => a - b);
  const medH = hs[hs.length >> 1];
  const out: Box[] = [];
  const maybeSplit = (b: Box, depth: number) => {
    const [x, y, w, h] = b;
    if (depth >= 2 || h <= 1.65 * medH || w < 1.5 * h) { out.push(b); return; }
    const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(W, Math.ceil(x + w));
    const y0 = Math.max(0, Math.floor(y)), y1 = Math.min(H, Math.ceil(y + h));
    const bh = y1 - y0, bw = x1 - x0;
    if (bh < 24 || bw < 12) { out.push(b); return; }
    const prof = new Float32Array(bh);
    let sum = 0;
    for (let yy = 0; yy < bh; yy++) {
      let s = 0;
      const off = (y0 + yy) * W;
      for (let xx = x0; xx < x1; xx++) s += 255 - flGray[off + xx];
      prof[yy] = s / bw;
      sum += prof[yy];
    }
    const mean = sum / bh;
    const a = Math.floor(bh * 0.28), c = Math.floor(bh * 0.72);
    if (c <= a + 2) { out.push(b); return; }
    let idx = a, best = prof[a];
    for (let yy = a + 1; yy < c; yy++) if (prof[yy] < best) { best = prof[yy]; idx = yy; }
    if (best < 0.65 * mean && idx >= 12 && bh - idx >= 12) {
      maybeSplit([x, y, w, idx + 2], depth + 1);
      maybeSplit([x, y + idx - 2, w, h - idx + 2], depth + 1);
    } else {
      out.push(b);
    }
  };
  for (const b of boxes) maybeSplit(b, 0);
  return out;
}

/** Groups detector boxes into handwritten text rows without jumping across page gutters. */
export function mergeRows(boxes: Box[], gapH = 2.2, ov = 0.4, dcy = 0.6): Box[] {
  const rows: Box[][] = [];
  for (const b of [...boxes].sort((a, c) => a[0] - c[0])) {
    let placed = false;
    const sorted = [...rows].sort((r1, r2) => {
      const l1 = r1[r1.length - 1], l2 = r2[r2.length - 1];
      return Math.abs((l1[1] + l1[3] / 2) - (b[1] + b[3] / 2)) - Math.abs((l2[1] + l2[3] / 2) - (b[1] + b[3] / 2));
    });
    for (const r of sorted) {
      const l = r[r.length - 1];
      const oy = Math.min(l[1] + l[3], b[1] + b[3]) - Math.max(l[1], b[1]);
      const same =
        oy > ov * Math.min(l[3], b[3]) &&
        Math.abs((l[1] + l[3] / 2) - (b[1] + b[3] / 2)) < dcy * Math.max(l[3], b[3]) &&
        b[0] - (l[0] + l[2]) < gapH * Math.max(l[3], b[3]);
      if (same) { r.push([...b] as Box); placed = true; break; }
    }
    if (!placed) rows.push([[...b] as Box]);
  }
  const out: Box[] = rows.map((r) => {
    const x0 = Math.min(...r.map((b) => b[0])), y0 = Math.min(...r.map((b) => b[1]));
    const x1 = Math.max(...r.map((b) => b[0] + b[2])), y1 = Math.max(...r.map((b) => b[1] + b[3]));
    return [x0, y0, x1 - x0, y1 - y0];
  });
  out.sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2));
  return out;
}

export function readingOrder(boxes: Box[]): Box[] {
  const bx = [...boxes].sort((a, b) => a[1] + a[3] / 2 - (b[1] + b[3] / 2));
  const rows: { cy: number; items: Box[] }[] = [];
  for (const b of bx) {
    const cy = b[1] + b[3] / 2, last = rows[rows.length - 1];
    if (last && Math.abs(cy - last.cy) < 0.5 * b[3]) last.items.push(b);
    else rows.push({ cy, items: [b] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a[0] - b[0]));
}

/** Converts a DB probability map into bounding boxes in original image coordinates. */
export function dbBoxes(pm: ArrayLike<number>, nh: number, nw: number, W: number, H: number): Box[] {
  const sx = nw / W, sy = nh / H;
  const lab = new Int32Array(nh * nw), queue = new Int32Array(nh * nw);
  const boxes: Box[] = [];
  let id = 0;
  for (let start = 0; start < nh * nw; start++) {
    if (lab[start] || pm[start] <= DB.thresh) continue;
    id++;
    let qh = 0, qt = 0;
    queue[qt++] = start;
    lab[start] = id;
    let x0 = nw, y0 = nh, x1 = 0, y1 = 0, area = 0, sum = 0;
    while (qh < qt) {
      const p = queue[qh++];
      const y = (p / nw) | 0, x = p - y * nw;
      area++;
      sum += pm[p];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= nw || yy >= nh) continue;
          const q = yy * nw + xx;
          if (!lab[q] && pm[q] > DB.thresh) { lab[q] = id; queue[qt++] = q; }
        }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < 3 || bh < 3 || area < 12 || sum / area < DB.boxThresh) continue;
    const dd = (area * DB.unclip) / (2 * (bw + bh));
    const ax0 = Math.max(0, Math.floor((x0 - dd) / sx)), ay0 = Math.max(0, Math.floor((y0 - dd) / sy));
    const ax1 = Math.min(W, Math.ceil((x0 + bw + dd) / sx)), ay1 = Math.min(H, Math.ceil((y0 + bh + dd) / sy));
    if (ax1 - ax0 >= 6 && ay1 - ay0 >= 6) boxes.push([ax0, ay0, ax1 - ax0, ay1 - ay0]);
  }
  return readingOrder(mergeBoxes(boxes));
}
