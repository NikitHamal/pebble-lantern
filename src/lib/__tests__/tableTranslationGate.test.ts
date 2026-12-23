import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTableHeaderIndex,
  resolveColumnHeaderContext,
  toMarkdownTable,
  updateTableCell,
  type TableCellResult,
  type TableResult,
} from "../table";
import {
  collectDirtyTableCells,
  computeTableCellProvenance,
  computeTablesTranslationFingerprint,
  createTableTranslationController,
  getDirtyCellKeysForEdit,
  mergeTranslatedTables,
  needsTableTranslationOutput,
  shouldRunTableTranslation,
  TRANSLATION_DEBOUNCE_MS,
  type OutputTab,
} from "../translationGate";
import {
  defaultOfflineTranslator,
  normalizeTableCellOffline,
  translateTable,
  translateTables,
  type TablesTranslationResult,
  type TranslationProvider,
} from "../translator";

const OFFLINE_PROVIDER_ID = defaultOfflineTranslator.id;

function makeLargeBilingualTable(rows: number, cols: number): TableResult {
  const headers = ["नक्सा सिट नं.", "कित्ता नं.", "क्षेत्रफल", "किसिम", "कैफियत"];
  const grid: string[][] = [];
  const cells: TableCellResult[] = [];
  for (let r = 0; r < rows; r++) {
    const rowArr: string[] = [];
    for (let c = 0; c < cols; c++) {
      let text: string;
      if (r === 0) {
        text = headers[c % headers.length];
      } else if (c % 5 === 0) {
        text = `१०२-११८५-${r}`;
      } else if (c % 5 === 1) {
        text = `${400 + r}`;
      } else if (c % 5 === 2) {
        text = "०-४-२-०";
      } else if (c % 5 === 3) {
        text = r % 2 === 0 ? "अब्बल" : "दोयम";
      } else {
        text = "नेपाल सरकार मालपोत कार्यालय";
      }
      rowArr.push(text);
      cells.push({ row: r, col: c, rowSpan: 1, colSpan: 1, text });
    }
    grid.push(rowArr);
  }
  return {
    box: [10, 10, 600, rows * 24],
    rows,
    cols,
    grid,
    cells,
    markdown: toMarkdownTable(grid),
  };
}

