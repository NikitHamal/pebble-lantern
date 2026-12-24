/* Finds the fields a person has to check: read differently on two pages, not read at all, or read
   from unclear text. The field list and the document both show these. */
import type { ExtractedField } from "./docMeta";
import { isAssumed, type CertificatePageInput } from "./fieldMerge";
import {
  BS_UNAMBIGUOUS_YEAR_MIN,
  bsToAd,
  isLikelyBsDate,
  neDigitsToAscii,
  parseAdDate,
  parseBsDate,
} from "./nepaliGazetteer";
import { REVIEW_CONFIDENCE_THRESHOLD } from "./recognition";

export interface FieldReading {
  page: number;
  english: string;
}

export interface FieldDoubt {
  kind: "conflict" | "unread" | "unclear";
  /** What the other pages say, one entry per different reading. Only for a conflict. */
  others: FieldReading[];
  /** The page with the unclear line. */
  page?: number;
}

/** Often blank on a real card, so a blank says nothing about the reading. */
const OPTIONAL_KEYS = new Set(["fatherCitizenshipNo"]);
const NUMBER_KEYS = new Set(["citizenshipNo", "fatherCitizenshipNo", "wardNo", "birthWardNo"]);
const DATE_KEYS = new Set(["dateOfBirth", "issueDate"]);
const EXACT_KEYS = new Set(["sex", "citizenshipType"]);

const digits = (value: string) => neDigitsToAscii(value).replace(/[^0-9]+/g, " ").trim();
const letters = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");

/** The consonants of a name. One Nepali name is spelled many ways in English, mostly in its vowels. */
function consonants(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b(?:sub-?metropolitan|metropolitan|rural|city|municipality|v\.?d\.?c\.?)(?![a-z])/g, "")
    .replace(/ksh|chh|x/g, "c")
    .replace(/[^a-z]/g, "")
    .replace(/([bcdgjkpst])h/g, "$1")
    .replace(/w/g, "v")
    .replace(/v/g, "b")
    .replace(/z/g, "j")
    .replace(/[aeiouy]/g, "")
    .replace(/(.)\1+/g, "$1");
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

type CalendarDate = { year: number; month: number; day: number; calendar: "ad" | "bs" };

const EXPLICIT_AD_RE = /(?<![A-Za-z])(?:A\.?\s*D\.?|C\.?\s*E\.?)(?![A-Za-z])|ई\.?\s*सं\.?/i;
const EXPLICIT_BS_RE = /(?<![A-Za-z])B\.?\s*S\.?(?![A-Za-z])|वि\.?\s*सं\.?|बि\.?\s*सं\.?/i;

function resolveDate(value: string): CalendarDate | null {
  const paren = value.match(/\(([^)]+)\)/)?.[1];
  if (paren) {
    const resolvedParen = resolveDate(paren);
    if (resolvedParen) return resolvedParen;
  }

  const trimmed = value.replace(/\([^)]*\)/g, " ").trim();
  if (!trimmed) return null;

  const isExplicitAd = EXPLICIT_AD_RE.test(trimmed);
  const isBs = !isExplicitAd && (EXPLICIT_BS_RE.test(trimmed) || isLikelyBsDate(trimmed));

  if (isBs) {
    const bs = parseBsDate(trimmed);
    if (bs) {
      const converted = bsToAd(bs.iso);
      const ad = converted ? parseAdDate(converted) : null;
      if (ad) return { ...ad, calendar: "ad" };
      return { year: bs.year, month: bs.month, day: bs.day, calendar: "bs" };
    }
    const fallback = parseAdDate(trimmed);
    if (fallback) return { ...fallback, calendar: "bs" };
    return null;
  }

  const ad = parseAdDate(trimmed);
  if (ad) {
    if (!isExplicitAd && ad.year >= BS_UNAMBIGUOUS_YEAR_MIN) {
      const bsIso = `${ad.year}-${String(ad.month).padStart(2, "0")}-${String(ad.day).padStart(2, "0")}`;
      const converted = bsToAd(bsIso);
      const convertedAd = converted ? parseAdDate(converted) : null;
      if (convertedAd) return { ...convertedAd, calendar: "ad" };
      return { ...ad, calendar: "bs" };
    }
    return { ...ad, calendar: "ad" };
  }

  const bs = parseBsDate(trimmed);
  if (bs) {
    const converted = bsToAd(bs.iso);
    const convertedAd = converted ? parseAdDate(converted) : null;
    if (convertedAd) return { ...convertedAd, calendar: "ad" };
    return { year: bs.year, month: bs.month, day: bs.day, calendar: "bs" };
  }

  return null;
}

