import { describe, expect, it } from "vitest";
import type { ExtractedField } from "../../src/lib/docParsers";
import { buildExportJson, buildExportPayload, buildMarkdown } from "../../src/lib/export";
import type { LineResult, TableResult } from "../../src/lib/ocrClient";
import { boxInsideTables, toMarkdownTable, type DetectedTable } from "../../src/lib/table";

describe("toMarkdownTable", () => {
  it("returns empty string for an empty grid", () => {
    expect(toMarkdownTable([])).toBe("");
  });

  it("formats a header-only single-row grid", () => {
    expect(toMarkdownTable([["Col A", "Col B"]])).toBe(
      ["| Col A | Col B |", "| --- | --- |"].join("\n")
    );
  });

  it("escapes pipe characters and collapses newlines in cells", () => {
    const md = toMarkdownTable([
      ["Header | 1", "Header 2"],
      ["Cell A | B\nLine 2", "  Trimmed  "],
    ]);
    expect(md).toBe(
      [
        "| Header \\| 1 | Header 2 |",
        "| --- | --- |",
        "| Cell A \\| B Line 2 | Trimmed |",
      ].join("\n")
    );
  });

  it("pads ragged rows to the maximum column count", () => {
    const md = toMarkdownTable([
      ["A", "B"],
      ["1", "2", "3"],
      ["only-one"],
    ]);
    expect(md).toBe(
      [
        "| A | B |  |",
        "| --- | --- | --- |",
        "| 1 | 2 | 3 |",
        "| only-one |  |  |",
      ].join("\n")
    );
  });
});

describe("boxInsideTables", () => {
  const makeTable = (box: [number, number, number, number]): DetectedTable => ({
    box,
    rows: 2,
    cols: 2,
    rowYs: [box[1], box[1] + box[3] / 2, box[1] + box[3]],
    colXs: [box[0], box[0] + box[2] / 2, box[0] + box[2]],
    cells: [],
  });

  it("detects boxes whose center falls inside a table or within the 4px margin", () => {
    const tables = [makeTable([100, 200, 300, 150])];
    // Center at (150, 250) -> strictly inside
    expect(boxInsideTables([120, 240, 60, 20], tables)).toBe(true);
    // Center at (96, 200) -> exactly on the -4px left boundary
    expect(boxInsideTables([86, 190, 20, 20], tables)).toBe(true);
    // Center at (404, 354) -> exactly on the +4px bottom-right boundary
    expect(boxInsideTables([394, 344, 20, 20], tables)).toBe(true);
  });

  it("returns false for boxes outside all tables or when no tables exist", () => {
    const tables = [makeTable([100, 200, 300, 150])];
    // Center at (95, 250) -> 5px left of table
    expect(boxInsideTables([85, 240, 20, 20], tables)).toBe(false);
    // Center at (250, 50) -> above table
    expect(boxInsideTables([200, 40, 100, 20], tables)).toBe(false);
    expect(boxInsideTables([120, 240, 60, 20], [])).toBe(false);
  });

  it("matches against any table in a multi-table list", () => {
    const tables = [makeTable([10, 10, 80, 40]), makeTable([200, 300, 150, 100])];
    expect(boxInsideTables([220, 320, 40, 20], tables)).toBe(true);
  });
});

