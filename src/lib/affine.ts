import type { Box } from "./detect";
import type { PageRotation } from "./pageRotation";

/** Maps (x, y) to (a*x + c*y + e, b*x + d*y + f). */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

/** Applies `first`, then `second`. */
export function chain(first: Affine, second: Affine): Affine {
  const [a, b, c, d, e, f] = first;
  const [A, B, C, D, E, F] = second;
  return [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
}

/** From the unit square onto a box. */
export function ontoBox([x, y, w, h]: Box): Affine {
  return [w, 0, 0, h, x, y];
}

/** From an image turned clockwise about its centre back to the upright one. Handles the larger, and
 *  possibly shrunken, canvas the turned image was drawn on. */
export function undoTurn(degrees: number, w: number, h: number, turnedW: number, turnedH: number): Affine {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const fullW = w * Math.abs(cos) + h * Math.abs(sin);
  const fullH = w * Math.abs(sin) + h * Math.abs(cos);
  const scale = Math.max(1, fullW / turnedW, fullH / turnedH);
  const [a, b, c, d] = [cos * scale, -sin * scale, sin * scale, cos * scale];
  return [a, b, c, d, w / 2 - (a * turnedW + c * turnedH) / 2, h / 2 - (b * turnedW + d * turnedH) / 2];
}

/** From a rendered page's pixels to fractions of the source page. `area` is the part of the page that
 *  was drawn, in fractions, before the page was turned. */
export function canvasToPage(area: Box, rotation: PageRotation, w: number, h: number): Affine {
  const [uprightW, uprightH] = rotation === 90 || rotation === 270 ? [h, w] : [w, h];
  return chain(
    chain(undoTurn(rotation, uprightW, uprightH, w, h), [1 / uprightW, 0, 0, 1 / uprightH, 0, 0]),
    ontoBox(area)
  );
}

/** The clockwise quarter turn that was undone by a mapping made with `canvasToPage`. */
export function turnOf([a, b]: Affine): PageRotation {
  const quarters = Math.round((Math.atan2(-b, a) * 2) / Math.PI);
  return (((quarters + 4) % 4) * 90) as PageRotation;
}

/** The upright box around a mapped box, kept inside the page. */
export function mapBoxToPage([x, y, w, h]: Box, [a, b, c, d, e, f]: Affine): Box {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
    xs.push(Math.min(1, Math.max(0, a * px + c * py + e)));
    ys.push(Math.min(1, Math.max(0, b * px + d * py + f)));
  }
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  return [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0];
}
