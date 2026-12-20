import type { ExtractedField } from "./docMeta";
import type { LineResult } from "./ocrClient";
import {
  ensureTableCells,
  rebuildTableDerived,
  type TableCellResult,
  type TableResult,
} from "./table";
import type {
  ProtectedEntity,
  ProtectedEntityKind,
  TablesTranslationResult,
  TableTranslationOptions,
  TranslationOptions,
  TranslationProvider,
  TranslationResult,
} from "./translator";

/** Validates that a user-supplied translation endpoint is a well-formed http/https URL. */
export function isValidHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname;
    if (!host || host.endsWith(".")) return false;
    return host === "localhost" || host.includes(".") || url.port.length > 0 || host.startsWith("[");
  } catch {
    return false;
  }
}

/** Collects snapped/normalized field values as locked entities for translation protection. */
export function collectEntitiesFromFields(fields: readonly ExtractedField[]): ProtectedEntity[] {
  const entities: ProtectedEntity[] = [];
  const seen = new Set<string>();

  const pushEntity = (source: string | undefined, replacement: string | undefined, kind: ProtectedEntityKind) => {
    const s = source?.trim();
    const r = replacement?.trim();
    if (!s || !r || s.length < 2) return;
    const key = `${s}=>${r}`;
    if (seen.has(key)) return;
    seen.add(key);
    entities.push({ source: s, replacement: r, kind });
  };

  for (const f of fields) {
    if (!f.english?.trim()) continue;
    let kind: ProtectedEntityKind | null = null;
    if (f.key === "district" || f.key === "birthDistrict") kind = "district";
    else if (f.key === "municipality" || f.key === "birthMunicipality") kind = "local_level";
    else if (
      ["fullName", "fatherName", "motherName", "spouseName", "issuingOfficer", "ownerName", "taxpayerName", "applicantName"].includes(
        f.key
      )
    ) {
      kind = "person";
    } else if (["dateOfBirth", "issueDate", "paymentDate"].includes(f.key)) {
      kind = "date";
    } else if (["totalPaid", "taxableIncome", "taxPaid"].includes(f.key)) {
      kind = "amount";
    }
    if (!kind) continue;

    pushEntity(f.nepali, f.english, kind);
    if (f.rawOcr && f.rawOcr !== f.nepali) {
      pushEntity(f.rawOcr, f.english, kind);
    }
  }

  return entities;
}

export type OutputTab = "fields" | "tables" | "text" | "markdown" | "json" | "certificate";
export type TextViewMode = "translated" | "raw";

export const TRANSLATION_DEBOUNCE_MS = 250;

/** Returns true only when the active output tab/mode renders translated text. */
export function needsTranslatedOutput(tab: OutputTab, textViewMode: TextViewMode): boolean {
  return tab === "markdown" || tab === "json" || (tab === "text" && textViewMode === "translated");
}

/** Returns true when translation should execute for the current UI/scan state. */
export function shouldRunTranslation(params: {
  tab: OutputTab;
  textViewMode: TextViewMode;
  isScanning: boolean;
  rawText: string;
}): boolean {
  return !params.isScanning && needsTranslatedOutput(params.tab, params.textViewMode) && params.rawText.trim().length > 0;
}

/**
 * Produces a stable, deterministic signature for the locked entities collected from fields.
 * Edits that do not alter locked entities yield an identical signature and skip re-translation.
 */
export function computeEntitySignature(entities: readonly ProtectedEntity[]): string {
  if (entities.length === 0) return "";
  return entities.map((e) => `${e.kind}\0${e.source}\0${e.replacement}`).join("\n");
}

export interface TranslationSyncState {
  pageKey: string | null;
  rawText: string;
  tab: OutputTab;
  textViewMode: TextViewMode;
  isScanning: boolean;
  entities: readonly ProtectedEntity[];
  entitySignature: string;
  provider: TranslationProvider;
  providerKey: string;
}

export interface TranslationControllerOptions {
  debounceMs?: number;
  translate?: (
    text: string,
    provider: TranslationProvider,
    options?: TranslationOptions
  ) => Promise<TranslationResult>;
  onReset: (providerId: string) => void;
  onLoading: () => void;
  onCancelLoading?: () => void;
  onResult: (result: TranslationResult) => void;
}

export interface TranslationController {
  sync: (state: TranslationSyncState) => void;
  dispose: () => void;
}

