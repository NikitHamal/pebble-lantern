/* Shared Field Normalization Module
   Single source of truth for normalizing Nepali field values into canonical Nepali + English
   across initial document parsing (docParsers.ts), OCR line-to-field assignment (App.tsx),
   and manual field edits (FieldEditor.tsx). */

import type { ExtractedField } from "./docParsers";
import {
  bsToAd,
  formatBsDateWithAd,
  formatNepalAreasEnglish,
  formatNprAmount,
  isLikelyBsDate,
  neDigitsToAscii,
  nprToWords,
  parseBsDate,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  transliterateDeva,
} from "./nepaliGazetteer";
import { applyLegalGlossaryOnly, translateLegalPhrase } from "./nepaliLegalGlossary";

export interface FieldNormalizationContext {
  /** Known district (Nepali or English) used to disambiguate identically named local levels. */
  district?: string;
}

export interface NormalizedFieldResult {
  patch: {
    nepali: string;
    english: string;
    snapped: boolean;
    badge?: string;
  };
  derivedPatches?: Record<string, Partial<ExtractedField>>;
}

const PERSON_NAME_KEYS = new Set([
  "fullName",
  "fatherName",
  "motherName",
  "spouseName",
  "issuingOfficer",
  "ownerName",
  "taxpayerName",
  "applicantName",
]);

const DATE_KEYS = new Set(["dateOfBirth", "issueDate", "paymentDate"]);

const CODE_KEYS = new Set([
  "citizenshipNo",
  "fatherCitizenshipNo",
  "sheetNo",
  "kittaNo",
  "receiptNo",
  "refNo",
  "dispatchNo",
]);

const DIGITS_ONLY_KEYS = new Set(["wardNo", "birthWardNo", "panNo"]);

const OFFICE_PHRASE_PATTERN = /आन्तरिक\s*राजस्व\s*कार्यालय|करदाता\s*सेवा\s*कार्यालय|जिल्ला\s*प्रशासन\s*का(?:र्?या?|या?र्?)लय|मालपोत\s*कार्यालय/;

/**
 * Converts a Nepali administrative, legal, or general string into clean English
 * using the deterministic legal glossary + administrative abbreviation rules
 * before falling back to phonetic transliteration for unknown proper nouns.
 */
export function toCleanEnglish(val: string): string {
  return translateLegalPhrase(val);
}

function normalizeOfficeWithPlace(val: string, districtHint?: string): { english: string; snapped: boolean } {
  const daoMatch = val.match(/^(.*जिल्ला\s*प्रशासन\s*का(?:र्?या?|या?र्?)लय)\s*[,:\-·]?\s*(.*)$/);
  if (daoMatch) {
    const place = daoMatch[2].trim();
    if (!place) return { english: "District Administration Office", snapped: false };
    const ds = snapDistrict(place);
    return {
      english: `District Administration Office, ${ds.english || toCleanEnglish(place)}`,
      snapped: ds.snapped,
    };
  }

  const lroMatch = val.match(/^(.*मालपोत\s*कार्यालय)\s*[,:\-·]?\s*(.*)$/);
  if (lroMatch) {
    const place = lroMatch[2].trim();
    if (!place) return { english: "Land Revenue Office", snapped: false };
    const ds = snapDistrict(place);
    return {
      english: `Land Revenue Office, ${ds.english || toCleanEnglish(place)}`,
      snapped: ds.snapped,
    };
  }

  const iroMatch = val.match(/^(.*आन्तरिक\s*राजस्व\s*कार्यालय)\s*[,:\-·]?\s*(.*)$/);
  if (iroMatch) {
    const branch = iroMatch[2].trim();
    if (!branch) return { english: "Inland Revenue Office", snapped: false };
    const glossaryMatched = applyLegalGlossaryOnly(branch).matchedCount > 0;
    const translated = toCleanEnglish(branch);
    const munSnap = snapMunicipality(branch, districtHint);
    const branchEn = munSnap.meta ? munSnap.english : translated;
    return {
      english: `Inland Revenue Office, ${branchEn}`,
      snapped: munSnap.snapped || glossaryMatched,
    };
  }

  const tsoMatch = val.match(/^(.*करदाता\s*सेवा\s*कार्यालय)\s*[,:\-·]?\s*(.*)$/);
  if (tsoMatch) {
    const branch = tsoMatch[2].trim();
    if (!branch) return { english: "Taxpayer Service Office", snapped: false };
    const glossaryMatched = applyLegalGlossaryOnly(branch).matchedCount > 0;
    const translated = toCleanEnglish(branch);
    const munSnap = snapMunicipality(branch, districtHint);
    const branchEn = munSnap.meta ? munSnap.english : translated;
    return {
      english: `Taxpayer Service Office, ${branchEn}`,
      snapped: munSnap.snapped || glossaryMatched,
    };
  }

  return { english: toCleanEnglish(val), snapped: false };
}

