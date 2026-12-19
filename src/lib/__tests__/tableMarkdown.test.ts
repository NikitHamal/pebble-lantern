import { describe, expect, it } from "vitest";
import { buildMarkdown, parseDocument } from "../docParsers";
import { toMarkdownTable } from "../table";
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