/**
 * Coordinates scan-gated, tab-gated, entity-signature-deduplicated, and debounced translation
 * runs with AbortController cancellation and page-change resets.
 */
export function createTranslationController(options: TranslationControllerOptions): TranslationController {
  const debounceMs = options.debounceMs ?? TRANSLATION_DEBOUNCE_MS;
  const translateFn =
    options.translate ??
    (async (text: string, provider: TranslationProvider, opts?: TranslationOptions) => {
      const { translateTextWithProtection } = await import("./translator");
      return translateTextWithProtection(text, provider, opts);
    });

  let disposed = false;
  let prevPageKey: string | null | undefined = undefined;
  let prevRawText = "";
  let prevWasActive = false;
  let prevEntitySignature = "";
  let prevProviderKey = "";
  let lastCompletedKey: string | null = null;
  let activePendingKey: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const cancelPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    activePendingKey = null;
  };

  const sync = (state: TranslationSyncState) => {
    if (disposed) return;

    const pageChanged = prevPageKey !== undefined && state.pageKey !== prevPageKey;
    prevPageKey = state.pageKey;

    if (pageChanged) {
      cancelPending();
      lastCompletedKey = null;
      prevWasActive = false;
      options.onReset(state.provider.id);
    }

    if (state.isScanning) {
      cancelPending();
      if (lastCompletedKey !== null) {
        lastCompletedKey = null;
        options.onReset(state.provider.id);
      }
      prevWasActive = false;
      prevRawText = state.rawText;
      prevEntitySignature = state.entitySignature;
      prevProviderKey = state.providerKey;
      return;
    }

    if (!state.rawText.trim()) {
      cancelPending();
      lastCompletedKey = null;
      prevWasActive = false;
      prevRawText = state.rawText;
      prevEntitySignature = state.entitySignature;
      prevProviderKey = state.providerKey;
      options.onReset(state.provider.id);
      return;
    }

    if (!needsTranslatedOutput(state.tab, state.textViewMode)) {
      const hadPending = timer !== null || activeController !== null;
      cancelPending();
      if (hadPending) {
        options.onCancelLoading?.();
      }
      prevWasActive = false;
      prevRawText = state.rawText;
      prevEntitySignature = state.entitySignature;
      prevProviderKey = state.providerKey;
      return;
    }

    const requestKey = `${state.pageKey ?? ""}\0${state.rawText}\0${state.entitySignature}\0${state.providerKey}`;

    if (requestKey === lastCompletedKey) {
      const hadPending = timer !== null || activeController !== null;
      cancelPending();
      if (hadPending) {
        options.onCancelLoading?.();
      }
      prevWasActive = true;
      prevRawText = state.rawText;
      prevEntitySignature = state.entitySignature;
      prevProviderKey = state.providerKey;
      return;
    }

    if (requestKey === activePendingKey) {
      prevWasActive = true;
      prevRawText = state.rawText;
      prevEntitySignature = state.entitySignature;
      prevProviderKey = state.providerKey;
      return;
    }

    const entityOrProviderChanged =
      prevEntitySignature !== state.entitySignature || prevProviderKey !== state.providerKey;
    const sameDocumentText = !pageChanged && prevRawText === state.rawText;
    const shouldDebounce = prevWasActive && sameDocumentText && entityOrProviderChanged && debounceMs > 0;

    prevWasActive = true;
    prevRawText = state.rawText;
    prevEntitySignature = state.entitySignature;
    prevProviderKey = state.providerKey;

    cancelPending();
    activePendingKey = requestKey;
    const controller = new AbortController();
    activeController = controller;
    options.onLoading();

    const execute = () => {
      timer = null;
      if (disposed || controller.signal.aborted || activeController !== controller) return;
      translateFn(state.rawText, state.provider, {
        entities: state.entities,
        signal: controller.signal,
      }).then((res) => {
        if (disposed || controller.signal.aborted || activeController !== controller) return;
        lastCompletedKey = requestKey;
        activePendingKey = null;
        activeController = null;
        options.onResult(res);
      });
    };

    if (shouldDebounce) {
      timer = setTimeout(execute, debounceMs);
    } else {
      execute();
    }
  };

  const dispose = () => {
    disposed = true;
    cancelPending();
  };

  return { sync, dispose };
}

/** Returns true only when the active output tab renders detected tables. */
export function needsTableTranslationOutput(tab: OutputTab): boolean {
  return tab !== "text";
}

