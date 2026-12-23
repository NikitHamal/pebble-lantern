import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatTranslatedPageText } from "../export";
import { toMarkdownTable, updateTableCell, type TableCellResult, type TableResult } from "../table";
import {
  buildTableHeaderMap,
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
  const headerByCol = buildTableHeaderMap(table.cells);
  const cells = table.cells.map((cell) => {
    if (cell.englishOverridden && cell.english !== undefined) return cell;
    const header = cell.row > 0 ? headerByCol.get(cell.col) : undefined;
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
  it("skips table translation on the raw text tab and enables it on translated text and table-bearing tabs", () => {
    expect(needsTableTranslationOutput("text", "raw")).toBe(false);
    expect(needsTableTranslationOutput("text", "translated")).toBe(true);
    expect(needsTableTranslationOutput("text")).toBe(true);
    expect(needsTableTranslationOutput("fields", "raw")).toBe(true);
    expect(needsTableTranslationOutput("fields")).toBe(true);
    expect(needsTableTranslationOutput("tables", "raw")).toBe(true);
    expect(needsTableTranslationOutput("tables")).toBe(true);
    expect(needsTableTranslationOutput("markdown", "raw")).toBe(true);
    expect(needsTableTranslationOutput("markdown")).toBe(true);
    expect(needsTableTranslationOutput("json", "raw")).toBe(true);
    expect(needsTableTranslationOutput("json")).toBe(true);
    expect(needsTableTranslationOutput("certificate", "raw")).toBe(true);
    expect(needsTableTranslationOutput("certificate")).toBe(true);
  });

  it("blocks table translation while scanning, on raw text mode, or when there are no tables", () => {
    expect(shouldRunTableTranslation({ tab: "tables", isScanning: true, tableCount: 1 })).toBe(false);
    expect(
      shouldRunTableTranslation({ tab: "text", textViewMode: "raw", isScanning: false, tableCount: 2 })
    ).toBe(false);
    expect(
      shouldRunTableTranslation({ tab: "text", textViewMode: "translated", isScanning: false, tableCount: 2 })
    ).toBe(true);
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

    // 2. Blocked on tab === "text" in raw mode
    controller.sync({
      pageKey: "doc-1:1",
      tables: [edit1],
      tablesKey: key1,
      tab: "text" as OutputTab,
      textViewMode: "raw",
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

  it("translates tables on tab === 'text' in translated mode so formatTranslatedPageText emits English cells", async () => {
    const rawTable = makeLargeBilingualTable(2, 5);
    const key = computeTablesTranslationFingerprint({
      docId: "doc-text",
      pageNum: 1,
      tables: [rawTable],
      providerKey: OFFLINE_PROVIDER_ID,
      district: "Lalitpur",
      entitySignature: "",
    });

    let mergedTables: TableResult[] = [rawTable];
    const done = new Promise<void>((resolve) => {
      const controller = createTableTranslationController({
        debounceMs: 0,
        translateTables,
        onResult: (res, meta) => {
          mergedTables = mergeTranslatedTables([rawTable], res.tables, meta.provenanceContext).tables;
          controller.dispose();
          resolve();
        },
      });

      controller.sync({
        pageKey: "doc-text:1",
        tables: [rawTable],
        tablesKey: key,
        tab: "text",
        textViewMode: "translated",
        isScanning: false,
        district: "Lalitpur",
        entities: [],
        entitySignature: "",
        provider: defaultOfflineTranslator,
        providerKey: OFFLINE_PROVIDER_ID,
      });
    });

    await done;

    const output = formatTranslatedPageText("Land ownership summary.", mergedTables);
    expect(output).toContain("Land ownership summary.");
    expect(output).toContain("Government of Nepal");
    expect(output).not.toContain("नेपाल सरकार");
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
