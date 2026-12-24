import type { DocType, ExtractedField } from "./docParsers";
import { BS_UNAMBIGUOUS_YEAR_MIN } from "./nepaliGazetteer";
import type { LineResult, TableResult } from "./ocrClient";

export interface CertificatePageInput {
  page: number;
  docType: DocType;
  fields: ExtractedField[];
  tables?: TableResult[];
  /** The lines as read, which say how clear each one was. */
  lines?: readonly LineResult[];
}

/** A value the parser filled in without reading it: the usual type and office, or the home district as birthplace. */
export function isAssumed(field: ExtractedField): boolean {
  if (field.userEdited || field.englishUserEdited || field.confirmed) return false;
  if (field.key === "citizenshipType" || field.key === "issuingOffice") return !field.sourceBox;
  return field.key === "birthDistrict" && field.rawOcr === "";
}

interface RankedFieldCandidate {
  page: number;
  field: ExtractedField;
}

function isUserEditedForEnglish(field: ExtractedField): boolean {
  return Boolean(field.userEdited || field.englishUserEdited);
}

function isUserEditedForNepali(field: ExtractedField): boolean {
  return Boolean(field.userEdited);
}

function compareCandidates(
  a: RankedFieldCandidate,
  b: RankedFieldCandidate,
  checkUserEdited: (field: ExtractedField) => boolean
): number {
  if (Boolean(a.field.confirmed) !== Boolean(b.field.confirmed)) return a.field.confirmed ? -1 : 1;

  const aEdited = checkUserEdited(a.field) ? 1 : 0;
  const bEdited = checkUserEdited(b.field) ? 1 : 0;
  if (aEdited !== bEdited) return bEdited - aEdited;

  const aAssumed = isAssumed(a.field);
  if (aAssumed !== isAssumed(b.field)) return aAssumed ? 1 : -1;

  // The back prints the holder's name in English. That beats a spelling worked out from the Nepali.
  if (a.field.key === "fullName") {
    const aPrinted = a.field.nepali.trim() ? 0 : 1;
    const bPrinted = b.field.nepali.trim() ? 0 : 1;
    if (aPrinted !== bPrinted) return bPrinted - aPrinted;
  }

  const aConf = typeof a.field.sourceConfidence === "number" ? a.field.sourceConfidence : -1;
  const bConf = typeof b.field.sourceConfidence === "number" ? b.field.sourceConfidence : -1;
  if (aConf !== bConf) return bConf - aConf;

  const aSnapped = a.field.snapped ? 1 : 0;
  const bSnapped = b.field.snapped ? 1 : 0;
  if (aSnapped !== bSnapped) return bSnapped - aSnapped;

  return a.page - b.page;
}

function classifyDateValue(raw: string): "both" | "bs" | "ad" | "unknown" {
  const text = raw.trim();
  if (!text) return "unknown";
  if (/\([^)]+\)/.test(text)) return "both";
  if (/\bA\.?\s*D\.?\b/i.test(text)) return "ad";
  if (/\bB\.?\s*S\.?\b/i.test(text)) return "bs";
  const yearMatch = text.match(/\b(\d{4})\b/);
  if (yearMatch) {
    const year = parseInt(yearMatch[1], 10);
    if (Number.isFinite(year)) {
      return year >= BS_UNAMBIGUOUS_YEAR_MIN ? "bs" : "ad";
    }
  }
  return "unknown";
}

function combineDualDateOfBirth(candidates: readonly RankedFieldCandidate[]): string | null {
  if (candidates.length < 2) return null;
  // If any user-edited candidate exists, respect user edits directly without auto-combining.
  if (candidates.some((c) => c.field.confirmed || isUserEditedForEnglish(c.field))) return null;

  const hasDual = candidates.find((c) => classifyDateValue(c.field.english) === "both");
  if (hasDual) return null;

  const bsCandidates = candidates.filter((c) => classifyDateValue(c.field.english) === "bs");
  const adCandidates = candidates.filter((c) => classifyDateValue(c.field.english) === "ad");
  if (bsCandidates.length === 0 || adCandidates.length === 0) return null;

  const bestBs = bsCandidates[0].field.english.trim();
  const bestAd = adCandidates[0].field.english.trim();
  return `${bestBs} (${bestAd})`;
}

/**
 * Deterministically merges extracted fields across multiple pages (e.g., front and back
 * of a two-sided Nepali citizenship certificate).
 *
 * Precedence per field value:
 * 1. The reading the person confirmed, then user-edited values (`userEdited` / `englishUserEdited`), including explicitly cleared values.
 * 2. Read values before assumed ones, then higher `sourceConfidence` non-empty values next.
 * 3. Gazetteer-snapped values (`snapped: true`) as tie-breaker, then earliest page number.
 */
