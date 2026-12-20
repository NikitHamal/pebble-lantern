import { describe, expect, it } from "vitest";
import type { Box } from "../detect";
import { orderRegions } from "../layout";

type Block = { id: string; box: Box };

const mk = (id: string, x: number, y: number, w: number, h: number): Block => ({
  id,
  box: [x, y, w, h],
});

describe("orderRegions (recursive XY-cut layout)", () => {
  it("outputs all left-column items before right-column items in a two-column form", () => {
    // Median height = 20 -> vertical gutter threshold = 40; gutter here is 280 - (20 + 180) = 80
    const items: Block[] = [
      mk("R2", 280, 100, 180, 20),
      mk("L2", 20, 100, 180, 20),
      mk("R1", 280, 60, 180, 20),
      mk("L3", 20, 140, 180, 20),
      mk("L1", 20, 60, 180, 20),
      mk("R3", 280, 140, 180, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["L1", "L2", "L3", "R1", "R2", "R3"]);
  });

  it("orders a full-width header first, then splits a dual-sided scan column by column", () => {
    const items: Block[] = [
      mk("R2", 300, 115, 180, 20),
      mk("L1", 20, 75, 180, 20),
      mk("HEADER", 20, 10, 460, 24),
      mk("R1", 300, 75, 180, 20),
      mk("L2", 20, 115, 180, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["HEADER", "L1", "L2", "R1", "R2"]);
  });

  it("orders mixed lines and tables column-by-column in dual-sided documents", () => {
    const items: Block[] = [
      mk("right-table", 320, 100, 200, 80),
      mk("left-line-2", 20, 110, 200, 20),
      mk("right-heading", 320, 50, 200, 22),
      mk("left-line-1", 20, 50, 200, 20),
      mk("left-line-3", 20, 150, 200, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual([
      "left-line-1",
      "left-line-2",
      "left-line-3",
      "right-heading",
      "right-table",
    ]);
  });

  it("keeps single-column forms and sparse single-row pairs in top-to-bottom, left-to-right order", () => {
    // Only 1 item on the right side of a large horizontal gap -> must NOT trigger a vertical column cut
    const items: Block[] = [
      mk("row2-left", 20, 80, 120, 20),
      mk("row1-right", 280, 20, 100, 20),
      mk("row1-left", 20, 22, 120, 20),
      mk("row3-left", 20, 140, 120, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["row1-left", "row1-right", "row2-left", "row3-left"]);
  });

  it("does not let a stray margin box mask a genuine two-column gutter", () => {
    // Genuine two-column gutter: 260 - 180 = 80 (>= 40) with 2 items left, 3 items right.
    // Stray margin stamp far right: 600 - 420 = 180, but only 1 item on its right.
    const items: Block[] = [
      mk("R2", 260, 100, 160, 20),
      mk("L2", 20, 100, 160, 20),
      mk("STAMP", 600, 60, 40, 20),
      mk("R1", 260, 60, 160, 20),
      mk("L1", 20, 60, 160, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["L1", "L2", "R1", "STAMP", "R2"]);
  });

  it("caps recursion at depth 12 and still returns all items in top-to-bottom order", () => {
    // 20 vertically stacked sections separated by > 0.7 * lineHeight gaps -> would recurse > 12 deep
    const items: Block[] = Array.from({ length: 20 }, (_, i) =>
      mk(`L${i}`, 20, (19 - i) * 60, 200, 20)
    );

    const ordered = orderRegions(items);
    expect(ordered).toHaveLength(20);
    expect(ordered.map((b) => b.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `L${19 - i}`)
    );
  });

  it("handles empty and single-item inputs without mutating the source array", () => {
    const single = [mk("ONLY", 10, 10, 100, 20)];
    expect(orderRegions([])).toEqual([]);
    const res = orderRegions(single);
    expect(res).toEqual(single);
    expect(res).not.toBe(single);
  });
});
