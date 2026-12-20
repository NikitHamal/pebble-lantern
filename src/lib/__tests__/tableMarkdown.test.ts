import { describe, expect, it } from "vitest";
import { buildJsonExport, buildMarkdown, parseDocument, type ExtractedField } from "../docParsers";
import { detectTables, escapeMarkdownCell, toMarkdownTable } from "../table";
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

  it("handles merged/empty cells and skips empty tables cleanly in toMarkdownTable", () => {
    expect(toMarkdownTable([])).toBe("");
    expect(toMarkdownTable([[]])).toBe("");
    expect(toMarkdownTable([["", "  "], ["\n", ""]])).toBe("");

    const ragged = toMarkdownTable([
      ["Header | 1", "Header 2", "Header 3"],
      ["Spanning\r\nCell"],
    ]);
    expect(ragged).toBe(
      [
        "| Header \\| 1 | Header 2 | Header 3 |",
        "| --- | --- | --- |",
        "| Spanning Cell |  |  |",
      ].join("\n")
    );
  });

  it("escapes pipes and collapses newlines in escapeMarkdownCell", () => {
    expect(escapeMarkdownCell("  A | B\r\nC\n\nD  ")).toBe("A \\| B C D");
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

  it("reads structured table cells first for lalpurja, tax_receipt, and tax_clearance and falls back to flat lines", () => {
    // 1. Lalpurja table-first extraction
    const lalpurjaLines: LineResult[] = [
      { box: [20, 20, 320, 24], text: "जग्गाधनी दर्ता प्रमाण पुर्जा", confidence: 0.95, ms: 10 },
      { box: [20, 50, 260, 22], text: "जग्गाधनीको नाम थर: प्रिया श्रेष्ठ", confidence: 0.94, ms: 9 },
      { box: [20, 80, 180, 22], text: "जिल्ला: ललितपुर", confidence: 0.96, ms: 8 },
    ];
    const lalpurjaTable: TableResult = {
      box: [20, 120, 460, 100],
      rows: 2,
      cols: 5,
      grid: [
        ["नक्सा सिट नं.", "कित्ता नं.", "क्षेत्रफल", "किसिम", "वडा नं."],
        ["१०२-११८५-१४", "४८२", "०-४-२-०", "अब्बल", "०३"],
      ],
      cells: [],
      markdown: "",
    };
    const parsedLalpurja = parseDocument(lalpurjaLines, "lalpurja", [lalpurjaTable]);
    expect(parsedLalpurja.fields.find((f) => f.key === "sheetNo")?.english).toBe("102-1185-14");
    expect(parsedLalpurja.fields.find((f) => f.key === "kittaNo")?.english).toBe("482");
    expect(parsedLalpurja.fields.find((f) => f.key === "area")?.nepali).toBe("०-४-२-०");
    expect(parsedLalpurja.fields.find((f) => f.key === "landType")?.english).toContain("Abal");
    expect(parsedLalpurja.fields.find((f) => f.key === "wardNo")?.english).toBe("03");
    // Flat-line fallback still populates owner & district not in table
    expect(parsedLalpurja.fields.find((f) => f.key === "district")?.english).toBe("Lalitpur");

    // 2. Tax Receipt table-first extraction (header row + summary total row)
    const receiptLines: LineResult[] = [
      { box: [20, 20, 280, 24], text: "सम्पत्ति तथा भूमिकर रसिद", confidence: 0.95, ms: 10 },
      { box: [20, 50, 220, 22], text: "रसिद नं.: ०८१-०९४२१", confidence: 0.95, ms: 8 },
    ];
    const receiptTable: TableResult = {
      box: [20, 100, 460, 120],
      rows: 3,
      cols: 3,
      grid: [
        ["कित्ता नं.", "आर्थिक वर्ष", "कर रकम रु."],
        ["११२४", "२०८१/०८२", "४,८५०"],
        ["जम्मा", "", "४,८५०"],
      ],
      cells: [],
      markdown: "",
    };
    const parsedReceipt = parseDocument(receiptLines, "tax_receipt", [receiptTable]);
    expect(parsedReceipt.fields.find((f) => f.key === "kittaNo")?.english).toBe("1124");
    expect(parsedReceipt.fields.find((f) => f.key === "fiscalYear")?.english).toBe("2081/082");
    expect(parsedReceipt.fields.find((f) => f.key === "totalPaid")?.english).toBe("NPR 4,850");
    expect(parsedReceipt.fields.find((f) => f.key === "receiptNo")?.english).toBe("081-09421");

    // 3. Tax Clearance prefers structured table over noisy flat lines
    const clearanceLines: LineResult[] = [
      { box: [20, 20, 240, 24], text: "कर चुक्ता प्रमाणपत्र", confidence: 0.96, ms: 10 },
      { box: [20, 100, 200, 22], text: "पारिश्रमिक आय रु.", confidence: 0.9, ms: 8 },
      { box: [20, 130, 120, 20], text: "100.00", confidence: 0.85, ms: 8 },
      { box: [180, 130, 120, 20], text: "10.00", confidence: 0.85, ms: 8 },
    ];
    const clearanceTable: TableResult = {
      box: [20, 95, 460, 90],
      rows: 2,
      cols: 3,
      grid: [
        ["आर्थिक वर्ष", "पारिश्रमिक आय रु.", "दाखिला भएको आयकर रु."],
        ["२०८०/८१", "८,५०,०००.००", "२५,५००.००"],
      ],
      cells: [],
      markdown: "",
    };
    const parsedClearance = parseDocument(clearanceLines, "tax_clearance", [clearanceTable]);
    expect(parsedClearance.fields.find((f) => f.key === "fiscalYear")?.english).toBe("2080/81");
    expect(parsedClearance.fields.find((f) => f.key === "taxableIncome")?.nepali).toBe("८,५०,०००.००");
    expect(parsedClearance.fields.find((f) => f.key === "taxPaid")?.nepali).toBe("२५,५००.००");
  });

  it("escapes pipes and newlines in field cells and filters table cell lines from Raw OCR Lines", () => {
    const fields: ExtractedField[] = [
      {
        key: "applicantName",
        label: "Name | Alias",
        labelNe: "नाम",
        nepali: "राम | बहादुर\nथापा",
        english: "Ram | Bahadur\r\nThapa",
        group: "identity",
      },
    ];
    const lines: LineResult[] = [
      { box: [10, 10, 200, 20], text: "Header line", confidence: 0.95, ms: 5, isTableCell: false },
      { box: [10, 100, 100, 20], text: "Cell value 1", confidence: 0.91, ms: 5, isTableCell: true },
      { box: [120, 100, 100, 20], text: "Cell value 2", confidence: 0.92, ms: 5, isTableCell: true },
    ];
    const table: TableResult = {
      box: [10, 90, 220, 50],
      rows: 2,
      cols: 2,
      grid: [
        ["Col A", "Col B"],
        ["Cell value 1", "Cell value 2"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "Col A" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "Col B" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "Cell value 1" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "Cell value 2" },
      ],
      markdown: "",
    };

    const md = buildMarkdown("receipt.png", 1, "tax_receipt", fields, lines, [table]);
    expect(md).toContain("| Name \\| Alias | राम \\| बहादुर थापा | Ram \\| Bahadur Thapa |");
    expect(md).toContain("## Detected Tables");
    expect(md).toContain("| Col A | Col B |");
    expect(md).toContain("| Cell value 1 | Cell value 2 |");

    const rawSection = md.split("## Raw OCR Lines")[1] ?? "";
    expect(rawSection).toContain("- Header line");
    expect(rawSection).not.toContain("- Cell value 1");
    expect(rawSection).not.toContain("- Cell value 2");
  });

  it("omits Detected Tables when zero or only empty tables exist", () => {
    const lines: LineResult[] = [{ box: [0, 0, 100, 20], text: "Plain line", confidence: 0.9, ms: 5 }];
    const emptyTable: TableResult = {
      box: [0, 40, 100, 40],
      rows: 1,
      cols: 2,
      grid: [["", "  "]],
      cells: [],
      markdown: "",
    };

    const mdNone = buildMarkdown("doc.png", 1, "citizenship", [], lines, []);
    expect(mdNone).not.toContain("## Detected Tables");

    const mdEmpty = buildMarkdown("doc.png", 1, "citizenship", [], lines, [emptyTable]);
    expect(mdEmpty).not.toContain("## Detected Tables");
  });

  it("exports tables with span metadata and isTableCell on lines in buildJsonExport", () => {
    const fields: ExtractedField[] = [
      { key: "panNo", label: "PAN", labelNe: "प्यान", nepali: "६०९८२१४५३", english: "609821453", group: "financial" },
    ];
    const lines: LineResult[] = [
      { box: [10, 10, 120, 20], text: "Top line", confidence: 0.9512, ms: 6 },
      { box: [10, 80, 90, 20], text: "Merged cell", confidence: 0.8123, ms: 6, isTableCell: true, review: true },
    ];
    const table: TableResult = {
      box: [10, 70, 300, 80],
      rows: 2,
      cols: 2,
      grid: [
        ["Merged cell", ""],
        ["Row 2 A", "Row 2 B"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 2, text: "Merged cell" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "Row 2 A" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "Row 2 B" },
      ],
      markdown: toMarkdownTable([
        ["Merged cell", ""],
        ["Row 2 A", "Row 2 B"],
      ]),
    };

    const parsed = JSON.parse(
      buildJsonExport({
        file: "tax.pdf",
        page: 2,
        pageCount: 3,
        documentType: "tax_clearance",
        fields,
        tables: [table],
        lines,
      })
    );

    expect(parsed.file).toBe("tax.pdf");
    expect(parsed.page).toBe(2);
    expect(parsed.pageCount).toBe(3);
    expect(parsed.documentType).toBe("tax_clearance");
    expect(parsed.fields).toEqual({ panNo: { nepali: "६०९८२१४५३", english: "609821453" } });
    expect(parsed.tables).toHaveLength(1);
    expect(parsed.tables[0]).toMatchObject({
      box: [10, 70, 300, 80],
      rows: 2,
      cols: 2,
      grid: [
        ["Merged cell", ""],
        ["Row 2 A", "Row 2 B"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 2, text: "Merged cell" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "Row 2 A" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "Row 2 B" },
      ],
    });
    expect(parsed.lines).toEqual([
      { text: "Top line", confidence: 0.951, box: [10, 10, 120, 20], isTableCell: false },
      { text: "Merged cell", confidence: 0.812, box: [10, 80, 90, 20], isTableCell: true, review: true },
    ]);

    const emptyParsed = JSON.parse(
      buildJsonExport({
        file: null,
        page: 1,
        pageCount: 1,
        documentType: "citizenship",
        fields: [],
        tables: [],
        lines: [],
      })
    );
    expect(emptyParsed.tables).toEqual([]);
    expect(emptyParsed.lines).toEqual([]);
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

describe("spanned table cell lookups in parseDocument", () => {
  it("finds values beneath colSpan and rowSpan headers and skips repeated header text", () => {
    const lines: LineResult[] = [
      { box: [20, 10, 260, 24], text: "कर चुक्ता प्रमाणपत्र", confidence: 0.96, ms: 8 },
    ];
    // Header at (0,0) spans 2 columns with value under col 1; header at (0,2) spans 2 rows with value at row 2.
    // Grid only has top-left slots filled (simulating unexpanded grid) while cells carry span metadata.
    const spannedTable: TableResult = {
      box: [20, 60, 480, 120],
      rows: 3,
      cols: 3,
      grid: [
        ["पारिश्रमिक आय रु.", "", "दाखिला आयकर रु."],
        ["", "८,५०,०००.००", ""],
        ["", "", "२५,५००.००"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 2, text: "पारिश्रमिक आय रु." },
        { row: 0, col: 2, rowSpan: 2, colSpan: 1, text: "दाखिला आयकर रु." },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "८,५०,०००.००" },
        { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "२५,५००.००" },
      ],
      markdown: toMarkdownTable([
        ["पारिश्रमिक आय रु.", "", "दाखिला आयकर रु."],
        ["", "८,५०,०००.००", ""],
        ["", "", "२५,५००.००"],
      ]),
    };

    const parsed = parseDocument(lines, "tax_clearance", [spannedTable]);
    expect(parsed.fields.find((f) => f.key === "taxableIncome")?.nepali).toBe("८,५०,०००.००");
    expect(parsed.fields.find((f) => f.key === "taxPaid")?.nepali).toBe("२५,५००.००");
  });

  it("skips repeated label text on colSpan key-value cells and guards out-of-bounds spans", () => {
    const lines: LineResult[] = [
      { box: [20, 10, 280, 24], text: "जग्गाधनी दर्ता प्रमाण पुर्जा", confidence: 0.95, ms: 8 },
    ];
    const kvRowTable: TableResult = {
      box: [20, 60, 460, 45],
      rows: 1,
      cols: 3,
      grid: [["कित्ता नं.", "कित्ता नं.", "४८२"]],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 2, text: "कित्ता नं." },
        { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: "४८२" },
      ],
      markdown: "",
    };
    const malformedSpanTable: TableResult = {
      box: [20, 120, 460, 90],
      rows: 2,
      cols: 3,
      grid: [
        ["विवरण", "", "मान"],
        ["क्षेत्रफल", "", "०-४-२-०"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 2, text: "विवरण" },
        { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: "मान" },
        // Intentionally malformed out-of-bounds spans to verify bounds guard
        { row: 1, col: 0, rowSpan: 5, colSpan: 2, text: "क्षेत्रफल" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 4, text: "०-४-२-०" },
      ],
      markdown: "",
    };

    const parsed = parseDocument(lines, "lalpurja", [kvRowTable, malformedSpanTable]);
    expect(parsed.fields.find((f) => f.key === "kittaNo")?.english).toBe("482");
    expect(parsed.fields.find((f) => f.key === "area")?.nepali).toBe("०-४-२-०");
  });
});
