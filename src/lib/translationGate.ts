import type { ExtractedField } from "./docMeta";
import type { LineResult, TableResult } from "./ocrClient";
import { ensureTableCells, stripMarkdownTables } from "./table";
import type {
  ProtectedEntity,
  ProtectedEntityKind,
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

/**
 * Extracts canonical prose text for translation and fingerprinting so batch scans,
 * active page views, and multi-page exports never send raw Markdown pipe tables to prose translation.
 */
export function extractCanonicalProseText(page: {
  proseText?: string;
  plainText: string;
  tables: readonly unknown[];
}): string {
  const base = page.proseText !== undefined ? page.proseText : page.plainText;
  return page.tables.length > 0 ? stripMarkdownTables(base) : base;
}

/**
 * Computes the in-memory cache fingerprint for a page's prose translation.
 * Accepts the full `activeProviderKey` (including endpoint/API key for external HTTP providers)
 * so credential fixes invalidate stale fallback results.
 */
export function computeTranslationFingerprint(
  proseText: string,
  fields: readonly ExtractedField[],
  providerKey: string
): string {
  const entities = collectEntitiesFromFields(fields)
    .map((e) => `${e.kind}:${e.source}=>${e.replacement}`)
    .join("|");
  return `${providerKey}::${proseText}::${entities}`;
}

/**
 * Computes the in-memory cache key for a page's table translations, incorporating
 * `activeProviderKey` (including external endpoint and API key), district context, and cell state.
 */
export function computeTablesTranslationKey(
  tables: readonly TableResult[],
  fields: readonly ExtractedField[],
  providerKey: string
): string {
  if (!tables.length) return "";
  const distField = fields.find((f) => f.key === "district");
  const district = distField?.english?.trim() || distField?.nepali?.trim() || "";
  const cellSig = tables
    .map((t, ti) =>
      ensureTableCells(t)
        .map((c) => `${ti}:${c.row}:${c.col}:${c.text}:${c.englishOverridden ? 1 : 0}`)
        .join("|")
    )
    .join("||");
  return `${providerKey}#${district}#${cellSig}`;
}

export interface TranslationSyncState {
  pageKey: string | null;
  fingerprint?: string | null;
  isCached?: boolean;
  rawText: string;
  tab: OutputTab;
  textViewMode: TextViewMode;
  isScanning: boolean;
  entities: readonly ProtectedEntity[];
  entitySignature: string;
  provider: TranslationProvider;
  providerKey: string;
}

export interface TranslationResultTarget {
  pageKey: string | null;
  fingerprint: string | null;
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
  onResult: (result: TranslationResult, target: TranslationResultTarget) => void;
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

    if (state.isCached && !state.isScanning) {
      const hadPending = timer !== null || activeController !== null;
      cancelPending();
      if (hadPending && !pageChanged) {
        options.onCancelLoading?.();
      }
      lastCompletedKey = `${state.pageKey ?? ""}\0${state.rawText}\0${state.entitySignature}\0${state.providerKey}`;
      prevWasActive = needsTranslatedOutput(state.tab, state.textViewMode);
      prevRawText = state.rawText;
      prevEntitySignature = state.entitySignature;
      prevProviderKey = state.providerKey;
      return;
    }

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
    const target: TranslationResultTarget = {
      pageKey: state.pageKey,
      fingerprint: state.fingerprint ?? null,
    };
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
        options.onResult(res, target);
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
