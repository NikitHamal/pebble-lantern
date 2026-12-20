import { describe, expect, it } from "vitest";
import { readingOrder, type Box } from "../detect";
import { orderRegions } from "../layout";

type Block = { id: string; box: Box };

const mk = (id: string, x: number, y: number, w: number, h: number): Block => ({
  id,
  box: [x, y, w, h],
});

describe("orderRegions (recursive XY-cut layout)", () => {
  it("keeps row-aligned two-column key-value forms in row-by-row left-to-right order", () => {
    // 3 row-aligned label/value pairs separated by a > 2 * lineHeight gutter
    const items: Block[] = [
      mk("R2", 280, 100, 180, 20),
      mk("L2", 20, 100, 180, 20),
      mk("R1", 280, 60, 180, 20),
      mk("L3", 20, 140, 180, 20),
      mk("L1", 20, 60, 180, 20),
      mk("R3", 280, 140, 180, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["L1", "R1", "L2", "R2", "L3", "R3"]);
  });

  it("pairs short printed labels before taller handwritten values on the same row", () => {
    // Printed labels (h=18) paired with taller handwritten values (h=36) whose top edge is higher
    const items: Block[] = [
      mk("val-name", 190, 51, 210, 36), // cy = 69
      mk("lbl-dob", 20, 160, 100, 18), // cy = 169
      mk("val-addr", 190, 101, 200, 36), // cy = 119
      mk("lbl-name", 20, 60, 80, 18), // cy = 69
      mk("val-dob", 190, 151, 160, 36), // cy = 169
      mk("lbl-addr", 20, 110, 90, 18), // cy = 119
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual([
      "lbl-name",
      "val-name",
      "lbl-addr",
      "val-addr",
      "lbl-dob",
      "val-dob",
    ]);
  });

  it("keeps 2-row asymmetric key-value forms in row-by-row order", () => {
    const items: Block[] = [
      mk("V2", 180, 96, 220, 28),
      mk("L1", 20, 60, 80, 20),
      mk("V1", 180, 56, 200, 28),
      mk("L2", 20, 100, 90, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["L1", "V1", "L2", "V2"]);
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

  it("splits genuine multi-row dual-sided documents with independent columns column by column", () => {
    const items: Block[] = [
      mk("HEADER", 20, 10, 500, 24),
      mk("L1", 20, 60, 200, 20),
      mk("L2", 20, 95, 200, 20),
      mk("L3", 20, 130, 200, 20),
      mk("L4", 20, 165, 200, 20),
      mk("R1", 320, 72, 200, 20),
      mk("R2", 320, 118, 200, 20),
      mk("R3", 320, 168, 200, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["HEADER", "L1", "L2", "L3", "L4", "R1", "R2", "R3"]);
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

  it("does not split when two boxes on the right sit on a single row (countDistinctRows < 2)", () => {
    const items: Block[] = [
      mk("L1", 20, 60, 120, 20),
      mk("L2", 20, 100, 120, 20),
      mk("R1a", 240, 60, 60, 20),
      mk("R1b", 320, 60, 60, 20),
    ];

    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual(["L1", "R1a", "R1b", "L2"]);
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

  it("produces identical ordering between detect.readingOrder and layout.orderRegions", () => {
    const cases: Box[][] = [
      // Two-column Nepali form with taller handwritten values
      [
        [190, 51, 210, 36],
        [20, 160, 100, 18],
        [190, 101, 200, 36],
        [20, 60, 80, 18],
        [190, 151, 160, 36],
        [20, 110, 90, 18],
      ],
      // Full-width header + dual-sided scan
      [
        [300, 115, 180, 20],
        [20, 75, 180, 20],
        [20, 10, 460, 24],
        [300, 75, 180, 20],
        [20, 115, 180, 20],
      ],
      // Mixed lines and table on right side
      [
        [320, 100, 200, 80],
        [20, 110, 200, 20],
        [320, 50, 200, 22],
        [20, 50, 200, 20],
        [20, 150, 200, 20],
      ],
    ];

    for (const boxes of cases) {
      const fromReadingOrder = readingOrder(boxes);
      const fromOrderRegions = orderRegions(boxes.map((box) => ({ box }))).map((r) => r.box);
      expect(fromReadingOrder).toEqual(fromOrderRegions);
    }
  });
});