function hydrateWithProvenance(
  table: TableResult,
  providerKey: string,
  district?: string,
  entitySignature = ""
): TableResult {
  const headerIndex = buildTableHeaderIndex(table.cells);
  const cells = table.cells.map((cell) => {
    if (cell.englishOverridden && cell.english !== undefined) return cell;
    const header = headerIndex.getHeader(cell.row, cell.col);
    return {
      ...cell,
      english: normalizeTableCellOffline(cell.text, { district, header }),
      translationProvenance: computeTableCellProvenance({
        providerKey,
        district,
        entitySignature,
        header,
        text: cell.text,
      }),
    };
  });
  return { ...table, cells };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("table translation visibility and scan gating predicates", () => {
  it("skips table translation on the text tab and enables it on table-bearing tabs", () => {
    expect(needsTableTranslationOutput("text")).toBe(false);
    expect(needsTableTranslationOutput("fields")).toBe(true);
    expect(needsTableTranslationOutput("tables")).toBe(true);
    expect(needsTableTranslationOutput("markdown")).toBe(true);
    expect(needsTableTranslationOutput("json")).toBe(true);
    expect(needsTableTranslationOutput("certificate")).toBe(true);
  });

  it("blocks table translation while scanning or when there are no tables", () => {
    expect(shouldRunTableTranslation({ tab: "tables", isScanning: true, tableCount: 1 })).toBe(false);
    expect(shouldRunTableTranslation({ tab: "text", isScanning: false, tableCount: 2 })).toBe(false);
    expect(shouldRunTableTranslation({ tab: "tables", isScanning: false, tableCount: 0 })).toBe(false);
    expect(shouldRunTableTranslation({ tab: "tables", isScanning: false, tableCount: 1 })).toBe(true);
  });
});

describe("dirty-cell filtering in translateTable and translateTables", () => {
  it("translates only the 1 dirty body cell and leaves all other cells untouched", async () => {
    const rawTable = makeLargeBilingualTable(20, 5); // 100 cells
    const hydrated = hydrateWithProvenance(rawTable, OFFLINE_PROVIDER_ID, "Lalitpur");
    // Stamp sentinel English values on clean cells to prove they are not overwritten
    const withSentinels: TableResult = {
      ...hydrated,
      cells: hydrated.cells.map((c) =>
        c.row === 5 && c.col === 4 ? c : { ...c, english: `CLEAN_${c.row}_${c.col}` }
      ),
    };

    const receivedInputs: string[] = [];
    const mockExternal: TranslationProvider = {
      id: "mock-http",
      name: "Mock HTTP",
      isOffline: false,
      translate: vi.fn(async (maskedText: string) => {
        receivedInputs.push(maskedText);
        return `EN(${maskedText})`;
      }),
    };

    const edited = updateTableCell(withSentinels, 5, 4, {
      text: "जिल्ला प्रशासन कार्यालय",
      englishOverridden: false,
    });

    const dirty = new Set(["5:4"]);
    const res = await translateTable(edited, mockExternal, {
      district: "Lalitpur",
      dirtyCells: dirty,
    });

    expect(mockExternal.translate).toHaveBeenCalledTimes(1);
    expect(receivedInputs).toHaveLength(1);
    // Must send only the single dirty cell, never the batch delimiter for other cells
    expect(receivedInputs[0]).toBe("जिल्ला प्रशासन कार्यालय");
    expect(receivedInputs[0]).not.toContain("___CELL_BREAK___");
    expect(res.table.cells.find((c) => c.row === 5 && c.col === 4)?.english).toBe(
      "EN(जिल्ला प्रशासन कार्यालय)"
    );
    // Every other cell must retain its sentinel untouched
    for (const c of res.table.cells) {
      if (c.row === 5 && c.col === 4) continue;
      expect(c.english).toBe(`CLEAN_${c.row}_${c.col}`);
    }
  });

  it("skips tables with an empty dirty set in translateTables without calling the provider", async () => {
    const tableA = makeLargeBilingualTable(5, 5);
    const tableB = makeLargeBilingualTable(5, 5);
    const providerSpy = vi.fn(async (text: string) => `EN:${text}`);
    const mockExternal: TranslationProvider = {
      id: "mock-http",
      name: "Mock HTTP",
      isOffline: false,
      translate: providerSpy,
    };

    const res = await translateTables([tableA, tableB], mockExternal, {
      dirtyCellsByTable: [new Set<string>(), new Set<string>(["1:4"])],
    });

    expect(providerSpy).toHaveBeenCalledTimes(1);
    expect(res.tables[0]).toBe(tableA); // untouched reference
    expect(res.tables[1].cells.find((c) => c.row === 1 && c.col === 4)?.english).toContain("EN:");
  });

  it("preserves external HTTP fallback behavior on delimiter corruption while only touching dirty cells", async () => {
    const base = hydrateWithProvenance(makeLargeBilingualTable(6, 5), "http:https://api.test:");
    const withSentinels: TableResult = {
      ...base,
      cells: base.cells.map((c) =>
        c.row === 1 && c.col === 4 ? c : c.row === 2 && c.col === 4 ? c : { ...c, english: `KEEP_${c.row}_${c.col}` }
      ),
    };

    const corruptProvider: TranslationProvider = {
      id: "corrupt-http",
      name: "Corrupt HTTP",
      isOffline: false,
      translate: vi.fn(async () => "stripped delimiters completely"),
    };

    const res = await translateTable(withSentinels, corruptProvider, {
      dirtyCells: new Set(["1:4", "2:4"]),
    });

    expect(res.usedFallback).toBe(true);
    expect(res.providerId).toBe(OFFLINE_PROVIDER_ID);
    expect(res.error).toContain("delimiters");
    expect(res.table.cells.find((c) => c.row === 1 && c.col === 4)?.english).toContain("Government of Nepal");
    expect(res.table.cells.find((c) => c.row === 3 && c.col === 4)?.english).toBe("KEEP_3_4");
  });
});

describe("row 0 header edits and column span dirty tracking", () => {
  it("marks only the header cell and non-overridden cells in its colSpan dirty and re-normalizes area cells under updated header", async () => {
    const spannedTable: TableResult = {
      box: [0, 0, 500, 120],
      rows: 3,
      cols: 4,
      grid: [
        ["विवरण", "स्प्यान शीर्षक", "", "कैफियत"],
        ["कित्ता", "०-४-२", "०-२-१", "नेपाल सरकार"],
        ["कित्ता", "०-१-३", "०-३-०", "नेपाल सरकार"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "विवरण" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 2, text: "स्प्यान शीर्षक" },
        { row: 0, col: 3, rowSpan: 1, colSpan: 1, text: "कैफियत" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "०-४-२" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "०-२-१", english: "MANUAL_AREA", englishOverridden: true },
        { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: "नेपाल सरकार" },
        { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता" },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "०-१-३" },
        { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "०-३-०" },
        { row: 2, col: 3, rowSpan: 1, colSpan: 1, text: "नेपाल सरकार" },
      ],
      markdown: "",
    };

    const hydrated = hydrateWithProvenance(spannedTable, OFFLINE_PROVIDER_ID, "Jhapa");
    // Before header edit, "०-४-२" under non-Area header is just ASCII digits "0-4-2"
    expect(hydrated.cells.find((c) => c.row === 1 && c.col === 1)?.english).toBe("0-4-2");

    // Edit row 0 col 1 (colSpan 2) to "क्षेत्रफल" (Area)
    const edited = updateTableCell(hydrated, 0, 1, {
      text: "क्षेत्रफल",
      englishOverridden: false,
    });

    const editDirty = getDirtyCellKeysForEdit(edited, 0, 1);
    expect(Array.from(editDirty).sort()).toEqual(["0:1", "1:1", "2:1", "2:2"]);

    const provenanceDirty = collectDirtyTableCells([edited], {
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Jhapa",
      entitySignature: "",
    })[0];
    expect(Array.from(provenanceDirty).sort()).toEqual(["0:1", "1:1", "2:1", "2:2"]);
    // Overridden cell (1,2) and cells in cols 0 and 3 must NOT be dirty
    expect(provenanceDirty.has("1:2")).toBe(false);
    expect(provenanceDirty.has("1:0")).toBe(false);
    expect(provenanceDirty.has("1:3")).toBe(false);

    // Re-translate only the dirty cells with Jhapa district (Terai Bigha-Kattha-Dhur)
    const retranslated = await translateTable(edited, defaultOfflineTranslator, {
      district: "Jhapa",
      dirtyCells: provenanceDirty,
    });

    // Cells in col 1 and 2 now normalize as Nepal land area (sq. m), while manual override (1,2) is preserved verbatim
    expect(retranslated.table.cells.find((c) => c.row === 1 && c.col === 1)?.english).toContain("sq. m");
    expect(retranslated.table.cells.find((c) => c.row === 2 && c.col === 2)?.english).toContain("sq. m");
    expect(retranslated.table.cells.find((c) => c.row === 1 && c.col === 2)?.english).toBe("MANUAL_AREA");
  });
});

describe("multi-row header resolution, offline hydration, and incremental invalidation", () => {
  function makeJhapaThreeRowTable(): TableResult {
    return {
      box: [10, 100, 480, 150],
      rows: 3,
      cols: 3,
      grid: [
        ["जग्गाको विवरण", "जग्गाको विवरण", "जग्गाको विवरण"],
        ["कित्ता नं.", "क्षत्रफल", "मिति (वि.सं.)"],
        ["४८२", "०-१०-५", "2035-04-12"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 3, text: "जग्गाको विवरण" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं." },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "क्षत्रफल" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "मिति (वि.सं.)" },
        { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "४८२" },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "०-१०-५" },
        { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "2035-04-12" },
      ],
      markdown: "",
    };
  }

  it("reports zero dirty cells after offline hydration and re-translates dependent Jhapa area cell after row-1 sub-header fix", async () => {
    const provenanceContext = {
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Jhapa",
      entitySignature: "",
    };

    const hydrated = hydrateWithProvenance(makeJhapaThreeRowTable(), OFFLINE_PROVIDER_ID, "Jhapa");

    // Clean multi-row table hydrated offline reports zero dirty cells on the first gate check
    const initialDirty = collectDirtyTableCells([hydrated], provenanceContext)[0];
    expect(Array.from(initialDirty)).toEqual([]);
    // Before fixing the OCR typo ("क्षत्रफल"), area cell (2,1) is plain ASCII digits
    expect(hydrated.cells.find((c) => c.row === 2 && c.col === 1)?.english).toBe("0-10-5");

    // Edit row-1 cell (1,1) from "क्षत्रफल" to "क्षेत्रफल"
    const edited = updateTableCell(hydrated, 1, 1, {
      text: "क्षेत्रफल",
      englishOverridden: false,
    });

    const editDirty = getDirtyCellKeysForEdit(edited, 1, 1);
    expect(Array.from(editDirty).sort()).toEqual(["1:1", "2:1"]);

    const provenanceDirty = collectDirtyTableCells([edited], provenanceContext)[0];
    expect(Array.from(provenanceDirty).sort()).toEqual(["1:1", "2:1"]);

    // Translate only the dirty cells and merge back with multi-row provenance
    const translated = await translateTable(edited, defaultOfflineTranslator, {
      district: "Jhapa",
      dirtyCells: provenanceDirty,
    });
    const { tables: merged, changed } = mergeTranslatedTables(
      [edited],
      [translated.table],
      provenanceContext
    );

    expect(changed).toBe(true);
    expect(merged[0].cells.find((c) => c.row === 2 && c.col === 1)?.english).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft))"
    );
    // Subsequent gate checks stay clean until another real edit occurs
    const postMergeDirty = collectDirtyTableCells(merged, provenanceContext)[0];
    expect(Array.from(postMergeDirty)).toEqual([]);
  });

  it("invalidates only non-overridden body cells under a spanned row-1 sub-header and leaves unrelated columns clean", async () => {
    const provenanceContext = {
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Jhapa",
      entitySignature: "",
    };
    const spannedSubHeaderTable: TableResult = {
      box: [0, 0, 560, 160],
      rows: 4,
      cols: 4,
      grid: [
        ["जग्गाको विवरण", "जग्गाको विवरण", "जग्गाको विवरण", "जग्गाको विवरण"],
        ["कित्ता नं.", "क्षत्रफल", "क्षत्रफल", "कैफियत"],
        ["४८२", "०-१०-५", "०-५-१०", "नेपाल सरकार"],
        ["४८३", "०-४-२", "०-२-१", "नेपाल सरकार"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 4, text: "जग्गाको विवरण" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं." },
        { row: 1, col: 1, rowSpan: 1, colSpan: 2, text: "क्षत्रफल" },
        { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: "कैफियत" },
        { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "४८२" },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "०-१०-५" },
        { row: 2, col: 2, rowSpan: 1, colSpan: 1, text: "०-५-१०", english: "MANUAL_AREA", englishOverridden: true },
        { row: 2, col: 3, rowSpan: 1, colSpan: 1, text: "नेपाल सरकार" },
        { row: 3, col: 0, rowSpan: 1, colSpan: 1, text: "४८३" },
        { row: 3, col: 1, rowSpan: 1, colSpan: 1, text: "०-४-२" },
        { row: 3, col: 2, rowSpan: 1, colSpan: 1, text: "०-२-१" },
        { row: 3, col: 3, rowSpan: 1, colSpan: 1, text: "नेपाल सरकार" },
      ],
      markdown: "",
    };

    const hydrated = hydrateWithProvenance(spannedSubHeaderTable, OFFLINE_PROVIDER_ID, "Jhapa");
    expect(Array.from(collectDirtyTableCells([hydrated], provenanceContext)[0])).toEqual([]);

    const edited = updateTableCell(hydrated, 1, 1, {
      text: "क्षेत्रफल",
      englishOverridden: false,
    });

    const editDirty = getDirtyCellKeysForEdit(edited, 1, 1);
    const provenanceDirty = collectDirtyTableCells([edited], provenanceContext)[0];
    expect(Array.from(editDirty).sort()).toEqual(["1:1", "2:1", "3:1", "3:2"]);
    expect(Array.from(provenanceDirty).sort()).toEqual(["1:1", "2:1", "3:1", "3:2"]);
    expect(provenanceDirty.has("2:2")).toBe(false);
    expect(provenanceDirty.has("2:0")).toBe(false);
    expect(provenanceDirty.has("2:3")).toBe(false);

    const translated = await translateTable(edited, defaultOfflineTranslator, {
      district: "Jhapa",
      dirtyCells: provenanceDirty,
    });
    const { tables: merged } = mergeTranslatedTables([edited], [translated.table], provenanceContext);

    expect(merged[0].cells.find((c) => c.row === 2 && c.col === 1)?.english).toContain("sq. m");
    expect(merged[0].cells.find((c) => c.row === 3 && c.col === 1)?.english).toContain("sq. m");
    expect(merged[0].cells.find((c) => c.row === 3 && c.col === 2)?.english).toContain("sq. m");
    expect(merged[0].cells.find((c) => c.row === 2 && c.col === 2)?.english).toBe("MANUAL_AREA");
    expect(Array.from(collectDirtyTableCells(merged, provenanceContext)[0])).toEqual([]);
  });

  it("marks every body cell whose resolved header context changes when a header edit alters the leading header band", async () => {
    const provenanceContext = {
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Jhapa",
      entitySignature: "",
    };
    const boundaryTable: TableResult = {
      box: [0, 0, 400, 120],
      rows: 3,
      cols: 2,
      grid: [
        ["क", "ख"],
        ["अब्बल", "क्षत्रफल"],
        ["४८२", "०-१०-५"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "क" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "ख" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "अब्बल" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "क्षत्रफल" },
        { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "४८२" },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "०-१०-५" },
      ],
      markdown: "",
    };

    // Initially row 1 has no span, no banner above it, and no header keyword -> lastHeaderRow === 0
    expect(buildTableHeaderIndex(boundaryTable.cells).lastHeaderRow).toBe(0);
    const hydrated = hydrateWithProvenance(boundaryTable, OFFLINE_PROVIDER_ID, "Jhapa");
    expect(Array.from(collectDirtyTableCells([hydrated], provenanceContext)[0])).toEqual([]);

    // Editing (1,1) to "क्षेत्रफल" promotes row 1 into the leading header band (lastHeaderRow === 1)
    const promoted = updateTableCell(hydrated, 1, 1, {
      text: "क्षेत्रफल",
      englishOverridden: false,
    });
    expect(buildTableHeaderIndex(promoted.cells).lastHeaderRow).toBe(1);
    expect(Array.from(collectDirtyTableCells([promoted], provenanceContext)[0]).sort()).toEqual([
      "1:1",
      "2:0",
      "2:1",
    ]);
    expect(Array.from(getDirtyCellKeysForEdit(promoted, 1, 1, hydrated)).sort()).toEqual([
      "1:1",
      "2:0",
      "2:1",
    ]);

    const translatedPromoted = await translateTable(promoted, defaultOfflineTranslator, {
      district: "Jhapa",
      dirtyCells: collectDirtyTableCells([promoted], provenanceContext)[0],
    });
    const { tables: mergedPromoted } = mergeTranslatedTables(
      [promoted],
      [translatedPromoted.table],
      provenanceContext
    );
    expect(mergedPromoted[0].cells.find((c) => c.row === 2 && c.col === 1)?.english).toContain("sq. m");
    expect(Array.from(collectDirtyTableCells(mergedPromoted, provenanceContext)[0])).toEqual([]);

    // Editing (1,1) to a data-like value demotes row 1 back out of the header band (lastHeaderRow === 0)
    const demoted = updateTableCell(mergedPromoted[0], 1, 1, {
      text: "१२३",
      englishOverridden: false,
    });
    expect(buildTableHeaderIndex(demoted.cells).lastHeaderRow).toBe(0);
    expect(Array.from(collectDirtyTableCells([demoted], provenanceContext)[0]).sort()).toEqual([
      "1:1",
      "2:0",
      "2:1",
    ]);
    expect(Array.from(getDirtyCellKeysForEdit(demoted, 1, 1, mergedPromoted[0])).sort()).toEqual([
      "1:1",
      "2:0",
      "2:1",
    ]);
  });

  it("supports up to 4 leading header rows, stops at Devanagari data rows, and matches resolveColumnHeaderContext", () => {
    const fourHeaderRows: TableCellResult[] = [
      { row: 0, col: 0, rowSpan: 1, colSpan: 2, text: "जग्गाको विवरण" },
      { row: 1, col: 0, rowSpan: 1, colSpan: 2, text: "विवरण" },
      { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं." },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "क्षेत्रफल" },
      { row: 3, col: 0, rowSpan: 1, colSpan: 1, text: "(क)" },
      { row: 3, col: 1, rowSpan: 1, colSpan: 1, text: "(ख)" },
      { row: 4, col: 0, rowSpan: 1, colSpan: 1, text: "४८२" },
      { row: 4, col: 1, rowSpan: 1, colSpan: 1, text: "०-१०-५" },
    ];

    const index = buildTableHeaderIndex(fourHeaderRows);
    expect(index.lastHeaderRow).toBe(3);
    for (const cell of fourHeaderRows) {
      expect(index.getHeader(cell.row, cell.col)).toBe(
        resolveColumnHeaderContext(fourHeaderRows, cell.row, cell.col)
      );
    }
    expect(index.getHeader(4, 1)).toBe("जग्गाको विवरण विवरण क्षेत्रफल (ख)");

    // Devanagari data rows must never be mistaken for headers
    const dataRows: TableCellResult[] = [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "नाम" },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "ठेगाना" },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "राम बहादुर थापा" },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "अब्बल जग्गा" },
      { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "सीता देवी" },
      { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "दोयम जग्गा" },
    ];
    const dataIndex = buildTableHeaderIndex(dataRows);
    expect(dataIndex.lastHeaderRow).toBe(0);
    expect(dataIndex.getHeader(2, 0)).toBe("नाम");
    expect(dataIndex.getHeader(2, 1)).toBe("ठेगाना");
  });

  it("runs zero controller translations after offline hydration of a multi-row table and re-translates only dirty cells on sub-header edit", async () => {
    const hydrated = hydrateWithProvenance(makeJhapaThreeRowTable(), OFFLINE_PROVIDER_ID, "Jhapa");
    const translateSpy = vi.fn(translateTables);
    const results: TablesTranslationResult[] = [];
    const controller = createTableTranslationController({
      debounceMs: 0,
      translateTables: translateSpy,
      onResult: (res) => results.push(res),
    });

    const initialKey = computeTablesTranslationFingerprint({
      docId: "doc-jhapa",
      pageNum: 1,
      tables: [hydrated],
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Jhapa",
      entitySignature: "",
    });

    // Without cachedFingerprint, per-cell multi-row provenance must still match -> 0 calls
    controller.sync({
      pageKey: "doc-jhapa:1",
      tables: [hydrated],
      tablesKey: initialKey,
      cachedFingerprint: null,
      tab: "tables",
      isScanning: false,
      district: "Jhapa",
      entities: [],
      entitySignature: "",
      provider: defaultOfflineTranslator,
      providerKey: OFFLINE_PROVIDER_ID,
    });
    expect(translateSpy).toHaveBeenCalledTimes(0);

    // Edit row-1 sub-header (1,1) -> triggers targeted translation of ["1:1", "2:1"]
    const edited = updateTableCell(hydrated, 1, 1, {
      text: "क्षेत्रफल",
      englishOverridden: false,
    });
    const editedKey = computeTablesTranslationFingerprint({
      docId: "doc-jhapa",
      pageNum: 1,
      tables: [edited],
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Jhapa",
      entitySignature: "",
    });
    controller.sync({
      pageKey: "doc-jhapa:1",
      tables: [edited],
      tablesKey: editedKey,
      cachedFingerprint: null,
      tab: "tables",
      isScanning: false,
      district: "Jhapa",
      entities: [],
      entitySignature: "",
      provider: defaultOfflineTranslator,
      providerKey: OFFLINE_PROVIDER_ID,
    });

    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(results[0].tables[0].cells.find((c) => c.row === 2 && c.col === 1)?.english).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft))"
    );
    controller.dispose();
  });
});