function sameDate(a: string, b: string): boolean {
  const [x, y] = [resolveDate(a), resolveDate(b)];
  if (!x || !y) return digits(a) === digits(b);
  return x.calendar === y.calendar && x.year === y.year && x.month === y.month && x.day === y.day;
}

export function sameReading(key: string, a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true;
  if (DATE_KEYS.has(key)) return sameDate(a, b);
  if (NUMBER_KEYS.has(key)) {
    const plain = (v: string) => digits(v).replace(/ /g, "").replace(/^0+/, "");
    return plain(a) === plain(b);
  }
  if (EXACT_KEYS.has(key)) return letters(a) === letters(b);
  const [x, y] = [consonants(a), consonants(b)];
  return editDistance(x, y) <= Math.floor(Math.min(x.length, y.length) / 6);
}

const isEdited = (f: ExtractedField) => Boolean(f.userEdited || f.englishUserEdited);

/** The page where this field was read from an unclear line, if any. */
function unclearPage(field: ExtractedField, pages: readonly CertificatePageInput[]): number | undefined {
  const box = field.sourceBox?.join();
  if (!box) return undefined;
  const matchingPage = pages.find((pg) =>
    pg.fields.some((f) => f.key === field.key && f.sourceBox?.join() === box)
  );
  if (!matchingPage) return undefined;
  if (field.sourceReview === true) return matchingPage.page;
  if (field.sourceReview === false) return undefined;
  const rawLineUnclear = Boolean(matchingPage.lines?.some((line) => line.review && line.box.join() === box));
  const lowConfidence =
    typeof field.sourceConfidence === "number" && field.sourceConfidence < REVIEW_CONFIDENCE_THRESHOLD;
  return rawLineUnclear || lowConfidence ? matchingPage.page : undefined;
}

/**
 * @param fields The fields on show: those of one page, or of all pages merged.
 * @param pages Every page read so far.
 * @param complete Every page of the document has been read, so what is missing is not still to come.
 */
export function findDoubts(
  fields: readonly ExtractedField[],
  pages: readonly CertificatePageInput[],
  complete: boolean
): Map<string, FieldDoubt> {
  const doubts = new Map<string, FieldDoubt>();
  // Only the pages of a citizenship card repeat each other. Other papers print each page by itself.
  const isCard = pages.some((pg) => pg.docType === "citizenship");
  const hasAnyReading = pages.some((pg) => pg.fields.some((f) => f.english.trim() && !isAssumed(f)));

  for (const field of fields) {
    const { key } = field;
    if (!isCard) {
      const page = unclearPage(field, pages);
      if (page !== undefined && !field.confirmed && !isEdited(field) && field.english.trim()) {
        doubts.set(key, { kind: "unclear", others: [], page });
      }
      continue;
    }

    const readings = pages.flatMap((pg) =>
      pg.fields.filter((f) => f.key === key).map((f) => ({ page: pg.page, field: f }))
    );
    if (field.confirmed || readings.some((r) => r.field.confirmed)) continue;

    const edited = readings.filter((r) => isEdited(r.field));
    if (edited.length > 0 && !isEdited(field)) continue;

    const read = (edited.length > 0 ? edited : readings).filter(
      (r) => r.field.english.trim() && !isAssumed(r.field)
    );

    if (read.length === 0) {
      if (complete && hasAnyReading && edited.length === 0 && !OPTIONAL_KEYS.has(key)) {
        doubts.set(key, { kind: "unread", others: [] });
      }
      continue;
    }

    const value = isAssumed(field) ? "" : field.english.trim();
    if (!value) continue;

    const others: FieldReading[] = [];
    for (const r of read) {
      const english = r.field.english.trim();
      if (sameReading(key, value, english)) continue;
      if (others.some((o) => sameReading(key, o.english, english))) continue;
      others.push({ page: r.page, english });
    }
    // Both sides of a card can be on one page.
    for (const { page, field: { otherSide } } of read) {
      if (!otherSide || edited.length > 0 || sameReading(key, value, otherSide)) continue;
      if (!others.some((o) => sameReading(key, o.english, otherSide))) others.push({ page, english: otherSide });
    }
    if (others.length > 0) {
      doubts.set(key, { kind: "conflict", others });
    } else if (!isEdited(field) && read.length === 1) {
      // A second page that says the same settles an unclear line.
      const page = unclearPage(field, pages);
      if (page !== undefined) doubts.set(key, { kind: "unclear", others: [], page });
    }
  }
  return doubts;
}
