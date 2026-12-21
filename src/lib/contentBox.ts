import type { Box } from "./detect";

/** A document filling more of the page than this gains too little from being enlarged. */
const MAX_CONTENT_SIDE = 0.72;
/** Marks smaller than this share of the page's long side are treated as dust. */
const DUST_SIDE = 0.016;
const TILES_ALONG_PAGE = 160;

interface Blob {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  tiles: number;
  strong: boolean;
}

/** Finds a small document (such as a card) on a mostly blank page and returns its box with a margin,
 *  or null when the page should be used whole. Only dust, faint smudges and the thin dark lines
 *  scanners leave along the page edge are ever left out; any other mark widens the box.
 *  With `isCard` the image is an area holding one card. Its border can run along the edge, so only
 *  dust is left out, and the box may be as large as the area. */
export function findContentBox(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  isCard = false
): Box | null {
  const long = Math.max(w, h);
  const tile = Math.max(2, Math.round(long / TILES_ALONG_PAGE));
  const tw = Math.ceil(w / tile);
  const th = Math.ceil(h / tile);
  if (tw < 20 || th < 20 || rgba.length < w * h * 4) return null;

  const hist = new Uint32Array(256);
  const lum = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    lum[i] = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) | 0;
    hist[lum[i]]++;
  }
  // The blank paper must be the commonest shade and clearly light.
  let paper = 0;
  for (let v = 1; v < 256; v++) if (hist[v] > hist[paper]) paper = v;
  if (paper < 190) return null;

  const ink = new Uint16Array(tw * th);
  const strong = new Uint8Array(tw * th);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const p = i * 4;
      const chroma =
        Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
      if (paper - lum[i] < 30 && chroma < 45) continue;
      const t = ((y / tile) | 0) * tw + ((x / tile) | 0);
      ink[t]++;
      if (paper - lum[i] > 90 || chroma > 80) strong[t] = 1;
    }
  }

  const minInk = Math.max(1, Math.round(tile * tile * 0.06));
  const reach = Math.max(1, Math.round(TILES_ALONG_PAGE * 0.0125));
  const seen = new Uint8Array(tw * th);
  const blobs: Blob[] = [];
  for (let start = 0; start < ink.length; start++) {
    if (seen[start] || ink[start] < minInk) continue;
    seen[start] = 1;
    const queue = [start];
    const b: Blob = { x0: tw, y0: th, x1: 0, y1: 0, tiles: 0, strong: false };
    for (let q = 0; q < queue.length; q++) {
      const ty = (queue[q] / tw) | 0;
      const tx = queue[q] - ty * tw;
      b.tiles++;
      if (strong[queue[q]]) b.strong = true;
      b.x0 = Math.min(b.x0, tx);
      b.x1 = Math.max(b.x1, tx + 1);
      b.y0 = Math.min(b.y0, ty);
      b.y1 = Math.max(b.y1, ty + 1);
      for (let ny = Math.max(0, ty - reach); ny <= Math.min(th - 1, ty + reach); ny++) {
        for (let nx = Math.max(0, tx - reach); nx <= Math.min(tw - 1, tx + reach); nx++) {
          const n = ny * tw + nx;
          if (seen[n] || ink[n] < minInk) continue;
          seen[n] = 1;
          queue.push(n);
        }
      }
    }
    blobs.push(b);
  }

  const dust = Math.ceil(DUST_SIDE * TILES_ALONG_PAGE);
  const edge = Math.ceil(0.04 * TILES_ALONG_PAGE);
  const kept = blobs.filter((b) => {
    if (!b.strong) return false;
    if (b.x1 - b.x0 <= dust && b.y1 - b.y0 <= dust) return false;
    if (isCard) return true;
    // Long and thin along a border: the shadow of the scanner lid or the sheet's edge.
    const besideEdge = b.x1 <= edge || b.x0 >= tw - edge || b.y1 <= edge || b.y0 >= th - edge;
    const spansSide = b.x1 - b.x0 > 0.3 * tw || b.y1 - b.y0 > 0.3 * th;
    const hugsCorner = (b.x0 <= edge || b.x1 >= tw - edge) && (b.y0 <= edge || b.y1 >= th - edge);
    const sparse = b.tiles < 0.12 * (b.x1 - b.x0) * (b.y1 - b.y0);
    return !(spansSide && (besideEdge || (hugsCorner && sparse)));
  });
  if (!kept.length) return null;

  const margin = Math.round(0.015 * long);
  const x0 = Math.max(0, Math.min(...kept.map((b) => b.x0)) * tile - margin);
  const y0 = Math.max(0, Math.min(...kept.map((b) => b.y0)) * tile - margin);
  const x1 = Math.min(w, Math.max(...kept.map((b) => b.x1)) * tile + margin);
  const y1 = Math.min(h, Math.max(...kept.map((b) => b.y1)) * tile + margin);
  const maxSide = isCard ? 1 : MAX_CONTENT_SIDE;
  if (x1 - x0 > maxSide * w || y1 - y0 > maxSide * h) return null;
  if (x1 - x0 < 0.12 * w || y1 - y0 < 0.06 * h) return null;
  return [x0, y0, x1 - x0, y1 - y0];
}
