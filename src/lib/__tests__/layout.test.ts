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

  it("keeps 5-row key-value forms in row-by-row order when a value splits into multiple boxes", () => {
    // Multi-word handwritten value on row 2 splits into V2a and V2b (gap = 24 < gutter = 100)
    // Also uses a wide gutter (100 >= 4.5 * 20) and symmetric widths to ensure sub-bands don't scramble.
    const items: Block[] = [
      mk("V4", 300, 180, 180, 20),
      mk("L2", 20, 100, 180, 20),
      mk("V2b", 394, 96, 86, 26),
      mk("L5", 20, 220, 180, 20),
      mk("V1", 300, 60, 180, 20),
      mk("L1", 20, 60, 180, 20),
      mk("V2a", 300, 100, 70, 20),
      mk("L3", 20, 140, 180, 20),
      mk("V5", 300, 220, 180, 20),
      mk("L4", 20, 180, 180, 20),
      mk("V3", 300, 140, 180, 20),
    ];

    const snapshot = items.map((item) => ({ id: item.id, box: [...item.box] }));
    const ordered = orderRegions(items).map((b) => b.id);
    expect(ordered).toEqual([
      "L1",
      "V1",
      "L2",
      "V2a",
      "V2b",
      "L3",
      "V3",
      "L4",
      "V4",
      "L5",
      "V5",
    ]);

    // Verify readingOrder matches and inputs were not mutated
    expect(readingOrder(items.map((item) => item.box))).toEqual(
      orderRegions(items).map((item) => item.box)
    );
    expect(items).toEqual(snapshot);
  });

  it("keeps 6-row key-value forms in row-by-row order when two or three optional values are blank", () => {
    // 6-row form with 2 blank right-hand fields (rows 3 and 5)
    const twoBlank: Block[] = [
      mk("L6", 20, 260, 140, 20),
      mk("V2", 240, 100, 180, 20),
      mk("L1", 20, 60, 140, 20),
      mk("V4", 240, 180, 180, 20),
      mk("L3", 20, 140, 140, 20),
      mk("V1", 240, 60, 180, 20),
      mk("L5", 20, 220, 140, 20),
      mk("L2", 20, 100, 140, 20),
      mk("V6", 240, 260, 180, 20),
      mk("L4", 20, 180, 140, 20),
    ];

    expect(orderRegions(twoBlank).map((b) => b.id)).toEqual([
      "L1",
      "V1",
      "L2",
      "V2",
      "L3",
      "L4",
      "V4",
      "L5",
      "L6",
      "V6",
    ]);

    // 6-row form with 3 blank right-hand fields (rows 2, 4, and 5) and taller handwritten values
    const threeBlank: Block[] = [
      mk("V6", 240, 252, 190, 34),
      mk("L3", 20, 140, 130, 20),
      mk("L1", 20, 60, 130, 20),
      mk("V1", 240, 52, 180, 34),
      mk("L5", 20, 220, 130, 20),
      mk("L2", 20, 100, 130, 20),
      mk("V3", 240, 132, 200, 34),
      mk("L6", 20, 260, 130, 20),
      mk("L4", 20, 180, 130, 20),
    ];

    const orderedThreeBlank = orderRegions(threeBlank);
    expect(orderedThreeBlank.map((b) => b.id)).toEqual([
      "L1",
      "V1",
      "L2",
      "L3",
      "V3",
      "L4",
      "L5",
      "L6",
      "V6",
    ]);
    expect(readingOrder(threeBlank.map((item) => item.box))).toEqual(
      orderedThreeBlank.map((item) => item.box)
    );
  });

  it("separates full-width header and sparse form band horizontally before splitting an independent two-column block vertically", () => {
    // Header-to-form gap (50px) > form-to-columns gap (40px), so after cutting HEADER,
    // [form band + two-column block] share a vertical X-gutter and require Y-first form-band separation.
    const items: Block[] = [
      mk("HEADER", 20, 10, 480, 24),
      // Sparse 5-row form band (2 blank optional values: F2 and F4)
      mk("F1L", 20, 84, 150, 20),
      mk("F1V", 260, 84, 180, 20),
      mk("F2L", 20, 120, 150, 20),
      mk("F3L", 20, 156, 150, 20),
      mk("F3Va", 260, 156, 80, 20),
      mk("F3Vb", 360, 156, 80, 20),
      mk("F4L", 20, 192, 150, 20),
      mk("F5L", 20, 228, 150, 20),
      mk("F5V", 260, 228, 180, 20),
      // Independent two-column block below (gap = 288 - 248 = 40px)
      mk("CL1", 20, 288, 180, 20),
      mk("CL2", 20, 323, 180, 20),
      mk("CL3", 20, 358, 180, 20),
      mk("CR1", 260, 300, 180, 20),
      mk("CR2", 260, 346, 180, 20),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual([
      "HEADER",
      "F1L",
      "F1V",
      "F2L",
      "F3L",
      "F3Va",
      "F3Vb",
      "F4L",
      "F5L",
      "F5V",
      "CL1",
      "CL2",
      "CL3",
      "CR1",
      "CR2",
    ]);
  });

  it("separates a dense 6-row aligned form above a staggered two-column footer without interleaving footer columns", () => {
    // Full-region alignment: 6 matched rows out of min(8, 9) = 8 rows -> 0.75 >= 0.75 (x.formAligned = true).
    const items: Block[] = [
      // Dense 6-row key-value form (internal row gap = 20px)
      mk("F1L", 20, 60, 150, 20),
      mk("F1V", 260, 60, 180, 20),
      mk("F2L", 20, 100, 150, 20),
      mk("F2V", 260, 100, 180, 20),
      mk("F3L", 20, 140, 150, 20),
      mk("F3V", 260, 140, 180, 20),
      mk("F4L", 20, 180, 150, 20),
      mk("F4V", 260, 180, 180, 20),
      mk("F5L", 20, 220, 150, 20),
      mk("F5V", 260, 220, 180, 20),
      mk("F6L", 20, 260, 150, 20),
      mk("F6V", 260, 260, 180, 20),
      // Staggered two-column footer below (section gap = 315 - 280 = 35px)
      mk("BL1", 20, 325, 170, 20),
      mk("BL2", 20, 365, 170, 20),
      mk("BR1", 260, 315, 180, 20),
      mk("BR2", 260, 355, 180, 20),
      mk("BR3", 260, 395, 180, 20),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual([
      "F1L",
      "F1V",
      "F2L",
      "F2V",
      "F3L",
      "F3V",
      "F4L",
      "F4V",
      "F5L",
      "F5V",
      "F6L",
      "F6V",
      "BL1",
      "BL2",
      "BR1",
      "BR2",
      "BR3",
    ]);
  });

  it("orders a full-width header, dense 6-row form, and staggered two-column footer in band order", () => {
    const items: Block[] = [
      mk("HEADER", 20, 10, 460, 24),
      // Dense 6-row key-value form (header gap = 50px, internal row gap = 20px)
      mk("F1L", 20, 84, 150, 20),
      mk("F1V", 260, 84, 180, 20),
      mk("F2L", 20, 124, 150, 20),
      mk("F2V", 260, 124, 180, 20),
      mk("F3L", 20, 164, 150, 20),
      mk("F3V", 260, 164, 180, 20),
      mk("F4L", 20, 204, 150, 20),
      mk("F4V", 260, 204, 180, 20),
      mk("F5L", 20, 244, 150, 20),
      mk("F5V", 260, 244, 180, 20),
      mk("F6L", 20, 284, 150, 20),
      mk("F6V", 260, 284, 180, 20),
      // Staggered two-column footer below (section gap = 340 - 304 = 36px)
      mk("BL1", 20, 350, 170, 20),
      mk("BL2", 20, 390, 170, 20),
      mk("BR1", 260, 340, 180, 20),
      mk("BR2", 260, 380, 180, 20),
      mk("BR3", 260, 420, 180, 20),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual([
      "HEADER",
      "F1L",
      "F1V",
      "F2L",
      "F2V",
      "F3L",
      "F3V",
      "F4L",
      "F4V",
      "F5L",
      "F5V",
      "F6L",
      "F6V",
      "BL1",
      "BL2",
      "BR1",
      "BR2",
      "BR3",
    ]);
  });

  it("separates an independent two-column block above a dense 6-row aligned form", () => {
    // Symmetric case: staggered 2-column block above a dense 6-row form (matched / minRows = 6/8 = 0.75).
    const items: Block[] = [
      // Independent two-column block above
      mk("TL1", 20, 50, 170, 20),
      mk("TL2", 20, 90, 170, 20),
      mk("TR1", 260, 40, 180, 20),
      mk("TR2", 260, 80, 180, 20),
      mk("TR3", 260, 120, 180, 20),
      // Dense 6-row key-value form below (section gap = 180 - 140 = 40px)
      mk("F1L", 20, 180, 150, 20),
      mk("F1V", 260, 180, 180, 20),
      mk("F2L", 20, 220, 150, 20),
      mk("F2V", 260, 220, 180, 20),
      mk("F3L", 20, 260, 150, 20),
      mk("F3V", 260, 260, 180, 20),
      mk("F4L", 20, 300, 150, 20),
      mk("F4V", 260, 300, 180, 20),
      mk("F5L", 20, 340, 150, 20),
      mk("F5V", 260, 340, 180, 20),
      mk("F6L", 20, 380, 150, 20),
      mk("F6V", 260, 380, 180, 20),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual([
      "TL1",
      "TL2",
      "TR1",
      "TR2",
      "TR3",
      "F1L",
      "F1V",
      "F2L",
      "F2V",
      "F3L",
      "F3V",
      "F4L",
      "F4V",
      "F5L",
      "F5V",
      "F6L",
      "F6V",
    ]);
  });

  it("splits a dense form from a two-row wide-gutter dual-sided footer across a wide section break", () => {
    // Wide gutter = 100px (>= 4.5 * 20), symmetric widths (180px vs 180px).
    // Form internal row gap = 20px; section break = 40px (> 1.5 * 20 = 30px).
    const items: Block[] = [
      mk("F1L", 20, 60, 180, 20),
      mk("F1V", 300, 60, 180, 20),
      mk("F2L", 20, 100, 180, 20),
      mk("F2V", 300, 100, 180, 20),
      mk("F3L", 20, 140, 180, 20),
      mk("F3V", 300, 140, 180, 20),
      mk("F4L", 20, 180, 180, 20),
      mk("F4V", 300, 180, 180, 20),
      // Two-row dual-sided footer below wide section break (240 - 200 = 40px)
      mk("DL1", 20, 240, 180, 20),
      mk("DL2", 20, 280, 180, 20),
      mk("DR1", 300, 240, 180, 20),
      mk("DR2", 300, 280, 180, 20),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual([
      "F1L",
      "F1V",
      "F2L",
      "F2V",
      "F3L",
      "F3V",
      "F4L",
      "F4V",
      "DL1",
      "DL2",
      "DR1",
      "DR2",
    ]);
  });

  it("keeps dual-sided scans with wide gutters and distant margin stamps in column-by-column order", () => {
    // Wide gutter = 180px (9 * lineHeight). Distant margin stamp is 110px to the right of R1:
    // even though 110 < 180, it exceeds the local word-spacing bound (2.5 * 20 = 50px).
    const items: Block[] = [
      mk("R2", 360, 100, 160, 20),
      mk("L3", 20, 140, 160, 20),
      mk("STAMP", 630, 60, 45, 20),
      mk("R3", 360, 140, 160, 20),
      mk("L1", 20, 60, 160, 20),
      mk("R1", 360, 60, 160, 20),
      mk("L2", 20, 100, 160, 20),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual([
      "L1",
      "L2",
      "L3",
      "R1",
      "STAMP",
      "R2",
      "R3",
    ]);
  });

  it("splits columns vertically when the sparser column extends outside the denser column vertical span", () => {
    // Left has 4 rows spanning y=60..195; right has 2 rows where R1 aligns with L4 (y=175)
    // and R2 sits far below at y=240 (outside left's vertical span).
    const items: Block[] = [
      mk("L1", 20, 60, 150, 20),
      mk("L2", 20, 100, 150, 20),
      mk("L3", 20, 140, 150, 20),
      mk("L4", 20, 180, 150, 20),
      mk("R1", 250, 180, 150, 20),
      mk("R2", 250, 240, 150, 20),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual(["L1", "L2", "L3", "L4", "R1", "R2"]);
  });

  it("produces row-paired orderedLines, plainText, and proseText in finalizeDocumentOrder on split and sparse forms", async () => {
    const { finalizeDocumentOrder } = await import("../ocr.worker");
    const mkLine = (text: string, box: Box) => ({
      box,
      recognitionBox: box,
      text,
      confidence: 0.95,
      ms: 4,
      isTableCell: false,
    });

    // 6-row Nepali form with 2 blank optional fields (rows 3 & 5) and a split multi-word value on row 2
    const rawLines = [
      mkLine("काठमाडौँ", [280, 96, 80, 24]),
      mkLine("लिङ्ग :", [20, 180, 110, 20]),
      mkLine("महानगरपालिका", [384, 96, 110, 24]),
      mkLine("नाम :", [20, 60, 110, 20]),
      mkLine("२०५०-०५-१२", [280, 256, 130, 24]),
      mkLine("वडा नं. :", [20, 140, 110, 20]),
      mkLine("राम बहादुर", [280, 56, 140, 24]),
      mkLine("ठेगाना :", [20, 100, 110, 20]),
      mkLine("पुरुष", [280, 176, 80, 24]),
      mkLine("फोन :", [20, 220, 110, 20]),
      mkLine("जन्म मिति :", [20, 260, 110, 20]),
    ];
    const docBlocks = rawLines.map((line) => ({
      box: line.box,
      text: line.text,
      kind: "prose" as const,
    }));

    const { orderedLines, plainText, proseText } = finalizeDocumentOrder(
      rawLines,
      docBlocks,
      false,
      (line) => line
    );

    const expected = [
      "नाम :",
      "राम बहादुर",
      "ठेगाना :",
      "काठमाडौँ",
      "महानगरपालिका",
      "वडा नं. :",
      "लिङ्ग :",
      "पुरुष",
      "फोन :",
      "जन्म मिति :",
      "२०५०-०५-१२",
    ];

    expect(orderedLines.map((line) => line.text)).toEqual(expected);
    expect(plainText).toBe(expected.join("\n\n"));
    expect(proseText).toBe(expected.join("\n\n"));
  });

  it("isolates a standalone tall table on the right of stacked prose lines with X jitter", () => {
    // 5 stacked officer lines (h=20) with X jitter beside a standalone 150px thumbprint table
    const items: Block[] = [
      mk("L3", 24, 110, 180, 20),
      mk("TABLE", 280, 50, 180, 150),
      mk("L5", 16, 170, 180, 20),
      mk("L1", 20, 50, 180, 20),
      mk("L4", 26, 140, 180, 20),
      mk("L2", 30, 80, 180, 20),
    ];

    const ordered = orderRegions(items);
    expect(ordered.map((b) => b.id)).toEqual(["L1", "L2", "L3", "L4", "L5", "TABLE"]);
    expect(readingOrder(items.map((b) => b.box))).toEqual(ordered.map((b) => b.box));
  });

  it("isolates a standalone tall table on the left of stacked prose lines with X jitter", () => {
    const items: Block[] = [
      mk("L4", 292, 140, 180, 20),
      mk("L2", 296, 80, 180, 20),
      mk("TABLE", 20, 50, 180, 150),
      mk("L5", 278, 170, 180, 20),
      mk("L1", 284, 50, 180, 20),
      mk("L3", 288, 110, 180, 20),
    ];

    const ordered = orderRegions(items);
    expect(ordered.map((b) => b.id)).toEqual(["TABLE", "L1", "L2", "L3", "L4", "L5"]);
    expect(readingOrder(items.map((b) => b.box))).toEqual(ordered.map((b) => b.box));
  });

  it("keeps stacked prose lines in top-to-bottom order on narrow-gutter leaf fallback beside a tall table", () => {
    // Gutter = 230 - 210 = 20px < 2 * lineHeight (40px), so XY-cut falls through to sortLeafRegions
    const items: Block[] = [
      mk("L5", 14, 170, 180, 20),
      mk("TABLE", 230, 50, 180, 150),
      mk("L2", 30, 80, 180, 20),
      mk("L4", 26, 140, 180, 20),
      mk("L1", 20, 50, 180, 20),
      mk("L3", 22, 110, 180, 20),
    ];

    const orderedIds = orderRegions(items).map((b) => b.id);
    const proseOrder = orderedIds.filter((id) => id !== "TABLE");
    expect(proseOrder).toEqual(["L1", "L2", "L3", "L4", "L5"]);
    expect(orderedIds).toHaveLength(6);
  });

  it("keeps a single taller handwritten value paired with its printed label when it only overlaps one row", () => {
    // Handwritten value (h=36, y=51..87) is >= 2 * label height (18), but overlaps only lbl-1 (y=60..78)
    const items: Block[] = [
      mk("lbl-2", 20, 110, 90, 18),
      mk("val-1", 190, 51, 200, 36),
      mk("lbl-1", 20, 60, 80, 18),
    ];

    expect(orderRegions(items).map((b) => b.id)).toEqual(["lbl-1", "val-1", "lbl-2"]);
  });
});