/** Returns true when table translation should execute for the current UI/scan state. */
export function shouldRunTableTranslation(params: {
  tab: OutputTab;
  isScanning: boolean;
  tableCount: number;
}): boolean {
  return !params.isScanning && needsTableTranslationOutput(params.tab) && params.tableCount > 0;
}

/** Returns a stable cell coordinate key `"row:col"`. */
export function tableCellKey(row: number, col: number): string {
  return `${row}:${col}`;
}

/** Maps each column index to its row-0 header text, respecting header `colSpan`. */
export function buildTableHeaderMap(cells: readonly TableCellResult[]): Map<number, string> {
  const headerByCol = new Map<number, string>();
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.row === 0 && cell.text.trim()) {
      const span = Math.max(1, cell.colSpan || 1);
      const headerText = cell.text.trim();
      for (let c = cell.col; c < cell.col + span; c++) {
        headerByCol.set(c, headerText);
      }
    }
  }
  return headerByCol;
}

export interface TableTranslationProvenanceContext {
  /** Covers provider ID and external endpoint (and API key if configured). */
  providerKey: string;
  district?: string;
  entitySignature: string;
}

/**
 * Produces a deterministic provenance key for a single table cell covering provider ID /
 * external endpoint (`providerKey`), district, locked entity signature, column header, and Nepali cell text.
 */
export function computeTableCellProvenance(params: {
  providerKey: string;
  district?: string;
  entitySignature: string;
  header?: string;
  text: string;
}): string {
  return `${params.providerKey}\0${params.district ?? ""}\0${params.entitySignature}\0${params.header ?? ""}\0${params.text}`;
}

/**
 * Produces a deterministic page-level fingerprint for a page's detected tables and translation inputs.
 * Recorded during offline hydration so post-scan rendering skips duplicate offline translation.
 */
export function computeTablesTranslationFingerprint(params: {
  docId: string;
  pageNum: number;
  tables: readonly TableResult[];
  providerKey: string;
  district?: string;
  entitySignature: string;
}): string {
  if (!params.tables.length) return "";
  const tableSigs = params.tables.map((t, ti) => {
    const cells = t.cells && t.cells.length > 0 ? t.cells : ensureTableCells(t);
    return cells
      .map((c) => `${ti}:${c.row}:${c.col}:${c.colSpan || 1}:${c.text}:${c.englishOverridden ? 1 : 0}`)
      .join("|");
  });
  return `${params.docId}#${params.pageNum}#${params.providerKey}#${params.district ?? ""}#${params.entitySignature}#${tableSigs.join("||")}`;
}

/**
 * Returns the dirty cell keys affected by editing Nepali cell `(row, col)`:
 * - For body cells (`row > 0`), only `"row:col"`.
 * - For header cells (`row === 0`), `"0:col"` plus all non-overridden cells in `[col, col + colSpan)`.
 */
export function getDirtyCellKeysForEdit(table: TableResult, row: number, col: number): Set<string> {
  const dirty = new Set<string>([tableCellKey(row, col)]);
  if (row !== 0) return dirty;
  const cells = table.cells && table.cells.length > 0 ? table.cells : ensureTableCells(table);
  const editedHeader = cells.find((c) => c.row === 0 && c.col === col);
  const span = Math.max(1, editedHeader?.colSpan || 1);
  const colEnd = col + span;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c.row > 0 && !c.englishOverridden && c.col >= col && c.col < colEnd) {
      dirty.add(tableCellKey(c.row, c.col));
    }
  }
  return dirty;
}

/**
 * Collects per-table dirty cell coordinate keys (`"row:col"`) for every non-overridden cell
 * whose stored `translationProvenance` does not match the current translation context.
 */
export function collectDirtyTableCells(
  tables: readonly TableResult[],
  context: TableTranslationProvenanceContext
): Set<string>[] {
  return tables.map((tbl) => {
    const cells = tbl.cells && tbl.cells.length > 0 ? tbl.cells : ensureTableCells(tbl);
    const headerByCol = buildTableHeaderMap(cells);
    const dirty = new Set<string>();
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (cell.englishOverridden) continue;
      const expected = computeTableCellProvenance({
        providerKey: context.providerKey,
        district: context.district,
        entitySignature: context.entitySignature,
        header: cell.row > 0 ? headerByCol.get(cell.col) : undefined,
        text: cell.text,
      });
      if (cell.translationProvenance !== expected) {
        dirty.add(tableCellKey(cell.row, cell.col));
      }
    }
    return dirty;
  });
}

