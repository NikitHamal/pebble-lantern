import { describe, expect, it, vi } from "vitest";
import {
  buildCertificateDocHtml,
  buildCertificatePlainText,
} from "../../components/CertificatePreview";
import { parseDocument } from "../docParsers";
import { buildExportPayload, buildMarkdown } from "../export";
import type { LineResult, TableResult } from "../ocrClient";
import { finalizeDocumentOrder, type DocBlock } from "../ocr.worker";
import {
  buildTableDerivedFromCells,
  getPreferredEnglishTableMarkdown,
  rebuildTableDerived,
  resolveColumnHeaderContext,
  stripMarkdownTables,
  toMarkdownTable,
  updateTableCell,
} from "../table";
import {
  collectEntitiesFromFields,
  defaultOfflineTranslator,
  normalizeTableCellOffline,
  translateTable,
  translateTables,
  translateTextWithProtection,
  type TranslationProvider,
} from "../translator";

function makeLalpurjaThreeRowScenario() {
  const lines: LineResult[] = [
    { box: [20, 10, 320, 24], text: "नेपाल सरकार · मालपोत कार्यालय", confidence: 0.96, ms: 8 },
    { box: [20, 40, 320, 24], text: "जग्गाधनी दर्ता प्रमाण पुर्जा", confidence: 0.97, ms: 8 },
    { box: [20, 70, 280, 22], text: "जग्गाधनीको नाम थर: प्रिया श्रेष्ठ", confidence: 0.95, ms: 8 },
    { box: [20, 100, 180, 22], text: "जिल्ला: ललितपुर", confidence: 0.96, ms: 8 },
    { box: [20, 130, 240, 22], text: "न.पा.: गोदावरी नगरपालिका", confidence: 0.95, ms: 8 },
  ];

  const grid = [
    ["नक्सा सिट नं.", "कित्ता नं.", "क्षेत्रफल", "किसिम", "वडा नं."],
    ["१०२-११८५-१४", "४८२", "०-४-२-०", "अब्बल", "०३"],
    ["१०२-११८५-१४", "४८३", "०-२-१-०", "अब्बल", "०३"],
    ["१०२-११८५-१४", "५०९", "०-१-३-०", "दोयम", "०३"],
  ];

  const cells = grid.flatMap((row, r) =>
    row.map((text, c) => ({
      row: r,
      col: c,
      rowSpan: 1,
      colSpan: 1,
      text,
    }))
  );

  const table: TableResult = {
    box: [20, 180, 560, 180],
    rows: 4,
    cols: 5,
    grid,
    cells,
    markdown: toMarkdownTable(grid),
  };

  return { lines, table };
}

