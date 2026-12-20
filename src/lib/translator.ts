/* Pluggable Asynchronous Translation Provider with Entity Locking.
   - Default provider is 100% offline, backed by the 753-level gazetteer and legal glossary.
   - Optional user-configured external providers translate free-form Nepali clauses while
     locking snapped districts, local levels, person names, B.S. dates, and NPR amounts
     behind placeholder tokens so structured entities remain verbatim.
   - External provider errors fall back cleanly to the offline glossary without data loss. */

import type { ExtractedField } from "./docParsers";
import { bsToAd, neDigitsToAscii } from "./nepaliGazetteer";
import { translateLegalPhrase } from "./nepaliLegalGlossary";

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
    const token = lockValue(ent.replacement.trim());
    maskedText = maskedText.split(src).join(token);
  }

  // 2. Lock inline B.S. dates (e.g. "२०८१-०९-१५" or "2081/09/15") if not already locked.
  maskedText = maskedText.replace(
    /(?:२०|१९|20|19)[०-९0-9]{2}[-/.][०-९0-9]{1,2}[-/.][०-९0-9]{1,2}/g,
    (match) => {
      const ad = bsToAd(match);
      const formatted = ad ? `${neDigitsToAscii(match)} B.S. (${ad})` : neDigitsToAscii(match);
      return lockValue(formatted);
    }
  );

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
    out = out.replace(flexiblePattern, replacement);
  }
  return out;
}

/** Collects snapped districts, local levels, person names, dates, and NPR amounts from extracted fields. */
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

export interface HttpTranslatorConfig {
  endpointUrl: string;
  apiKey?: string;
  name?: string;
}

/**
 * Creates an optional user-configured HTTP translation provider (e.g. LibreTranslate-compatible endpoint).
 * Strictly opt-in: never invoked unless explicitly configured and enabled by the user.
 */
export function createHttpTranslationProvider(config: HttpTranslatorConfig): TranslationProvider {
  const endpoint = config.endpointUrl.trim();
  return {
    id: "custom-http",
    name: config.name?.trim() || "Custom Translation Endpoint",
    isOffline: false,
    async translate(text: string, options?: TranslationOptions): Promise<string> {
      if (!endpoint) throw new Error("Translation endpoint URL is empty.");
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (config.apiKey?.trim()) {
        headers.Authorization = `Bearer ${config.apiKey.trim()}`;
      }
      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        signal: options?.signal,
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
    const fallbackText = await defaultOfflineTranslator.translate(text, options);
    return {
      text: fallbackText,
      providerId: defaultOfflineTranslator.id,
      usedFallback: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
