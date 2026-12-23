/* Pluggable Asynchronous Translation Provider with Entity Locking.
   - Default provider is 100% offline, backed by the 753-level gazetteer and legal glossary.
   - Optional user-configured external providers translate free-form Nepali clauses while
     locking snapped districts, local levels, person names, B.S. dates, and NPR amounts
     behind placeholder tokens so structured entities remain verbatim.
   - External provider errors fall back cleanly to the offline glossary without data loss. */

import type { ExtractedField } from "./docParsers";
import {
  formatNepalAreaEnglish,
  formatNprAmount,
  isLikelyBsDate,
  neDigitsToAscii,
  scanBsDateSpans,
} from "./nepaliGazetteer";
import { translateTableTerm } from "./tableTerms";
import { translateLegalPhrase } from "./nepaliLegalGlossary";
import {
  ensureTableCells,
  rebuildTableDerived,
  resolveColumnHeaderContext,
  type TableCellResult,
  type TableResult,
} from "./table";

export type ProtectedEntityKind = "district" | "local_level" | "person" | "date" | "amount" | "other";

export interface ProtectedEntity {
  source: string;
  replacement: string;
  kind: ProtectedEntityKind;
}

export interface TranslationOptions {
  sourceLang?: string;
  targetLang?: string;
  entities?: readonly ProtectedEntity[];
  signal?: AbortSignal;
}

export interface TranslationResult {
  text: string;
  providerId: string;
  usedFallback: boolean;
  error?: string;
}

export interface TranslationProvider {
  readonly id: string;
  readonly name: string;
  readonly isOffline: boolean;
  translate(text: string, options?: TranslationOptions): Promise<string>;
}

interface LockedSpan {
  token: string;
  replacement: string;
}

const DEVA_CHAR_START = /^[\u0900-\u0963\u0966-\u097F]/;
const DEVA_CHAR_END = /[\u0900-\u0963\u0966-\u097F]$/;
const ASCII_WORD_START = /^[A-Za-z0-9_]/;
const ASCII_WORD_END = /[A-Za-z0-9_]$/;
const NEPALI_CASE_POSTPOSITIONS = ["द्वारा", "सम्म", "बाट", "लाई", "को", "का", "की", "मा", "ले"] as const;
const DATE_CLAUSE_BREAK_RE = /[,;|]|\s+\/\s+/g;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NEPALI_POSTPOSITION_PATTERN = NEPALI_CASE_POSTPOSITIONS.map(escapeRegExp).join("|");

function buildEntityBoundaryRegex(src: string): RegExp {
  const prefix = DEVA_CHAR_START.test(src)
    ? "(?<![\\u0900-\\u0963\\u0966-\\u097F])"
    : ASCII_WORD_START.test(src)
    ? "(?<![A-Za-z0-9_])"
    : "";
  const suffix = DEVA_CHAR_END.test(src)
    ? `(?=(?:${NEPALI_POSTPOSITION_PATTERN})?(?![\\u0900-\\u0963\\u0966-\\u097F]))`
    : ASCII_WORD_END.test(src)
    ? "(?![A-Za-z0-9_])"
    : "";
  return new RegExp(`${prefix}${escapeRegExp(src)}${suffix}`, "g");
}

/** Extracts the local clause around a date match on the same line for calendar disambiguation. */
function getDateLocalContext(text: string, matchIndex: number, matchLength: number): string {
  const lineStart = text.lastIndexOf("\n", matchIndex - 1) + 1;
  const rawLineEnd = text.indexOf("\n", matchIndex + matchLength);
  const lineEnd = rawLineEnd === -1 ? text.length : rawLineEnd;

  const before = text.slice(lineStart, matchIndex);
  let lastClauseBreakEnd = -1;
  DATE_CLAUSE_BREAK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DATE_CLAUSE_BREAK_RE.exec(before)) !== null) {
    lastClauseBreakEnd = match.index + match[0].length;
  }
  const prefix = lastClauseBreakEnd >= 0 ? before.slice(lastClauseBreakEnd) : before.slice(-40);

  const after = text.slice(matchIndex + matchLength, lineEnd);
  const nextClauseBreak = after.search(/[,;|]|\s+\/\s+/);
  const suffix = (nextClauseBreak >= 0 ? after.slice(0, nextClauseBreak) : after).slice(0, 20);

  return `${prefix} ${suffix}`.trim();
}