export function mergePageFields(pages: readonly CertificatePageInput[]): ExtractedField[] {
  if (pages.length === 0) return [];
  const sortedPages = [...pages].sort((a, b) => a.page - b.page);
  if (sortedPages.length === 1) {
    return sortedPages[0].fields.map((f) => ({ ...f }));
  }

  const keyOrder: string[] = [];
  const candidatesByKey = new Map<string, RankedFieldCandidate[]>();

  for (const pg of sortedPages) {
    for (const field of pg.fields) {
      if (!candidatesByKey.has(field.key)) {
        keyOrder.push(field.key);
        candidatesByKey.set(field.key, []);
      }
      candidatesByKey.get(field.key)!.push({ page: pg.page, field });
    }
  }

  const merged: ExtractedField[] = [];
  for (const key of keyOrder) {
    const all = candidatesByKey.get(key) ?? [];
    if (all.length === 0) continue;

    const englishCandidates = all
      .filter((c) => isUserEditedForEnglish(c.field) || c.field.english.trim().length > 0)
      .sort((a, b) => compareCandidates(a, b, isUserEditedForEnglish));

    const nepaliCandidates = all
      .filter((c) => isUserEditedForNepali(c.field) || c.field.nepali.trim().length > 0)
      .sort((a, b) => compareCandidates(a, b, isUserEditedForNepali));

    const bestEnglishCandidate = englishCandidates[0] ?? null;
    const bestNepaliCandidate = nepaliCandidates[0] ?? null;
    const base = bestEnglishCandidate?.field ?? bestNepaliCandidate?.field ?? all[0].field;

    let english = bestEnglishCandidate ? bestEnglishCandidate.field.english : base.english;
    if (key === "dateOfBirth") {
      const combined = combineDualDateOfBirth(englishCandidates);
      if (combined) english = combined;
    }

    const nepali = bestNepaliCandidate ? bestNepaliCandidate.field.nepali : base.nepali;
    const {
      userEdited: _baseUserEdited,
      englishUserEdited: _baseEnglishUserEdited,
      ...baseRest
    } = base;
    const userEdited = Boolean(
      bestNepaliCandidate?.field.userEdited || bestEnglishCandidate?.field.userEdited
    );
    const englishUserEdited = Boolean(bestEnglishCandidate?.field.englishUserEdited);

    merged.push({
      ...baseRest,
      nepali,
      english,
      ...(userEdited ? { userEdited: true } : {}),
      ...(englishUserEdited ? { englishUserEdited: true } : {}),
    });
  }

  return merged;
}

export interface CertificateSection {
  docType: DocType;
  pages: CertificatePageInput[];
  fields: ExtractedField[];
  tables: TableResult[];
}

/**
 * Partitions scanned pages in ascending page order into typed document sections.
 * Contiguous citizenship pages are merged into one citizenship section; each
 * non-citizenship page stays isolated with its own fields and tables.
 */
export function partitionCertificateSections(
  pages: readonly CertificatePageInput[]
): CertificateSection[] {
  if (pages.length === 0) return [];
  const sorted = [...pages].sort((a, b) => a.page - b.page);
  const sections: CertificateSection[] = [];

  for (const pg of sorted) {
    const prev = sections[sections.length - 1];
    if (pg.docType === "citizenship" && prev?.docType === "citizenship") {
      prev.pages.push(pg);
    } else {
      sections.push({
        docType: pg.docType,
        pages: [pg],
        fields: [],
        tables: [],
      });
    }
  }

  for (const section of sections) {
    if (section.docType === "citizenship") {
      section.fields = mergePageFields(section.pages);
      section.tables = section.pages.flatMap((pg) => pg.tables ?? []);
    } else {
      const single = section.pages[0];
      section.fields = single.fields.map((f) => ({ ...f }));
      section.tables = [...(single.tables ?? [])];
    }
  }

  return sections;
}

/** Finds the document section that owns a given 1-based page number. */
export function findSectionForPage(
  pages: readonly CertificatePageInput[],
  page: number
): CertificateSection | undefined {
  return partitionCertificateSections(pages).find((sec) =>
    sec.pages.some((pg) => pg.page === page)
  );
}

/** Resolves the primary document type across scanned pages. */
export function resolveDocumentType(
  pages: readonly CertificatePageInput[],
  fallback: DocType
): DocType {
  if (pages.length === 0) return fallback;
  const sorted = [...pages].sort((a, b) => a.page - b.page);
  if (sorted.every((pg) => pg.docType === "citizenship")) return "citizenship";
  if (sorted[0].docType === "citizenship") return "citizenship";
  return fallback === "citizenship" ? sorted[0].docType : fallback;
}