describe("buildMarkdown", () => {
  const sampleFields: ExtractedField[] = [
    {
      key: "fullName",
      label: "Full Name",
      labelNe: "नाम थर",
      nepali: "आभास बस्नेत",
      english: "Abhas Basnet",
      group: "identity",
    },
    {
      key: "spouseName",
      label: "Spouse's Name",
      labelNe: "पति / पत्नीको नाम",
      nepali: "",
      english: "",
      group: "family",
    },
  ];

  const sampleLines: LineResult[] = [
    { box: [10, 10, 200, 20], text: "नाम थर: आभास बस्नेत", confidence: 0.96, ms: 9 },
    { box: [10, 40, 60, 20], text: "०८", confidence: 0.71, ms: 6, review: true },
  ];

  it("renders title, filled fields, detected tables (with grid fallback), and raw lines", () => {
    const tableWithMarkdown: TableResult = {
      box: [10, 100, 300, 60],
      rows: 2,
      cols: 2,
      grid: [
        ["Item", "Amount"],
        ["Tax", "100"],
      ],
      cells: [],
      markdown: "| Item | Amount |\n| --- | --- |\n| Tax | 100 |",
    };
    const tableFromGridOnly: TableResult = {
      box: [10, 180, 300, 60],
      rows: 2,
      cols: 2,
      grid: [
        ["A | B", "C"],
        ["1", "2"],
      ],
      cells: [],
      markdown: "",
    };

    const md = buildMarkdown("doc.pdf", 2, "citizenship", sampleFields, sampleLines, [
      tableWithMarkdown,
      tableFromGridOnly,
    ]);

    expect(md).toContain("# Citizenship Certificate — doc.pdf (Page 2)");
    expect(md).toContain("| Full Name | आभास बस्नेत | Abhas Basnet |");
    expect(md).not.toContain("Spouse's Name");
    expect(md).toContain("## Detected Tables");
    expect(md).toContain("| Item | Amount |");
    expect(md).toContain("| A \\| B | C |");
    expect(md).toContain("- नाम थर: आभास बस्नेत");
    expect(md).toContain("- ०८ _(review)_");
  });

  it("renders placeholders when fields and lines are empty and omits empty tables section", () => {
    const md = buildMarkdown("empty.png", 1, "lalpurja", [], [], []);
    expect(md).toContain("# Land Ownership (Lalpurja) — empty.png (Page 1)");
    expect(md).toContain("| — | — | — |");
    expect(md).not.toContain("## Detected Tables");
    expect(md).toContain("_No text detected._");
  });
});

describe("buildExportPayload and buildExportJson", () => {
  it("serializes fields, detected tables, and rounded line metadata into valid JSON", () => {
    const fields: ExtractedField[] = [
      {
        key: "panNo",
        label: "PAN Number",
        labelNe: "स्थायी लेखा नं.",
        nepali: "६०९८२१४५३",
        english: "609821453",
        group: "financial",
      },
    ];
    const tables: TableResult[] = [
      {
        box: [20, 120, 400, 90],
        rows: 2,
        cols: 2,
        grid: [
          ["Income", "Tax"],
          ["600000", "12000"],
        ],
        cells: [
          { row: 0, col: 0, rowSpan: 1, colSpan: 1, box: [20, 120, 200, 45], text: "Income" },
        ],
        markdown: "| Income | Tax |\n| --- | --- |\n| 600000 | 12000 |",
      },
    ];
    const lines: LineResult[] = [
      { box: [20, 20, 200, 22], text: "कर चुक्ता प्रमाणपत्र", confidence: 0.98765, ms: 12 },
      { box: [20, 50, 80, 20], text: "०८", confidence: 0.65432, ms: 8, review: true },
    ];

    const input = {
      file: "tax.pdf",
      page: 1,
      pageCount: 3,
      documentType: "tax_clearance" as const,
      fields,
      tables,
      lines,
    };

    const payload = buildExportPayload(input);
    const parsedJson = JSON.parse(buildExportJson(input));

    expect(parsedJson).toEqual(payload);
    expect(parsedJson.file).toBe("tax.pdf");
    expect(parsedJson.page).toBe(1);
    expect(parsedJson.pageCount).toBe(3);
    expect(parsedJson.documentType).toBe("tax_clearance");
    expect(parsedJson.fields).toEqual({
      panNo: { nepali: "६०९८२१४५३", english: "609821453" },
    });
    expect(parsedJson.tables).toHaveLength(1);
    expect(parsedJson.tables[0]).toEqual({
      box: [20, 120, 400, 90],
      rows: 2,
      cols: 2,
      grid: [
        ["Income", "Tax"],
        ["600000", "12000"],
      ],
      cells: [{ row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "Income" }],
      markdown: "| Income | Tax |\n| --- | --- |\n| 600000 | 12000 |",
    });
    expect(parsedJson.lines).toEqual([
      { text: "कर चुक्ता प्रमाणपत्र", confidence: 0.988, box: [20, 20, 200, 22], isTableCell: false },
      { text: "०८", confidence: 0.654, box: [20, 50, 80, 20], isTableCell: false, review: true },
    ]);
    expect("review" in parsedJson.lines[0]).toBe(false);
  });

  it("supports null file and empty collections", () => {
    const parsedJson = JSON.parse(
      buildExportJson({
        file: null,
        page: 1,
        pageCount: 1,
        documentType: "citizenship",
        fields: [],
        tables: [],
        lines: [],
      })
    );

    expect(parsedJson).toEqual({
      file: null,
      page: 1,
      pageCount: 1,
      documentType: "citizenship",
      fields: {},
      tables: [],
      lines: [],
    });
  });
});
