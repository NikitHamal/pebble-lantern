import { describe, expect, it } from "vitest";
import { buildMarkdown, parseDocument } from "../docParsers";
import { detectTables, toMarkdownTable } from "../table";
import type { LineResult, TableResult } from "../ocrClient";

describe("table Markdown rendering and output surfacing", () => {
  it("formats 2D grids into valid GFM tables and escapes pipes/newlines", () => {
    const md = toMarkdownTable([
      ["विवरण", "पारिश्रमिक आय रु.", "दाखिला आयकर रु."],
      ["आ.व. २०८०/८१", "८,५०,०००.००", "२५,५००.००"],
      ["Note | A\nLine 2", "0.00", "0.00"],
    ]);

    expect(md).toBe(
      [
        "| विवरण | पारिश्रमिक आय रु. | दाखिला आयकर रु. |",
        "| --- | --- | --- |",
        "| आ.व. २०८०/८१ | ८,५०,०००.०० | २५,५००.०० |",
        "| Note \\| A Line 2 | 0.00 | 0.00 |",
      ].join("\n")
    );
  });

  it("includes detected tables and review annotations in buildMarkdown", () => {
    const lines: LineResult[] = [
      { box: [20, 20, 240, 22], text: "कर चुक्ता प्रमाणपत्र", confidence: 0.96, ms: 10 },
      { box: [20, 60, 80, 20], text: "०८", confidence: 0.68, ms: 8, review: true },
    ];
    const table: TableResult = {
      box: [20, 120, 460, 90],
      rows: 2,
      cols: 2,
      grid: [
        ["पारिश्रमिक आय रु.", "दाखिला भएको आयकर रु."],
        ["६,००,०००.००", "१२,०००.००"],
      ],
      cells: [],
      markdown: toMarkdownTable([
        ["पारिश्रमिक आय रु.", "दाखिला भएको आयकर रु."],
        ["६,००,०००.००", "१२,०००.००"],
      ]),
    };

    const parsed = parseDocument(lines, "tax_clearance", [table]);
    const incomeField = parsed.fields.find((f) => f.key === "taxableIncome");
    const taxField = parsed.fields.find((f) => f.key === "taxPaid");
    expect(incomeField?.nepali).toBe("६,००,०००.००");
    expect(taxField?.nepali).toBe("१२,०००.००");

    const md = buildMarkdown("tax.pdf", 1, parsed.docType, parsed.fields, lines, [table]);
    expect(md).toContain("## Detected Tables");
    expect(md).toContain("| पारिश्रमिक आय रु. | दाखिला भएको आयकर रु. |");
    expect(md).toContain("| ६,००,०००.०० | १२,०००.०० |");
    expect(md).toContain("- ०८ _(review)_");
  });
});

describe("detectTables Uint8Array in-place behavior", () => {
  it("returns the original Uint8Array without copying on zero-table pages", () => {
    const W = 400,
      H = 200;
    const gray = new Uint8Array(W * H).fill(250);
    // Draw a single short text stroke (not a table)
    for (let x = 50; x < 120; x++) gray[60 * W + x] = 40;

    const { tables, cleanGray } = detectTables(gray, W, H);
    expect(tables).toEqual([]);
    expect(cleanGray).toBe(gray);
    expect(cleanGray[60 * W + 80]).toBe(40);
  });

  it("erases bordered table gridlines in place on Uint8Array while preserving interior ink", () => {
    const W = 400,
      H = 240;
    const gray = new Uint8Array(W * H).fill(250);
    const rowYs = [40, 100, 160];
    const colXs = [40, 180, 340];

    // Draw 2x2 bordered table (3 horizontal lines, 3 vertical lines)
    for (const ry of rowYs) {
      for (let x = colXs[0]; x <= colXs[2]; x++) gray[ry * W + x] = 30;
    }
    for (const cx of colXs) {
      for (let y = rowYs[0]; y <= rowYs[2]; y++) gray[y * W + cx] = 30;
    }
    // Draw text ink inside cell (0, 0)
    for (let y = 65; y < 78; y++) {
      for (let x = 70; x < 140; x++) gray[y * W + x] = 40;
    }

    const { tables, cleanGray } = detectTables(gray, W, H);
    expect(tables).toHaveLength(1);
    expect(tables[0].rows).toBe(2);
    expect(tables[0].cols).toBe(2);
    // In-place mutation: no second full-page buffer allocated
    expect(cleanGray).toBe(gray);
    // Gridline pixel erased to paper (250)
    expect(cleanGray[rowYs[1] * W + 110]).toBe(250);
    expect(cleanGray[70 * W + colXs[1]]).toBe(250);
    // Interior cell text ink preserved and detected as a cropBox
    expect(cleanGray[70 * W + 100]).toBe(40);
    const cell00 = tables[0].cells.find((c) => c.row === 0 && c.col === 0);
    expect(cell00?.cropBoxes.length).toBeGreaterThanOrEqual(1);
  });
});