/**
 * Merges translated table cells back into the current page tables in O(C) time using a Map
 * keyed by `"row:col"`, preserving manual `englishOverridden` edits and skipping stale text mismatches.
 */
export function mergeTranslatedTables(
  currentTables: readonly TableResult[],
  translatedTables: readonly TableResult[],
  provenanceContext?: TableTranslationProvenanceContext
): { tables: TableResult[]; changed: boolean } {
  if (currentTables.length !== translatedTables.length) {
    return { tables: currentTables as TableResult[], changed: false };
  }
  let changed = false;
  const mergedTables = currentTables.map((curTbl, ti) => {
    const translatedTbl = translatedTables[ti];
    if (!translatedTbl) return curTbl;
    const translatedCells =
      translatedTbl.cells && translatedTbl.cells.length > 0
        ? translatedTbl.cells
        : ensureTableCells(translatedTbl);
    const translatedByKey = new Map<string, TableCellResult>();
    for (let i = 0; i < translatedCells.length; i++) {
      const tc = translatedCells[i];
      translatedByKey.set(tableCellKey(tc.row, tc.col), tc);
    }

    const curCells = ensureTableCells(curTbl);
    const headerByCol = provenanceContext ? buildTableHeaderMap(curCells) : null;
    let tableChanged = false;
    const nextCells = curCells.map((cell) => {
      if (cell.englishOverridden) return cell;
      const match = translatedByKey.get(tableCellKey(cell.row, cell.col));
      if (!match || match.text !== cell.text || match.english === undefined) {
        return cell;
      }
      const nextProvenance =
        provenanceContext && headerByCol
          ? computeTableCellProvenance({
              providerKey: provenanceContext.providerKey,
              district: provenanceContext.district,
              entitySignature: provenanceContext.entitySignature,
              header: cell.row > 0 ? headerByCol.get(cell.col) : undefined,
              text: cell.text,
            })
          : match.translationProvenance;
      if (
        match.english === cell.english &&
        (nextProvenance === undefined || nextProvenance === cell.translationProvenance)
      ) {
        return cell;
      }
      tableChanged = true;
      changed = true;
      return {
        ...cell,
        english: match.english,
        ...(nextProvenance !== undefined ? { translationProvenance: nextProvenance } : {}),
      };
    });
    return tableChanged ? rebuildTableDerived({ ...curTbl, cells: nextCells }) : curTbl;
  });

  return { tables: mergedTables, changed };
}

export interface TableTranslationSyncState {
  pageKey: string | null;
  tables: readonly TableResult[];
  tablesKey: string;
  cachedFingerprint?: string | null;
  tab: OutputTab;
  isScanning: boolean;
  district?: string;
  entities: readonly ProtectedEntity[];
  entitySignature: string;
  provider: TranslationProvider;
  providerKey: string;
}

export interface TableTranslationControllerOptions {
  debounceMs?: number;
  translateTables?: (
    tables: readonly TableResult[],
    provider: TranslationProvider,
    options?: TableTranslationOptions
  ) => Promise<TablesTranslationResult>;
  onResult: (
    result: TablesTranslationResult,
    meta: {
      pageKey: string | null;
      tablesKey: string;
      provenanceContext: TableTranslationProvenanceContext;
    }
  ) => void;
}

export interface TableTranslationController {
  sync: (state: TableTranslationSyncState) => void;
  dispose: () => void;
}

/**
 * Coordinates scan-gated, tab-gated, fingerprint-checked, dirty-cell-filtered, and debounced
 * table translation runs with AbortController cancellation and page-change resets.
 */