describe("Unified editable bilingual table model", () => {
  it("extracts, translates, and exports all 3 Lalpurja plot rows (482, 483, 509) across Word .doc, plain text, Markdown, and JSON", async () => {
    const { lines, table } = makeLalpurjaThreeRowScenario();
    const parsed = parseDocument(lines, "lalpurja", [table]);

    // Multi-row summary fields preserve all 3 plots instead of truncating at row 1
    const kittaField = parsed.fields.find((f) => f.key === "kittaNo")!;
    expect(kittaField.nepali).toBe("४८२, ४८३, ५०९");
    expect(kittaField.english).toBe("482, 483, 509");

    const areaField = parsed.fields.find((f) => f.key === "area")!;
    expect(areaField.nepali).toContain("०-४-२-०");
    expect(areaField.nepali).toContain("०-२-१-०");
    expect(areaField.nepali).toContain("०-१-३-०");
    expect(areaField.english).toContain("0-4-2-0");
    expect(areaField.english).toContain("0-2-1-0");
    expect(areaField.english).toContain("0-1-3-0");

    const landTypeField = parsed.fields.find((f) => f.key === "landType")!;
    expect(landTypeField.english).toContain("Abal");
    expect(landTypeField.english).toContain("Doyam");

    // Translate table offline with domain normalizers
    const { tables: translatedTables } = await translateTables([table], defaultOfflineTranslator, {
      district: "Lalitpur",
    });
    const translated = translatedTables[0];
    expect(translated.englishGrid).toBeDefined();
    expect(translated.englishMarkdown).toBeDefined();
    expect(translated.englishGrid![0][1]).toContain("Plot (Kitta) No.");
    expect(translated.englishGrid![1][1]).toBe("482");
    expect(translated.englishGrid![2][1]).toBe("483");
    expect(translated.englishGrid![3][1]).toBe("509");
    expect(translated.englishGrid![1][2]).toContain("0-4-2-0");
    expect(translated.englishGrid![1][2]).toContain("sq. m");
    expect(translated.englishGrid![3][3]).toContain("Doyam");

    // Word .doc HTML includes all three translated plot rows
    const docHtml = buildCertificateDocHtml("lalpurja", parsed.fields, translatedTables);
    expect(docHtml).toContain("Land Ownership Schedule");
    expect(docHtml).toContain("482");
    expect(docHtml).toContain("483");
    expect(docHtml).toContain("509");
    expect(docHtml).toContain("Doyam");

    // Plain text certificate copy includes all three plot rows
    const plain = buildCertificatePlainText("lalpurja", parsed.fields, translatedTables);
    expect(plain).toContain("Land Ownership Schedule");
    expect(plain).toContain("482");
    expect(plain).toContain("483");
    expect(plain).toContain("509");

    // Markdown emits each table ONCE under ## Detected Tables with English content and no duplicate under ## Translated Text
    const proseRes = await translateTextWithProtection(
      lines.map((l) => l.text).join("\n"),
      defaultOfflineTranslator
    );
    const md = buildMarkdown(
      "lalpurja.png",
      1,
      "lalpurja",
      parsed.fields,
      lines,
      translatedTables,
      proseRes.text
    );
    const sepMatches = md.match(/^\| ---(?:\s*\|\s*---)* \|$/gm) ?? [];
    expect(sepMatches).toHaveLength(1);
    const translatedSection = md.split("## Translated Text")[1]?.split("## Detected Tables")[0] ?? "";
    expect(translatedSection).not.toContain("| --- |");
    const tablesSection = md.split("## Detected Tables")[1]?.split("## Raw OCR Lines")[0] ?? "";
    expect(tablesSection).toContain("482");
    expect(tablesSection).toContain("483");
    expect(tablesSection).toContain("509");

    // JSON payload preserves Nepali keys AND adds English grid/cells/markdown
    const payload = buildExportPayload({
      file: "lalpurja.png",
      page: 1,
      pageCount: 1,
      documentType: "lalpurja",
      fields: parsed.fields,
      tables: translatedTables,
      lines,
      translatedText: proseRes.text,
    });
    expect(payload.tables[0].grid[1][1]).toBe("४८२");
    expect(payload.tables[0].englishGrid?.[1][1]).toBe("482");
    expect(payload.tables[0].markdown).toContain("४८२");
    expect(payload.tables[0].englishMarkdown).toContain("482");
    expect(payload.tables[0].cells.find((c) => c.row === 3 && c.col === 1)).toMatchObject({
      row: 3,
      col: 1,
      rowSpan: 1,
      colSpan: 1,
      text: "५०९",
      english: "509",
    });
  });

  it("separates prose from tables in finalizeDocumentOrder and sends zero GFM pipe separators to external translators while batching table cells in one request", async () => {
    const rawLines: LineResult[] = [
      { box: [20, 20, 320, 24], text: "कर चुक्ता प्रमाणपत्र", confidence: 0.96, ms: 8 },
      { box: [20, 52, 260, 22], text: "जिल्ला: काठमाडौं", confidence: 0.95, ms: 8 },
      { box: [20, 120, 120, 20], text: "२०७९/८०", confidence: 0.94, ms: 6, isTableCell: true },
    ];
    const taxTable: TableResult = {
      box: [20, 100, 480, 120],
      rows: 3,
      cols: 3,
      grid: [
        ["आर्थिक वर्ष", "पारिश्रमिक आय रु.", "दाखिला भएको आयकर रु."],
        ["२०७९/८०", "६,००,०००.००", "१२,०००.००"],
        ["२०८०/८१", "८,५०,०००.००", "२५,५००.००"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "आर्थिक वर्ष" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "पारिश्रमिक आय रु." },
        { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: "दाखिला भएको आयकर रु." },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "२०७९/८०" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "६,००,०००.००" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "१२,०००.००" },
        { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "२०८०/८१" },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "८,५०,०००.००" },
        { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "२५,५००.००" },
      ],
      markdown: toMarkdownTable([
        ["आर्थिक वर्ष", "पारिश्रमिक आय रु.", "दाखिला भएको आयकर रु."],
        ["२०७९/८०", "६,००,०००.००", "१२,०००.००"],
        ["२०८०/८१", "८,५०,०००.००", "२५,५००.००"],
      ]),
    };
    const docBlocks: DocBlock[] = [
      { box: rawLines[0].box, text: rawLines[0].text, kind: "prose" },
      { box: rawLines[1].box, text: rawLines[1].text, kind: "prose" },
      { box: taxTable.box, text: taxTable.markdown, kind: "table" },
    ];

    const { plainText, proseText } = finalizeDocumentOrder(rawLines, docBlocks, true, (l) => l);
    expect(plainText).toContain("| --- |");
    expect(proseText).not.toContain("| --- |");
    expect(proseText).toContain("कर चुक्ता प्रमाणपत्र");

    // Multi-row tax clearance parser keeps both years and both income/tax rows
    const parsed = parseDocument(rawLines, "tax_clearance", [taxTable]);
    expect(parsed.fields.find((f) => f.key === "fiscalYear")?.english).toBe("2079/80, 2080/81");
    expect(parsed.fields.find((f) => f.key === "taxableIncome")?.english).toBe(
      "NPR 6,00,000.00, NPR 8,50,000.00"
    );
    expect(parsed.fields.find((f) => f.key === "taxPaid")?.english).toBe(
      "NPR 12,000.00, NPR 25,500.00"
    );

    // Mock external HTTP translator: verify zero `| --- |` sent and only ONE batched request per table
    const receivedInputs: string[] = [];
    const mockExternal: TranslationProvider = {
      id: "mock-http",
      name: "Mock HTTP Translator",
      isOffline: false,
      translate: vi.fn(async (maskedText: string) => {
        receivedInputs.push(maskedText);
        return maskedText
          .replace("कर चुक्ता प्रमाणपत्र", "Tax Clearance Certificate")
          .replace("जिल्ला:", "District:")
          .replace("आर्थिक वर्ष", "Fiscal Year")
          .replace("पारिश्रमिक आय रु.", "Remuneration Income (NPR)")
          .replace("दाखिला भएको आयकर रु.", "Income Tax Paid (NPR)");
      }),
    };

    const entities = collectEntitiesFromFields(parsed.fields);
    const proseResult = await translateTextWithProtection(proseText, mockExternal, { entities });
    const tableResult = await translateTables([taxTable], mockExternal, { entities });

    // 1 call for prose + 1 batched call for the entire table = 2 calls total (NOT per-cell)
    expect(mockExternal.translate).toHaveBeenCalledTimes(2);
    for (const sent of receivedInputs) {
      expect(sent).not.toContain("| --- |");
    }
    expect(proseResult.text).toContain("Tax Clearance Certificate");
    expect(tableResult.tables[0].englishGrid?.[0]).toEqual([
      "Fiscal Year",
      "Remuneration Income (NPR)",
      "Income Tax Paid (NPR)",
    ]);
    expect(tableResult.tables[0].englishGrid?.[1]).toEqual(["2079/80", "6,00,000.00", "12,000.00"]);
    expect(tableResult.tables[0].englishGrid?.[2]).toEqual(["2080/81", "8,50,000.00", "25,500.00"]);

    // Even if a caller passes translated text with an accidental GFM table, buildMarkdown strips the duplicate
    const md = buildMarkdown(
      "tax.pdf",
      1,
      "tax_clearance",
      parsed.fields,
      rawLines,
      tableResult.tables,
      `${proseResult.text}\n\n${taxTable.markdown}`
    );
    const sepMatches = md.match(/^\| ---(?:\s*\|\s*---)* \|$/gm) ?? [];
    expect(sepMatches).toHaveLength(1);
    expect(stripMarkdownTables(`${proseResult.text}\n\n${taxTable.markdown}`)).toBe(proseResult.text);
  });

  it("preserves rowSpan/colSpan on inline Nepali and English cell edits, respects englishOverridden, and escapes HTML in Word .doc", async () => {
    const spanned: TableResult = {
      box: [10, 80, 420, 120],
      rows: 2,
      cols: 3,
      grid: [
        ["विवरण", "कित्ता नं.", ""],
        ["मिति", "४८२", "रु. ४,८५०"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "विवरण" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 2, text: "कित्ता नं." },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "२०८१-०९-१५" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "४८२" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "रु. ४,८५०" },
      ],
      markdown: "",
    };

    const initial = (await translateTable(spanned, defaultOfflineTranslator)).table;
    expect(initial.cells.find((c) => c.row === 1 && c.col === 0)?.english).toContain("2081-09-15 B.S.");
    expect(initial.cells.find((c) => c.row === 1 && c.col === 2)?.english).toBe("NPR 4,850");
    expect(initial.cells.find((c) => c.row === 0 && c.col === 1)?.colSpan).toBe(2);

    // 1. User edits Nepali cell (1,1) from ४८२ -> ४८९ -> English auto-updates, span preserved
    const editedNe = updateTableCell(initial, 1, 1, {
      text: "४८९",
      english: normalizeTableCellOffline("४८९"),
      englishOverridden: false,
    });
    expect(editedNe.grid[1][1]).toBe("४८९");
    expect(editedNe.englishGrid?.[1][1]).toBe("489");
    expect(editedNe.markdown).toContain("४८९");
    expect(editedNe.englishMarkdown).toContain("489");
    expect(editedNe.cells.find((c) => c.row === 0 && c.col === 1)?.colSpan).toBe(2);

    // 2. User edits English cell (0,1) directly -> sets englishOverridden and survives re-translation
    const editedEn = updateTableCell(editedNe, 0, 1, {
      english: `Parcel <script>alert(1)</script> & "Plot"`,
    });
    expect(editedEn.cells.find((c) => c.row === 0 && c.col === 1)?.englishOverridden).toBe(true);

    const retranslated = (await translateTable(editedEn, defaultOfflineTranslator)).table;
    expect(retranslated.cells.find((c) => c.row === 0 && c.col === 1)?.english).toBe(
      `Parcel <script>alert(1)</script> & "Plot"`
    );
    expect(retranslated.cells.find((c) => c.row === 0 && c.col === 1)?.colSpan).toBe(2);

    // 3. Word .doc HTML preserves colspan="2" and escapes HTML special characters in table cells
    const html = buildCertificateDocHtml("lalpurja", [], [retranslated]);
    expect(html).toContain('colspan="2"');
    expect(html).not.toContain("<script>");
    expect(html).toContain("Parcel &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Plot&quot;");
  });

  it("preserves untranslated cell text on partial edits across englishGrid, englishMarkdown, buildMarkdown, and buildExportPayload", async () => {
    const untranslated: TableResult = {
      box: [10, 100, 420, 120],
      rows: 2,
      cols: 3,
      grid: [
        ["कित्ता नं.", "क्षेत्रफल", "किसिम"],
        ["४८२", "०-४-२-०", "अब्बल"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं." },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "क्षेत्रफल" },
        { row: 0, col: 2, rowSpan: 1, colSpan: 1, text: "किसिम" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "४८२" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "०-४-२-०" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "अब्बल" },
      ],
      markdown: toMarkdownTable([
        ["कित्ता नं.", "क्षेत्रफल", "किसिम"],
        ["४८२", "०-४-२-०", "अब्बल"],
      ]),
    };

    // Simulate single-cell offline edit before full table translation finishes
    const afterEdit = updateTableCell(untranslated, 1, 0, {
      text: "४८९",
      english: normalizeTableCellOffline("४८९"),
      englishOverridden: false,
    });

    // All 5 untouched cells fall back to cell.text in englishGrid and englishMarkdown
    expect(afterEdit.englishGrid).toEqual([
      ["कित्ता नं.", "क्षेत्रफल", "किसिम"],
      ["489", "०-४-२-०", "अब्बल"],
    ]);
    expect(afterEdit.englishMarkdown).toContain("| कित्ता नं. | क्षेत्रफल | किसिम |");
    expect(afterEdit.englishMarkdown).toContain("| 489 | ०-४-२-० | अब्बल |");

    // Untouched cells keep cell.english undefined so full translation still translates them later
    expect(afterEdit.cells.find((c) => c.row === 0 && c.col === 0)?.english).toBeUndefined();
    expect(afterEdit.cells.find((c) => c.row === 1 && c.col === 2)?.english).toBeUndefined();
    expect(afterEdit.cells.find((c) => c.row === 1 && c.col === 0)?.english).toBe("489");

    // Markdown export and JSON export both preserve all 5 untouched cells
    const md = buildMarkdown("lalpurja.png", 1, "lalpurja", [], [], [afterEdit]);
    expect(md).toContain("| कित्ता नं. | क्षेत्रफल | किसिम |");
    expect(md).toContain("| 489 | ०-४-२-० | अब्बल |");

    const payload = buildExportPayload({
      file: "lalpurja.png",
      page: 1,
      pageCount: 1,
      documentType: "lalpurja",
      fields: [],
      tables: [afterEdit],
      lines: [],
    });
    expect(payload.tables[0].englishGrid).toEqual([
      ["कित्ता नं.", "क्षेत्रफल", "किसिम"],
      ["489", "०-४-२-०", "अब्बल"],
    ]);
    expect(payload.tables[0].englishMarkdown).toContain("| 489 | ०-४-२-० | अब्बल |");

    // Even if a stale/blanked englishMarkdown is passed on a partially translated table,
    // getPreferredEnglishTableMarkdown and buildMarkdown still emit the non-blanked fallback
    const stalePartial: TableResult = {
      ...afterEdit,
      englishMarkdown: "|  |  |  |\n| --- | --- | --- |\n| 489 |  |  |",
    };
    const preferredMd = getPreferredEnglishTableMarkdown(stalePartial);
    expect(preferredMd).toContain("| कित्ता नं. | क्षेत्रफल | किसिम |");
    expect(preferredMd).toContain("| 489 | ०-४-२-० | अब्बल |");

    // Subsequent full table translation still translates all untouched cells
    const fullyTranslated = (await translateTable(afterEdit, defaultOfflineTranslator)).table;
    expect(fullyTranslated.englishGrid?.[0][0]).toContain("Plot (Kitta) No.");
    expect(fullyTranslated.englishGrid?.[1][0]).toBe("489");
    expect(fullyTranslated.englishGrid?.[1][2]).toContain("Abal");
  });

  it("preserves manual empty English overrides (englishOverridden: true) across rebuildTableDerived, translateTable, and exports", async () => {
    const base: TableResult = {
      box: [10, 100, 320, 90],
      rows: 2,
      cols: 2,
      grid: [
        ["कित्ता नं.", "किसिम"],
        ["४८२", "अब्बल"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं." },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "किसिम" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "४८२" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "अब्बल" },
      ],
      markdown: "",
    };

    // User intentionally clears English text of cell (1,1) to empty string
    const cleared = updateTableCell(base, 1, 1, { english: "" });
    const overriddenCell = cleared.cells.find((c) => c.row === 1 && c.col === 1);
    expect(overriddenCell?.englishOverridden).toBe(true);
    expect(overriddenCell?.english).toBe("");

    // Overridden cell stays empty (does NOT fall back to "अब्बल"), while untouched cells fall back to Nepali text
    expect(cleared.englishGrid).toEqual([
      ["कित्ता नं.", "किसिम"],
      ["४८२", ""],
    ]);
    expect(cleared.englishMarkdown).toContain("| ४८२ |  |");

    // Re-running rebuildTableDerived and translateTable keeps the intentional empty override
    const rebuilt = rebuildTableDerived(cleared);
    expect(rebuilt.englishGrid?.[1][1]).toBe("");

    const translated = (await translateTable(cleared, defaultOfflineTranslator)).table;
    expect(translated.cells.find((c) => c.row === 1 && c.col === 1)?.englishOverridden).toBe(true);
    expect(translated.cells.find((c) => c.row === 1 && c.col === 1)?.english).toBe("");
    expect(translated.englishGrid?.[1][0]).toBe("482");
    expect(translated.englishGrid?.[1][1]).toBe("");
    expect(translated.englishMarkdown).toContain("| 482 |  |");

    const md = buildMarkdown("lalpurja.png", 1, "lalpurja", [], [], [translated]);
    expect(md).toContain("| 482 |  |");
  });

  it("resolves multi-row headers beneath a spanned banner for Terai area and pre-2036 B.S. dates in both translateTable and single-cell edits", async () => {
    const multiRowLalpurja: TableResult = {
      box: [10, 100, 480, 150],
      rows: 3,
      cols: 3,
      grid: [
        ["जग्गाको विवरण", "जग्गाको विवरण", "जग्गाको विवरण"],
        ["कित्ता नं.", "क्षेत्रफल", "मिति (वि.सं.)"],
        ["४८२", "०-५-१०", "2035-04-12"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 3, text: "जग्गाको विवरण" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं." },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "क्षेत्रफल" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "मिति (वि.सं.)" },
        { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "४८२" },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "०-५-१०" },
        { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "2035-04-12" },
      ],
      markdown: "",
    };

    // 1. translateTable converts Terai 3-part area (0-5-10 Bigha-Kattha-Dhur = 1862.45 sq. m) and pre-2036 B.S. date
    const translated = (
      await translateTable(multiRowLalpurja, defaultOfflineTranslator, { district: "Jhapa" })
    ).table;

    const areaEnglish = translated.englishGrid?.[2][1] ?? "";
    const dateEnglish = translated.englishGrid?.[2][2] ?? "";
    expect(areaEnglish).toContain("0-5-10");
    expect(areaEnglish).toContain("1862.45 sq. m");
    expect(dateEnglish).toContain("2035-04-12 B.S.");
    expect(dateEnglish).toContain("A.D.");

    // 2. Single-cell edit path (handleChangeTableCell) uses resolveColumnHeaderContext + normalizeTableCellOffline
    // and produces identical area and B.S. date conversions
    const areaHeader = resolveColumnHeaderContext(multiRowLalpurja.cells, 2, 1);
    const dateHeader = resolveColumnHeaderContext(multiRowLalpurja.cells, 2, 2);
    expect(areaHeader).toContain("क्षेत्रफल");
    expect(dateHeader).toContain("मिति (वि.सं.)");

    const editedArea = normalizeTableCellOffline("०-५-१०", {
      district: "Jhapa",
      header: areaHeader,
    });
    const editedDate = normalizeTableCellOffline("2035-04-12", {
      district: "Jhapa",
      header: dateHeader,
    });
    expect(editedArea).toBe(areaEnglish);
    expect(editedDate).toBe(dateEnglish);

    // 3. Devanagari data rows below row 0 headers are never mistaken for column headers
    const devanagariDataCells = [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "नाम" },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "ठेगाना" },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "राम बहादुर थापा" },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "अब्बल जग्गा" },
      { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "सीता देवी" },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "दोयम जग्गा" },
    ];
    expect(resolveColumnHeaderContext(devanagariDataCells, 2, 0)).toBe("नाम");
    expect(resolveColumnHeaderContext(devanagariDataCells, 2, 1)).toBe("ठेगाना");
  });

  it("preserves expanded rowSpan and colSpan slots in grid and englishGrid while keeping Markdown anchor-only", async () => {
    const cells = [
      { row: 0, col: 0, rowSpan: 1, colSpan: 3, text: "जग्गाको विवरण" },
      { row: 1, col: 0, rowSpan: 2, colSpan: 1, text: "वडा ०३" },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "४८२" },
      { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "अब्बल" },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "४८३" },
      { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "दोयम" },
    ];

    // OCR worker shared builder expands spans in grid, keeps anchor-only in markdown
    const workerDerived = buildTableDerivedFromCells(cells, 3, 3, false);
    expect(workerDerived.grid[0]).toEqual(["जग्गाको विवरण", "जग्गाको विवरण", "जग्गाको विवरण"]);
    expect(workerDerived.grid[1][0]).toBe("वडा ०३");
    expect(workerDerived.grid[2][0]).toBe("वडा ०३");
    expect(workerDerived.markdown.split("\n")[0]).toBe("| जग्गाको विवरण |  |  |");

    const workerTable: TableResult = {
      box: [10, 80, 420, 140],
      rows: 3,
      cols: 3,
      grid: workerDerived.grid,
      cells,
      markdown: workerDerived.markdown,
    };

    // rebuildTableDerived preserves all expanded rowSpan and colSpan slots
    const rebuilt = rebuildTableDerived(workerTable);
    expect(rebuilt.grid).toEqual(workerDerived.grid);
    expect(rebuilt.markdown).toBe(workerDerived.markdown);

    // translateTable preserves expanded spans in both grid and englishGrid, and anchor-only in englishMarkdown
    const translated = (await translateTable(workerTable, defaultOfflineTranslator)).table;
    expect(translated.grid[0]).toEqual(["जग्गाको विवरण", "जग्गाको विवरण", "जग्गाको विवरण"]);
    expect(translated.grid[2][0]).toBe("वडा ०३");

    const bannerEn = translated.cells.find((c) => c.row === 0 && c.col === 0)!.english!;
    const wardEn = translated.cells.find((c) => c.row === 1 && c.col === 0)!.english!;
    expect(translated.englishGrid?.[0]).toEqual([bannerEn, bannerEn, bannerEn]);
    expect(translated.englishGrid?.[1][0]).toBe(wardEn);
    expect(translated.englishGrid?.[2][0]).toBe(wardEn);
    expect(translated.englishMarkdown?.split("\n")[0]).toBe(`| ${bannerEn} |  |  |`);
  });
});
