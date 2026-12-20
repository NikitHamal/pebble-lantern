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
});