/** Validates that a user-configured external translation endpoint is a complete http(s) URL. */
import { collectEntitiesFromFields, isValidHttpUrl } from "./translationGate";
export { collectEntitiesFromFields, isValidHttpUrl };

/**
 * Automatically detects B.S. dates and NPR amounts in free-form text and combines them
 * with caller-supplied snapped entities, replacing each occurrence with a stable placeholder token.
 */
export function protectEntities(
  input: string,
  entities: readonly ProtectedEntity[] = []
): { maskedText: string; spans: LockedSpan[] } {
  const spans: LockedSpan[] = [];
  let maskedText = input;

  const lockValue = (replacement: string): string => {
    const token = `__ENT_${spans.length}__`;
    spans.push({ token, replacement });
    return token;
  };

  // 1. Lock caller-supplied snapped entities (longest source first to prevent partial overlap).
  const sortedEntities = [...entities]
    .filter((e) => e.source && e.source.trim().length >= 2 && e.replacement && e.replacement.trim().length > 0)
    .sort((a, b) => b.source.length - a.source.length);

  for (const ent of sortedEntities) {
    const src = ent.source.trim();
    if (!maskedText.includes(src)) continue;
    const pattern = buildEntityBoundaryRegex(src);
    if (!pattern.test(maskedText)) continue;
    pattern.lastIndex = 0;
    const token = lockValue(ent.replacement.trim());
    maskedText = maskedText.replace(pattern, () => token);
  }

  // 2. Lock inline B.S. dates (YYYY-MM-DD, DD-MM-YYYY, named Nepali dates) while preserving Gregorian A.D. dates.
  const dateSpans = scanBsDateSpans(maskedText);
  if (dateSpans.length > 0) {
    let cursor = 0;
    let nextText = "";
    for (const span of dateSpans) {
      nextText += maskedText.slice(cursor, span.start);
      const localContext = getDateLocalContext(maskedText, span.start, span.end - span.start);
      if (isLikelyBsDate(span.raw, localContext)) {
        nextText += lockValue(span.formatted);
      } else {
        nextText += span.raw;
      }
      cursor = span.end;
    }
    nextText += maskedText.slice(cursor);
    maskedText = nextText;
  }

  // 3. Lock inline NPR amounts (e.g. "रु. ४,८५०", "रू ४८५०/-", "NPR 4,850").
  maskedText = maskedText.replace(
    /(?:रु\.?|रू\.?|NPR)\s*[०-९0-9][०-९0-9,]*(?:\.[०-९0-9]{1,2})?(?:\/-)?/gi,
    (match) => {
      const numPart = neDigitsToAscii(match)
        .replace(/^(?:रु\.?|रू\.?|NPR)\s*/i, "")
        .replace(/\/-$/, "")
        .trim();
      return lockValue(`NPR ${numPart}`);
    }
  );

  return { maskedText, spans };
}

/** Restores placeholder tokens back to their verbatim canonical English entities. */
export function restoreEntities(translatedText: string, spans: readonly LockedSpan[]): string {
  let out = translatedText;
  for (let i = spans.length - 1; i >= 0; i--) {
    const { replacement } = spans[i];
    // Tolerate case or spacing alterations introduced by neural translators (e.g. "__ent_0__" or "__ ENT_0 __").
    const flexiblePattern = new RegExp(`__\\s*ENT_\\s*${i}\\s*__`, "gi");
    out = out.replace(flexiblePattern, () => replacement);
  }
  return out;
}


/** Default 100% offline translator backed by the legal glossary and 753-level gazetteer. */
export class OfflineGlossaryTranslator implements TranslationProvider {
  readonly id = "offline-glossary";
  readonly name = "Offline Legal Glossary & Gazetteer";
  readonly isOffline = true;

  async translate(text: string, options?: TranslationOptions): Promise<string> {
    if (!text || !text.trim()) return "";
    const lines = text.split("\n");
    const translatedLines = lines.map((line) => {
      if (!line.trim()) return "";
      const { maskedText, spans } = protectEntities(line, options?.entities);
      const translated = translateLegalPhrase(maskedText);
      return restoreEntities(translated, spans);
    });
    return translatedLines.join("\n");
  }
}

