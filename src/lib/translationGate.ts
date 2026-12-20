import type { LineResult } from "./ocrClient";
import {
  translateTextWithProtection,
  type ProtectedEntity,
  type TranslationOptions,
  type TranslationProvider,
  type TranslationResult,
} from "./translator";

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
  const translateFn = options.translate ?? translateTextWithProtection;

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