/**
 * Normalizes a raw Nepali/OCR field value for a given field key and optional context.
 * Guaranteed to produce identical `nepali`, `english`, `snapped`, `badge`, and derived
 * `amountWords` patches regardless of whether invoked from parsing, line assignment, or manual editing.
 */
export function normalizeFieldValue(
  fieldKey: string,
  rawText: string,
  context?: FieldNormalizationContext
): NormalizedFieldResult {
  const val = rawText.trim();
  const patch: NormalizedFieldResult["patch"] = {
    nepali: val,
    english: "",
    snapped: false,
    badge: undefined,
  };

  if (!val) {
    if (fieldKey === "totalPaid") {
      return {
        patch,
        derivedPatches: { amountWords: { english: "", badge: undefined } },
      };
    }
    return { patch };
  }

  if (fieldKey === "district" || fieldKey === "birthDistrict") {
    const s = snapDistrict(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english || toCleanEnglish(val);
    patch.snapped = s.snapped;
    patch.badge = s.meta;
    return { patch };
  }

  if (fieldKey === "municipality" || fieldKey === "birthMunicipality") {
    if (OFFICE_PHRASE_PATTERN.test(val)) {
      const officeRes = normalizeOfficeWithPlace(val, context?.district);
      patch.nepali = val;
      patch.english = officeRes.english;
      patch.snapped = officeRes.snapped;
      return { patch };
    }
    const s = snapMunicipality(val, context?.district);
    patch.nepali = s.nepali || val;
    patch.english = s.english || toCleanEnglish(val);
    patch.snapped = s.snapped;
    patch.badge = s.meta;
    return { patch };
  }

  if (PERSON_NAME_KEYS.has(fieldKey)) {
    if (/^x+$/i.test(val)) {
      patch.nepali = val;
      patch.english = "N/A";
      patch.snapped = false;
      return { patch };
    }
    const s = snapPersonName(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english || toCleanEnglish(val);
    patch.snapped = s.snapped;
    return { patch };
  }

  if (DATE_KEYS.has(fieldKey)) {
    const parsed = isLikelyBsDate(val) ? parseBsDate(val) : null;
    const ad = parsed ? bsToAd(val) : "";
    if (parsed || ad) {
      patch.english = formatBsDateWithAd(val, ad);
      patch.badge = ad ? "B.S. → A.D." : undefined;
    } else {
      patch.english = toCleanEnglish(val);
      patch.badge = undefined;
    }
    return { patch };
  }

  if (fieldKey === "area") {
    const formatted = formatNepalAreasEnglish(val, context?.district ? { district: context.district } : undefined);
    patch.english = formatted || toCleanEnglish(val);
    patch.badge = formatted ? "Area Converted" : undefined;
    return { patch };
  }

  if (fieldKey === "totalPaid") {
    patch.english = formatNprAmount(val);
    const words = nprToWords(val);
    return {
      patch,
      derivedPatches: {
        amountWords: {
          english: words,
          badge: words ? "Auto-Words" : undefined,
        },
      },
    };
  }

  if (fieldKey === "taxableIncome" || fieldKey === "taxPaid") {
    patch.english = formatNprAmount(val);
    return { patch };
  }

  if (fieldKey === "fiscalYear") {
    patch.english = neDigitsToAscii(val).replace(/\./g, "/");
    return { patch };
  }

  if (DIGITS_ONLY_KEYS.has(fieldKey)) {
    const digits = neDigitsToAscii(val).replace(/[^\d]/g, "");
    patch.english = digits || toCleanEnglish(val);
    return { patch };
  }

  if (fieldKey === "sheetNo" || fieldKey === "kittaNo") {
    // Map sheets are lettered: "१ख" is "1Kha".
    patch.english = neDigitsToAscii(val)
      .replace(/(\d)\s*।\s*(?=[\u0900-\u0963])/g, "$1")
      .replace(/[\u0900-\u0963]+/g, (s) => (/^[\u0915-\u0939]$/.test(s) ? transliterateDeva(`${s}ा`) : transliterateDeva(s)))
      .replace(/\s*\/\s*/g, "/");
    return { patch };
  }

  if (CODE_KEYS.has(fieldKey)) {
    patch.english = neDigitsToAscii(val);
    return { patch };
  }

  if (fieldKey === "sex") {
    if (/महिला|हिला|female/i.test(val)) {
      patch.nepali = "महिला";
      patch.english = "Female";
    } else if (/^प[ुू]|पुरुष|पुरूष|पष|male/i.test(val)) {
      patch.nepali = "पुरुष";
      patch.english = "Male";
    } else {
      patch.english = toCleanEnglish(val);
    }
    return { patch };
  }

  if (fieldKey === "citizenshipType") {
    patch.english = /[बव]ं?श[जअ]|तशज/.test(val)
      ? "Descent"
      : /अंगीकृत/.test(val)
      ? "Naturalized"
      : /जन्मसिद्ध|जन्मको\s*आधार/.test(val)
      ? "By Birth"
      : /सम्मानार्थ/.test(val)
      ? "Honorary"
      : toCleanEnglish(val);
    return { patch };
  }

  if (fieldKey === "issuingOffice" || fieldKey === "office") {
    const officeRes = normalizeOfficeWithPlace(val, context?.district);
    patch.nepali = val;
    patch.english = officeRes.english;
    patch.snapped = officeRes.snapped;
    return { patch };
  }

  // Issuing designation, landType, and any general legal/administrative text
  patch.english = toCleanEnglish(val);
  return { patch };
}

const DISTRICT_DEPENDENT_KEYS = ["municipality", "area", "issuingOffice", "office"] as const;

/** Resolves the relevant district context for a field from the current document's fields array. */
export function getDistrictContextForField(
  fields: readonly ExtractedField[],
  fieldKey: string
): FieldNormalizationContext {
  const districtKey = fieldKey === "birthMunicipality" ? "birthDistrict" : "district";
  const primary = fields.find((f) => f.key === districtKey);
  const primaryDistrict = primary?.english?.trim() || primary?.nepali?.trim();
  if (primaryDistrict) return { district: primaryDistrict };

  if (districtKey !== "district") {
    const fallback = fields.find((f) => f.key === "district");
    const fallbackDistrict = fallback?.english?.trim() || fallback?.nepali?.trim();
    if (fallbackDistrict) return { district: fallbackDistrict };
  }

  return {};
}

/**
 * Computes re-normalized patches for dependent fields when `district` or `birthDistrict` changes.
 * Intentionally omits `nepali` from returned patches so dependent fields keep their existing
 * Nepali string and do not record false Nepali edit diffs.
 */
export function getDependentFieldPatches(
  fields: readonly ExtractedField[],
  changedKey: string,
  nextDistrictPatch: Partial<Pick<ExtractedField, "nepali" | "english">>
): Record<string, Partial<ExtractedField>> {
  if (changedKey !== "district" && changedKey !== "birthDistrict") {
    return {};
  }

  const nextValue = nextDistrictPatch.english?.trim() || nextDistrictPatch.nepali?.trim() || undefined;
  let dependentKeys: string[];
  let ctx: FieldNormalizationContext;

  if (changedKey === "district") {
    const birthDistField = fields.find((f) => f.key === "birthDistrict");
    const hasBirthDistrict = Boolean(birthDistField?.english?.trim() || birthDistField?.nepali?.trim());
    dependentKeys = hasBirthDistrict
      ? [...DISTRICT_DEPENDENT_KEYS]
      : [...DISTRICT_DEPENDENT_KEYS, "birthMunicipality"];
    ctx = nextValue ? { district: nextValue } : {};
  } else {
    dependentKeys = ["birthMunicipality"];
    if (nextValue) {
      ctx = { district: nextValue };
    } else {
      const distField = fields.find((f) => f.key === "district");
      const fallbackDistrict = distField?.english?.trim() || distField?.nepali?.trim() || undefined;
      ctx = fallbackDistrict ? { district: fallbackDistrict } : {};
    }
  }

  const patches: Record<string, Partial<ExtractedField>> = {};
  for (const depKey of dependentKeys) {
    const depField = fields.find((f) => f.key === depKey);
    if (!depField || !depField.nepali.trim()) continue;
    const { patch: depPatch } = normalizeFieldValue(depKey, depField.nepali, ctx);
    patches[depKey] = {
      english: depPatch.english,
      snapped: depPatch.snapped,
      badge: depPatch.badge,
    };
  }

  return patches;
}

export type NepaliEditMode = "live" | "commit" | "revert";

export interface FieldUpdateEntry {
  key: string;
  patch: Partial<ExtractedField>;
}

/**
 * Computes the field updates to dispatch for a Nepali input edit, commit (blur/Enter), or revert.
 * - "live": keeps raw `val` in `nepali` (preserving trailing spaces and partial prefixes) while
 *   updating live `english`, `badge`, `derivedPatches`, and dependent district fields.
 * - "commit": applies canonical trimmed/snapped `patch.nepali` and `patch.snapped` once editing ends.
 * - "revert": restores raw OCR text with `snapped: false` and updates derived/dependent fields.
 */
export function buildNepaliEditUpdates(
  fields: readonly ExtractedField[],
  field: ExtractedField,
  val: string,
  mode: NepaliEditMode
): FieldUpdateEntry[] {
  const initialRawOcr = field.initialRawOcr ?? field.rawOcr ?? field.nepali;
  const ctx = getDistrictContextForField(fields, field.key);
  const { patch, derivedPatches } = normalizeFieldValue(field.key, val, ctx);
  const updates: FieldUpdateEntry[] = [];

  if (mode === "commit") {
    const primaryChanged =
      patch.nepali !== field.nepali ||
      patch.english !== field.english ||
      patch.snapped !== Boolean(field.snapped) ||
      patch.badge !== field.badge;
    if (primaryChanged) {
      updates.push({
        key: field.key,
        patch: { ...patch, userEdited: true, ...(initialRawOcr ? { initialRawOcr } : {}) },
      });
    }
  } else {
    updates.push({
      key: field.key,
      patch: {
        ...patch,
        nepali: val,
        snapped: false,
        userEdited: true,
        ...(initialRawOcr ? { initialRawOcr } : {}),
      },
    });
  }

  if (derivedPatches) {
    for (const [derivedKey, derivedPatch] of Object.entries(derivedPatches)) {
      updates.push({ key: derivedKey, patch: derivedPatch });
    }
  }

  const dependentPatches = getDependentFieldPatches(fields, field.key, patch);
  for (const [depKey, depPatch] of Object.entries(dependentPatches)) {
    updates.push({ key: depKey, patch: depPatch });
  }

  return updates;
}

/**
 * Convenience helper that normalizes a field value and returns the updated `ExtractedField[]`
 * with the primary patch, derived patches (such as `amountWords`), and dependent district
 * patches applied.
 */
export function applyFieldNormalization(
  fields: readonly ExtractedField[],
  fieldKey: string,
  rawText: string,
  options?: { recordRawOcr?: boolean }
): ExtractedField[] {
  const ctx = getDistrictContextForField(fields, fieldKey);
  const { patch, derivedPatches } = normalizeFieldValue(fieldKey, rawText, ctx);
  const dependentPatches = getDependentFieldPatches(fields, fieldKey, patch);

  return fields.map((f) => {
    if (f.key === fieldKey) {
      return {
        ...f,
        ...patch,
        ...(options?.recordRawOcr ? { rawOcr: rawText.trim() } : {}),
      };
    }
    if (derivedPatches && derivedPatches[f.key]) {
      return { ...f, ...derivedPatches[f.key] };
    }
    if (dependentPatches[f.key]) {
      return { ...f, ...dependentPatches[f.key] };
    }
    return f;
  });
}