describe("createTableTranslationController", () => {
  it("invokes translateTables zero times after offline scan hydration when inputs do not change", () => {
    const rawTable = makeLargeBilingualTable(10, 5);
    const hydrated = hydrateWithProvenance(rawTable, OFFLINE_PROVIDER_ID, "Lalitpur");
    const fingerprint = computeTablesTranslationFingerprint({
      docId: "doc-1",
      pageNum: 1,
      tables: [hydrated],
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Lalitpur",
      entitySignature: "",
    });

    const translateSpy = vi.fn(translateTables);
    const onResult = vi.fn();
    const controller = createTableTranslationController({
      translateTables: translateSpy,
      onResult,
    });

    // Post-scan render with matching cachedFingerprint
    controller.sync({
      pageKey: "doc-1:1",
      tables: [hydrated],
      tablesKey: fingerprint,
      cachedFingerprint: fingerprint,
      tab: "fields",
      isScanning: false,
      district: "Lalitpur",
      entities: [],
      entitySignature: "",
      provider: defaultOfflineTranslator,
      providerKey: OFFLINE_PROVIDER_ID,
    });

    // Even if cachedFingerprint is omitted, per-cell provenance matches -> still 0 calls
    controller.sync({
      pageKey: "doc-1:1",
      tables: [hydrated],
      tablesKey: fingerprint,
      cachedFingerprint: null,
      tab: "tables",
      isScanning: false,
      district: "Lalitpur",
      entities: [],
      entitySignature: "",
      provider: defaultOfflineTranslator,
      providerKey: OFFLINE_PROVIDER_ID,
    });

    expect(translateSpy).toHaveBeenCalledTimes(0);
    expect(onResult).toHaveBeenCalledTimes(0);
    controller.dispose();
  });

  it("skips work while isScanning or on tab === 'text', debounces rapid edits, and aborts superseded requests", async () => {
    vi.useFakeTimers();

    const rawTable = makeLargeBilingualTable(20, 5); // 100 cells
    const externalProviderKey = "http:https://api.test/translate:";
    const hydratedExternal = hydrateWithProvenance(rawTable, externalProviderKey, "Kathmandu");

    const receivedDirtyCounts: number[] = [];
    const receivedSignals: AbortSignal[] = [];
    let resolveSlow!: (res: TablesTranslationResult) => void;

    const translateSpy = vi.fn(
      (tables: readonly TableResult[], provider: TranslationProvider, opts?: Parameters<typeof translateTables>[2]) => {
        const count = (opts?.dirtyCellsByTable ?? []).reduce(
          (sum, f) => sum + (f && typeof f !== "function" ? f.size : 0),
          0
        );
        receivedDirtyCounts.push(count);
        if (opts?.signal) receivedSignals.push(opts.signal);
        if (receivedDirtyCounts.length === 1) {
          return new Promise<TablesTranslationResult>((resolve) => {
            resolveSlow = resolve;
          });
        }
        return translateTables(tables, provider, opts);
      }
    );

    const results: TablesTranslationResult[] = [];
    const mockExternal: TranslationProvider = {
      id: "custom-http",
      name: "External",
      isOffline: false,
      translate: vi.fn(async (text: string) => `EXT:${text}`),
    };

    const controller = createTableTranslationController({
      debounceMs: TRANSLATION_DEBOUNCE_MS,
      translateTables: translateSpy,
      onResult: (res) => results.push(res),
    });

    const edit1 = updateTableCell(hydratedExternal, 3, 4, { text: "पहिलो सम्पादन", englishOverridden: false });
    const key1 = computeTablesTranslationFingerprint({
      docId: "doc-1",
      pageNum: 1,
      tables: [edit1],
      providerKey: externalProviderKey,
      district: "Kathmandu",
      entitySignature: "",
    });

    // 1. Blocked while isScanning === true
    controller.sync({
      pageKey: "doc-1:1",
      tables: [edit1],
      tablesKey: key1,
      tab: "tables",
      isScanning: true,
      district: "Kathmandu",
      entities: [],
      entitySignature: "",
      provider: mockExternal,
      providerKey: externalProviderKey,
    });
    await vi.advanceTimersByTimeAsync(TRANSLATION_DEBOUNCE_MS * 2);
    expect(translateSpy).toHaveBeenCalledTimes(0);

    // 2. Blocked on tab === "text"
    controller.sync({
      pageKey: "doc-1:1",
      tables: [edit1],
      tablesKey: key1,
      tab: "text" as OutputTab,
      isScanning: false,
      district: "Kathmandu",
      entities: [],
      entitySignature: "",
      provider: mockExternal,
      providerKey: externalProviderKey,
    });
    await vi.advanceTimersByTimeAsync(TRANSLATION_DEBOUNCE_MS * 2);
    expect(translateSpy).toHaveBeenCalledTimes(0);

    // 3. Switch to "tables" tab -> debounced external call fires for ONLY 1 dirty cell
    controller.sync({
      pageKey: "doc-1:1",
      tables: [edit1],
      tablesKey: key1,
      tab: "tables",
      isScanning: false,
      district: "Kathmandu",
      entities: [],
      entitySignature: "",
      provider: mockExternal,
      providerKey: externalProviderKey,
    });
    await vi.advanceTimersByTimeAsync(TRANSLATION_DEBOUNCE_MS);
    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(receivedDirtyCounts).toEqual([1]);
    expect(receivedSignals[0].aborted).toBe(false);

    // 4. Rapid second edit while first request is still in-flight -> aborts first request and debounces
    const edit2 = updateTableCell(hydratedExternal, 3, 4, { text: "दोस्रो सम्पादन", englishOverridden: false });
    const key2 = computeTablesTranslationFingerprint({
      docId: "doc-1",
      pageNum: 1,
      tables: [edit2],
      providerKey: externalProviderKey,
      district: "Kathmandu",
      entitySignature: "",
    });
    controller.sync({
      pageKey: "doc-1:1",
      tables: [edit2],
      tablesKey: key2,
      tab: "tables",
      isScanning: false,
      district: "Kathmandu",
      entities: [],
      entitySignature: "",
      provider: mockExternal,
      providerKey: externalProviderKey,
    });
    expect(receivedSignals[0].aborted).toBe(true);

    // Late resolution of aborted request must be ignored
    resolveSlow({ tables: [edit1], providerId: mockExternal.id, usedFallback: false });
    await vi.advanceTimersByTimeAsync(TRANSLATION_DEBOUNCE_MS);

    expect(translateSpy).toHaveBeenCalledTimes(2);
    expect(receivedDirtyCounts).toEqual([1, 1]);
    expect(results).toHaveLength(1);
    expect(results[0].tables[0].cells.find((c) => c.row === 3 && c.col === 4)?.english).toBe(
      "EXT:दोस्रो सम्पादन"
    );

    controller.dispose();
  });
});

