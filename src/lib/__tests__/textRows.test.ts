import { describe, expect, it } from "vitest";
import { countTextRows } from "../textRows";

const W = 600;
const H = 120;

/** Letters hanging from a head line, as Devanagari is written, one row per `top`. */
function page(tops: number[], paper = 250, ink = 20): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
  const put = (x: number, y: number, v: number) => rgba.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, paper);
  for (const top of tops) {
    for (let x = 20; x < W - 200; x++) {
      if (x % 60 > 50) continue;
      for (let y = top; y < top + 3; y++) put(x, y, ink);
      if (x % 12 < 3) for (let y = top; y < top + 18; y++) put(x, y, ink);
      // A few vowel signs above and below.
      if (x % 60 < 3) for (let y = top - 7; y < top + 24; y++) put(x, y, ink);
    }
  }
  return rgba;
}

describe("countTextRows", () => {
  it("sees one row with its vowel signs as one", () => {
    expect(countTextRows(page([45]), W, H)).toBe(1);
  });

  it("sees the rows of a cropped paragraph", () => {
    expect(countTextRows(page([10, 45, 80]), W, H, 9)).toBe(3);
    expect(countTextRows(page([10, 45, 80]), W, H)).toBe(2);
  });

  it("reads light text on a dark band the same way", () => {
    expect(countTextRows(page([20, 70], 30, 240), W, H)).toBe(2);
  });

  it("finds nothing on an empty picture", () => {
    expect(countTextRows(page([]), W, H)).toBe(0);
  });
});