export function createTableTranslationController(
  options: TableTranslationControllerOptions
): TableTranslationController {
  const debounceMs = options.debounceMs ?? TRANSLATION_DEBOUNCE_MS;
  const translateTablesFn =
    options.translateTables ??
    (async (
      tables: readonly TableResult[],
      provider: TranslationProvider,
      opts?: TableTranslationOptions
    ) => {
      const { translateTables } = await import("./translator");
      return translateTables(tables, provider, opts);
    });

  let disposed = false;
  let prevPageKey: string | null | undefined = undefined;
  let prevWasActive = false;
  let lastCompletedKey: string | null = null;
  let activePendingKey: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const cancelPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    activePendingKey = null;
  };

  const sync = (state: TableTranslationSyncState) => {
    if (disposed) return;

    const pageChanged = prevPageKey !== undefined && state.pageKey !== prevPageKey;
    prevPageKey = state.pageKey;

    if (pageChanged) {
      cancelPending();
      lastCompletedKey = null;
      prevWasActive = false;
    }

    if (state.isScanning) {
      cancelPending();
      if (lastCompletedKey !== null) {
        lastCompletedKey = null;
      }
      prevWasActive = false;
      return;
    }

    if (!state.tables.length || !state.tablesKey) {
      cancelPending();
      lastCompletedKey = null;
      prevWasActive = false;
      return;
    }

    if (!needsTableTranslationOutput(state.tab)) {
      cancelPending();
      prevWasActive = false;
      return;
    }

    if (state.cachedFingerprint && state.cachedFingerprint === state.tablesKey) {
      cancelPending();
      lastCompletedKey = state.tablesKey;
      prevWasActive = true;
      return;
    }

    if (state.tablesKey === lastCompletedKey) {
      cancelPending();
      prevWasActive = true;
      return;
    }

    if (state.tablesKey === activePendingKey) {
      prevWasActive = true;
      return;
    }

    const provenanceContext: TableTranslationProvenanceContext = {
      providerKey: state.providerKey,
      district: state.district,
      entitySignature: state.entitySignature,
    };
    const dirtyCellsByTable = collectDirtyTableCells(state.tables, provenanceContext);
    let totalDirty = 0;
    for (let i = 0; i < dirtyCellsByTable.length; i++) {
      totalDirty += dirtyCellsByTable[i].size;
    }

    if (totalDirty === 0) {
      cancelPending();
      lastCompletedKey = state.tablesKey;
      prevWasActive = true;
      return;
    }

    const shouldDebounce = (!state.provider.isOffline || prevWasActive) && !pageChanged && debounceMs > 0;
    prevWasActive = true;

    cancelPending();
    activePendingKey = state.tablesKey;
    const controller = new AbortController();
    activeController = controller;

    const execute = () => {
      timer = null;
      if (disposed || controller.signal.aborted || activeController !== controller) return;
      translateTablesFn(state.tables, state.provider, {
        entities: state.entities,
        district: state.district,
        signal: controller.signal,
        dirtyCellsByTable,
      })
        .then((res) => {
          if (disposed || controller.signal.aborted || activeController !== controller) return;
          lastCompletedKey = state.tablesKey;
          activePendingKey = null;
          activeController = null;
          options.onResult(res, {
            pageKey: state.pageKey,
            tablesKey: state.tablesKey,
            provenanceContext,
          });
        })
        .catch(() => {
          if (activeController === controller) {
            activePendingKey = null;
            activeController = null;
          }
        });
    };

    if (shouldDebounce) {
      timer = setTimeout(execute, debounceMs);
    } else {
      execute();
    }
  };

  const dispose = () => {
    disposed = true;
    cancelPending();
  };

  return { sync, dispose };
}

export interface FrameLineBatcherOptions {
  onCommit: (lines: LineResult[]) => void;
  scheduleFrame?: (cb: () => void) => number;
  cancelFrame?: (handle: number) => void;
}

export interface FrameLineBatcher {
  push: (line: LineResult) => void;
  pushMany: (lines: readonly LineResult[]) => void;
  cancel: () => void;
}

/**
 * Coalesces streamed OCR line updates so at most one snapshot commit occurs per animation frame.
 */
export function createFrameLineBatcher(options: FrameLineBatcherOptions): FrameLineBatcher {
  const scheduleFrame =
    options.scheduleFrame ??
    ((cb: () => void) =>
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(cb)
        : (setTimeout(cb, 0) as unknown as number));
  const cancelFrame =
    options.cancelFrame ??
    ((handle: number) => {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(handle);
      } else {
        clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
      }
    });

  const buffer: LineResult[] = [];
  let frameHandle: number | null = null;

  const scheduleCommit = () => {
    if (frameHandle !== null) return;
    frameHandle = scheduleFrame(() => {
      frameHandle = null;
      options.onCommit([...buffer]);
    });
  };

  const push = (line: LineResult) => {
    buffer.push(line);
    scheduleCommit();
  };

  const pushMany = (lines: readonly LineResult[]) => {
    if (lines.length === 0) return;
    for (let i = 0; i < lines.length; i++) {
      buffer.push(lines[i]);
    }
    scheduleCommit();
  };

  const cancel = () => {
    if (frameHandle !== null) {
      cancelFrame(frameHandle);
      frameHandle = null;
    }
  };

  return { push, pushMany, cancel };
}