export const defaultOfflineTranslator = new OfflineGlossaryTranslator();

export const DEFAULT_HTTP_TRANSLATION_TIMEOUT_MS = 15_000;

export interface HttpTranslatorConfig {
  endpointUrl: string;
  apiKey?: string;
  name?: string;
  timeoutMs?: number;
}

/**
 * Creates an optional user-configured HTTP translation provider (e.g. LibreTranslate-compatible endpoint).
 * Strictly opt-in: never invoked unless explicitly configured and enabled by the user.
 */
export function createHttpTranslationProvider(config: HttpTranslatorConfig): TranslationProvider {
  const endpoint = config.endpointUrl.trim();
  const timeoutMs = config.timeoutMs ?? DEFAULT_HTTP_TRANSLATION_TIMEOUT_MS;
  return {
    id: "custom-http",
    name: config.name?.trim() || "Custom Translation Endpoint",
    isOffline: false,
    async translate(text: string, options?: TranslationOptions): Promise<string> {
      if (!isValidHttpUrl(endpoint)) {
        throw new Error("Translation endpoint URL must be a valid http(s) URL.");
      }
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (config.apiKey?.trim()) {
        headers.Authorization = `Bearer ${config.apiKey.trim()}`;
      }

      const callerSignal = options?.signal;
      if (callerSignal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const requestController = new AbortController();
      let timedOut = false;
      let timerId: ReturnType<typeof setTimeout> | null = null;

      const onCallerAbort = () => {
        requestController.abort(callerSignal?.reason);
      };
      callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

      const timeoutPromise =
        timeoutMs > 0 && Number.isFinite(timeoutMs)
          ? new Promise<never>((_, reject) => {
              timerId = setTimeout(() => {
                timedOut = true;
                const timeoutErr = new Error(`Translation request timed out after ${timeoutMs}ms`);
                requestController.abort(timeoutErr);
                reject(timeoutErr);
              }, timeoutMs);
            })
          : null;

      const fetchAndParse = (async () => {
        const res = await fetch(endpoint, {
          method: "POST",
          headers,
          signal: requestController.signal,
          body: JSON.stringify({
            q: text,
            text,
            source: options?.sourceLang || "ne",
            target: options?.targetLang || "en",
            format: "text",
            ...(config.apiKey?.trim() ? { api_key: config.apiKey.trim() } : {}),
          }),
        });
        if (!res.ok) {
          throw new Error(`Translation provider returned HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          translatedText?: string;
          translation?: string;
          text?: string;
        };
        const out = data.translatedText ?? data.translation ?? data.text;
        if (typeof out !== "string" || !out.trim()) {
          throw new Error("Translation provider returned an empty response.");
        }
        return out;
      })();

      if (timeoutPromise) {
        // Prevent unhandled rejection if fetch rejects after timeout wins the race.
        fetchAndParse.catch(() => {});
      }

      try {
        return timeoutPromise ? await Promise.race([fetchAndParse, timeoutPromise]) : await fetchAndParse;
      } catch (err: unknown) {
        if (timedOut && !callerSignal?.aborted) {
          throw new Error(`Translation request timed out after ${timeoutMs}ms`);
        }
        throw err;
      } finally {
        if (timerId !== null) clearTimeout(timerId);
        callerSignal?.removeEventListener("abort", onCallerAbort);
      }
    },
  };
}

/**
 * Translates free-form Nepali text through the given `TranslationProvider` while protecting
 * snapped entities (districts, local levels, person names, B.S. dates, NPR amounts) with
 * placeholder tokens. Falls back cleanly to `OfflineGlossaryTranslator` if the provider fails.
 */
export async function translateTextWithProtection(
  text: string,
  provider: TranslationProvider = defaultOfflineTranslator,
  options?: TranslationOptions
): Promise<TranslationResult> {
  if (!text || !text.trim()) {
    return { text: "", providerId: provider.id, usedFallback: false };
  }

  if (provider.isOffline) {
    const out = await provider.translate(text, options);
    return { text: out, providerId: provider.id, usedFallback: false };
  }

  const { maskedText, spans } = protectEntities(text, options?.entities);
  try {
    const rawTranslated = await provider.translate(maskedText, options);
    if (!rawTranslated || !rawTranslated.trim()) {
      throw new Error("Empty translation returned by provider.");
    }
    const restored = restoreEntities(rawTranslated, spans);
    return {
      text: restored,
      providerId: provider.id,
      usedFallback: false,
    };
  } catch (err: unknown) {
    if (options?.signal?.aborted) {
      return {
        text: "",
        providerId: provider.id,
        usedFallback: false,
        error: "Aborted",
      };
    }
    const fallbackText = await defaultOfflineTranslator.translate(text, options);
    return {
      text: fallbackText,
      providerId: defaultOfflineTranslator.id,
      usedFallback: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export type DirtyCellFilter = ReadonlySet<string> | ((cell: TableCellResult) => boolean);

export interface TableTranslationOptions extends TranslationOptions {
  /** Known district (Nepali or English) used to disambiguate 3-part Nepal land area tuples. */
  district?: string;
  /**
   * Optional set of dirty cell keys (`"${row}:${col}"`) or predicate for `translateTable`.
   * When provided, only matching non-overridden cells are translated and clean cells preserve their existing English values.
   */
  dirtyCells?: DirtyCellFilter;
  /**
   * Optional per-table dirty cell filters (indexed by table index) for `translateTables`.
   * Tables with an empty dirty set are skipped without rebuilding or invoking the provider.
   */
  dirtyCellsByTable?: ReadonlyArray<DirtyCellFilter | undefined>;
}

export interface TableTranslationResult {
  table: TableResult;
  providerId: string;
  usedFallback: boolean;
  error?: string;
}

export interface TablesTranslationResult {
  tables: TableResult[];
  providerId: string;
  usedFallback: boolean;
  error?: string;
}

const EXPLICIT_AREA_CELL_RE =
  /रोपनी|आना|पैसा|दाम|बिघा|विघा|कट्ठा|कठ्ठा|धुर|वर्ग\s*मि(?:टर|\.)?|व\.?\s*मि\.?|ropani|aana|bigha|kattha|dhur|sq\.?\s*m/i;
const AREA_HEADER_RE = /क्षेत्रफल|area|रोपनी|बिघा|विघा|ropani|bigha/i;
const FOUR_PART_AREA_CELL_RE =
  /^[०-९0-9]+\s*[-/.]\s*[०-९0-9]+\s*[-/.]\s*[०-९0-9]+\s*[-/.]\s*[०-९0-9]+$/;
const THREE_PART_AREA_CELL_RE =
  /^[०-९0-9]+\s*[-/.]\s*[०-९0-9]+\s*[-/.]\s*[०-९0-9]+$/;
const NPR_AMOUNT_CELL_RE =
  /^(?:रुपैयाँ|रुपैया|रु\.?|रू\.?|NRs\.?|Rs\.?|NPR\.?)\s*[०-९0-9][०-९0-9,]*(?:\.[०-९0-9]{1,2})?(?:\/-)?$/i;
const DEVANAGARI_LETTER_RE = /[\u0900-\u0963\u0970-\u097F]/;

function isValidRopaniTuple(trimmed: string): boolean {
  const parts = neDigitsToAscii(trimmed).split(/\s*[-/.]\s*/);
  if (parts.length !== 4) return false;
  const [ropani, aana, paisa, dam] = parts.map((p) => parseInt(p, 10));
  if (
    !Number.isFinite(ropani) ||
    !Number.isFinite(aana) ||
    !Number.isFinite(paisa) ||
    !Number.isFinite(dam)
  ) {
    return false;
  }
  // Reject 4-digit years in the first segment (e.g. "2081-09-15-0421", "2081-02-01-03").
  if (parts[0].length === 4 && ropani >= 1900 && ropani <= 2100) {
    return false;
  }
  // Ropani sub-unit bounds: 1 Ropani = 16 Aana, 1 Aana = 4 Paisa, 1 Paisa = 4 Dam.
  return aana < 16 && paisa < 4 && dam < 4;
}

function tryNormalizeDeterministicCell(
  trimmed: string,
  context?: { district?: string; header?: string }
): string | null {
  if (!trimmed) return "";

  // 1. Standalone B.S. date (YYYY-MM-DD, DD-MM-YYYY, or named Nepali date) -> B.S. (A.D.)
  const dateSpans = scanBsDateSpans(trimmed);
  if (
    dateSpans.length === 1 &&
    dateSpans[0].start === 0 &&
    dateSpans[0].end === trimmed.length &&
    isLikelyBsDate(trimmed, context?.header)
  ) {
    return dateSpans[0].formatted;
  }

  // 2. Land area (explicit unit keywords, guarded 4-part Ropani tuple, or 3-part tuple under Area header)
  const hasHeader = Boolean(context?.header && context.header.trim().length > 0);
  const isAreaHeader = Boolean(context?.header && AREA_HEADER_RE.test(context.header));
  const isFourPartArea =
    FOUR_PART_AREA_CELL_RE.test(trimmed) &&
    (isAreaHeader || (!hasHeader && isValidRopaniTuple(trimmed)));
  if (
    EXPLICIT_AREA_CELL_RE.test(trimmed) ||
    isFourPartArea ||
    (isAreaHeader && THREE_PART_AREA_CELL_RE.test(trimmed))
  ) {
    const formatted = formatNepalAreaEnglish(trimmed, context?.district ? { district: context.district } : undefined);
    if (formatted) {
      return formatted;
    }
  }

  // 3. Explicit NPR amount
  if (NPR_AMOUNT_CELL_RE.test(trimmed)) {
    const formatted = formatNprAmount(trimmed);
    if (formatted) {
      return formatted;
    }
  }

  // 4. Pure numeric / code / punctuation cell without Devanagari letters (e.g. plot no, sheet no, fiscal year, amount)
  if (!DEVANAGARI_LETTER_RE.test(trimmed)) {
    return neDigitsToAscii(trimmed);
  }

  return null;
}

/**
 * Synchronously translates/normalizes a single table cell offline using domain normalizers
 * (B.S. dates, Nepal land areas, NPR amounts, Nepali digits) and the deterministic legal glossary.
 */
export function normalizeTableCellOffline(
  text: string,
  context?: { district?: string; header?: string; entities?: readonly ProtectedEntity[] }
): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const deterministic = tryNormalizeDeterministicCell(trimmed, context);
  if (deterministic !== null) return deterministic;
  const term = translateTableTerm(trimmed);
  if (term !== null) return term;
  const { maskedText, spans } = protectEntities(trimmed, context?.entities);
  return restoreEntities(translateLegalPhrase(maskedText), spans);
}

const TABLE_CELL_BATCH_DELIMITER = "\n___CELL_BREAK___\n";
const TABLE_CELL_BATCH_SPLIT_RE = /\s*___\s*CELL_BREAK\s*___\s*/i;

function isEmptyDirtyFilter(filter: DirtyCellFilter | undefined): boolean {
  return filter !== undefined && typeof filter !== "function" && filter.size === 0;
}

function matchesDirtyFilter(cell: TableCellResult, filter: DirtyCellFilter | undefined): boolean {
  if (filter === undefined) return true;
  if (typeof filter === "function") return filter(cell);
  return filter.has(`${cell.row}:${cell.col}`);
}

/**
 * Translates non-overridden cells of a single detected table (or only the subset matching `options.dirtyCells`).
 * - Preserves `englishOverridden` manual edits verbatim.
 * - Preserves existing English values for all clean cells when `options.dirtyCells` is provided.
 * - Applies domain normalizers for Nepali digits, B.S. dates, NPR amounts, and Nepal land areas.
 * - Batches free-form Nepali cells into a single delimited request per table for external HTTP providers.
 */
export async function translateTable(
  table: TableResult,
  provider: TranslationProvider = defaultOfflineTranslator,
  options?: TableTranslationOptions
): Promise<TableTranslationResult> {
  const dirtyFilter = options?.dirtyCells;
  if (isEmptyDirtyFilter(dirtyFilter)) {
    return {
      table,
      providerId: provider.id,
      usedFallback: false,
    };
  }

  const cells = ensureTableCells(table);

  const nextCells = cells.map((cell) => ({ ...cell }));
  const pendingIndices: number[] = [];
  const pendingTexts: string[] = [];
  let touchedAnyCell = false;

  for (let i = 0; i < nextCells.length; i++) {
    const cell = nextCells[i];
    if (cell.englishOverridden) continue;
    if (!matchesDirtyFilter(cell, dirtyFilter)) continue;
    touchedAnyCell = true;
    const trimmed = cell.text.trim();
    if (!trimmed) {
      cell.english = "";
      continue;
    }
    const header = resolveColumnHeaderContext(cells, cell.row, cell.col);
    const deterministic = tryNormalizeDeterministicCell(trimmed, {
      district: options?.district,
      header,
    });
    if (deterministic !== null) {
      cell.english = deterministic;
      continue;
    }
    pendingIndices.push(i);
    pendingTexts.push(trimmed);
  }

  if (dirtyFilter !== undefined && !touchedAnyCell) {
    return {
      table,
      providerId: provider.id,
      usedFallback: false,
    };
  }

  let providerId = provider.id;
  let usedFallback = false;
  let error: string | undefined;

  const translateCellsOffline = () => {
    for (let k = 0; k < pendingIndices.length; k++) {
      const cell = nextCells[pendingIndices[k]];
      cell.english = normalizeTableCellOffline(pendingTexts[k], {
        district: options?.district,
        header: resolveColumnHeaderContext(cells, cell.row, cell.col),
        entities: options?.entities,
      });
    }
  };

  if (pendingTexts.length > 0) {
    if (provider.isOffline) {
      translateCellsOffline();
    } else {
      const batchedInput = pendingTexts.join(TABLE_CELL_BATCH_DELIMITER);
      const res = await translateTextWithProtection(batchedInput, provider, options);
      if (options?.signal?.aborted) {
        return {
          table,
          providerId: res.providerId,
          usedFallback: false,
          error: "Aborted",
        };
      }
      providerId = res.providerId;
      usedFallback = res.usedFallback;
      error = res.error;
      const parts = res.text.split(TABLE_CELL_BATCH_SPLIT_RE);
      if (res.usedFallback) {
        translateCellsOffline();
      } else if (parts.length === pendingIndices.length) {
        for (let k = 0; k < pendingIndices.length; k++) {
          nextCells[pendingIndices[k]].english = parts[k].trim();
        }
      } else {
        // Provider altered delimiter count: fall back cleanly to offline per-cell translation
        usedFallback = true;
        providerId = defaultOfflineTranslator.id;
        error = error || "External translator altered batched cell delimiters.";
        translateCellsOffline();
      }
    }
  }

  return {
    table: rebuildTableDerived({ ...table, cells: nextCells }),
    providerId,
    usedFallback,
    ...(error ? { error } : {}),
  };
}

/** Translates an array of detected tables, sending at most one batched request per table to external providers. */
export async function translateTables(
  tables: readonly TableResult[],
  provider: TranslationProvider = defaultOfflineTranslator,
  options?: TableTranslationOptions
): Promise<TablesTranslationResult> {
  if (!tables.length) {
    return { tables: [], providerId: provider.id, usedFallback: false };
  }
  const results = await Promise.all(
    tables.map((tbl, ti) => {
      const tableDirty = options?.dirtyCellsByTable ? options.dirtyCellsByTable[ti] : options?.dirtyCells;
      if (isEmptyDirtyFilter(tableDirty)) {
        return Promise.resolve<TableTranslationResult>({
          table: tbl,
          providerId: provider.id,
          usedFallback: false,
        });
      }
      const tableOpts: TableTranslationOptions | undefined = options
        ? { ...options, dirtyCells: tableDirty }
        : undefined;
      return translateTable(tbl, provider, tableOpts);
    })
  );
  const usedFallback = results.some((r) => r.usedFallback);
  const firstError = results.find((r) => r.error)?.error;
  return {
    tables: results.map((r) => r.table),
    providerId: usedFallback ? defaultOfflineTranslator.id : provider.id,
    usedFallback,
    ...(firstError ? { error: firstError } : {}),
  };
}
