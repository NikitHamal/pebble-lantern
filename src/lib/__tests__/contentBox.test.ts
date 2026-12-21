import { describe, expect, it } from "vitest";
import { findContentBox } from "../contentBox";

const W = 566;
const H = 800;

function page(paint: (rect: (x: number, y: number, w: number, h: number, rgb?: number[]) => void) => void) {
  const px = new Uint8ClampedArray(W * H * 4).fill(255);
  paint((x, y, w, h, rgb = [20, 20, 20]) => {
    for (let j = y; j < Math.min(H, y + h); j++)
      for (let i = x; i < Math.min(W, x + w); i++) px.set(rgb, (j * W + i) * 4);
  });
  return px;
}

type Rect = Parameters<Parameters<typeof page>[0]>[0];
/** Pale yellow card with rows of dark text. */
const card = (rect: Rect) => {
  rect(130, 130, 290, 210, [246, 232, 120]);
  for (let y = 140; y < 330; y += 14) rect(150, y, 200, 6);
};

describe("findContentBox", () => {
  it("finds a card on a blank page, ignoring dust, smudges and scanner edge lines", () => {
    const box = findContentBox(
      page((rect) => {
        card(rect);
        rect(0, 12, 540, 3);
        rect(4, 12, 3, 780);
        rect(200, 20, 120, 20, [215, 215, 215]);
        for (let i = 0; i < 20; i++) rect((i * 97) % 540, 400 + ((i * 53) % 380), 3, 3);
      }),
      W,
      H
    )!;
    expect(box).not.toBeNull();
    const [x, y, w, h] = box;
    expect(x).toBeLessThanOrEqual(130);
    expect(y).toBeLessThanOrEqual(130);
    expect(x + w).toBeGreaterThanOrEqual(420);
    expect(y + h).toBeGreaterThanOrEqual(340);
    expect(w).toBeLessThan(340);
    expect(h).toBeLessThan(260);
  });

  it("widens the box to include writing outside the card", () => {
    const box = findContentBox(page((rect) => (card(rect), rect(60, 420, 40, 12))), W, H)!;
    expect(box[0]).toBeLessThanOrEqual(60);
    expect(box[1] + box[3]).toBeGreaterThanOrEqual(432);
  });

  it("uses the whole page for a full letter, a blank page or a photo", () => {
    const letter = page((rect) => {
      for (let y = 60; y < 740; y += 18) rect(50, y, 460, 7);
    });
    expect(findContentBox(letter, W, H)).toBeNull();
    expect(findContentBox(page(() => {}), W, H)).toBeNull();
    expect(findContentBox(page((rect) => (rect(0, 0, W, H, [120, 100, 80]), card(rect))), W, H)).toBeNull();
  });

  it("keeps a page whose text is far from the card", () => {
    expect(findContentBox(page((rect) => (card(rect), rect(150, 740, 200, 10))), W, H)).toBeNull();
  });

  it("keeps a card's own border and what is printed against it", () => {
    const framed = page((rect) => {
      // A thin frame just inside the edge, with a number touching its left side.
      rect(6, 6, 528, 3);
      rect(6, 780, 528, 3);
      rect(6, 6, 3, 777);
      rect(531, 6, 3, 777);
      rect(12, 200, 90, 14);
      for (let y = 300; y < 600; y += 30) rect(200, y, 200, 10);
    });
    const box = findContentBox(framed, W, H, true)!;
    expect(box[0]).toBeLessThanOrEqual(12);
    expect(box[0] + box[2]).toBeGreaterThanOrEqual(531);
  });
});