describe("mergeTranslatedTables O(C) Map merge", () => {
  it("merges translated cells via Map lookup, preserves englishOverridden, and skips stale text mismatches", () => {
    const base = makeLargeBilingualTable(10, 5);
    const current = updateTableCell(
      updateTableCell(base, 2, 3, { english: "Manual Override", englishOverridden: true }),
      4,
      4,
      { text: "नयाँ पाठ", englishOverridden: false }
    );

    const translated: TableResult = {
      ...base,
      cells: base.cells.map((c) => ({
        ...c,
        english: `TRANSLATED_${c.row}_${c.col}`,
      })),
    };

    const provenanceContext = {
      providerKey: "http:https://api.test:",
      district: "Lalitpur",
      entitySignature: "",
    };

    const { tables: merged, changed } = mergeTranslatedTables([current], [translated], provenanceContext);
    expect(changed).toBe(true);
    // Manual override preserved
    expect(merged[0].cells.find((c) => c.row === 2 && c.col === 3)?.english).toBe("Manual Override");
    expect(merged[0].cells.find((c) => c.row === 2 && c.col === 3)?.englishOverridden).toBe(true);
    // Stale text mismatch (4,4 changed in current) skipped
    expect(merged[0].cells.find((c) => c.row === 4 && c.col === 4)?.english).toBeUndefined();
    // Clean matching cell merged and stamped with provenance
    const mergedCell = merged[0].cells.find((c) => c.row === 1 && c.col === 4)!;
    expect(mergedCell.english).toBe("TRANSLATED_1_4");
    expect(mergedCell.translationProvenance).toBe(
      computeTableCellProvenance({
        providerKey: provenanceContext.providerKey,
        district: provenanceContext.district,
        entitySignature: provenanceContext.entitySignature,
        header: "कैफियत",
        text: mergedCell.text,
      })
    );
  });
});

describe("App.tsx tablesTranslationKey dependency narrowing", () => {
  it("does not depend on the full activeDoc object so statusText/liveLines updates do not recompute table signatures", () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, "../../App.tsx"), "utf8");
    const match = appSrc.match(/const tablesTranslationKey = useMemo\([\s\S]*?\}, \[([\s\S]*?)\]\);/);
    expect(match).not.toBeNull();
    const deps = match![1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(deps).toEqual([
      "activeDocId",
      "activePageNum",
      "activeTables",
      "activeProviderKey",
      "activeDistrictContext",
      "entitySignature",
    ]);
    expect(deps).not.toContain("activeDoc");
    expect(deps).not.toContain("activePageCache");
  });
});
