/* What each field of a citizenship card can hold. A reading that cannot be the field's value is dropped, so the
   field is marked as not read instead of printing a stray mark. Only scans pass through here, never typed text. */
import { devaDistance, neDigitsToAscii, normalizeDeva, snapDistrict } from "./nepaliGazetteer";

const near = (text: string, word: string, slips: number) =>
  devaDistance(normalizeDeva(text), normalizeDeva(word), slips) <= slips;

const words = (raw: string) => raw.replace(/[^\u0900-\u0963A-Za-z\s]/g, "").split(/\s+/).filter(Boolean);

export function cardSex(raw: string): string {
  for (const word of words(raw)) {
    const latin = word.toLowerCase();
    if (/महिला|हिला/.test(word) || latin === "f" || /emal/.test(latin) || near(latin, "female", 1) || (word.length >= 4 && near(word, "महिला", 2))) return "महिला";
    if (/^प[ुू]|पष/.test(word) || latin === "m" || near(latin, "male", 1) || (word.length >= 4 && near(word, "पुरुष", 2))) return "पुरुष";
    if (/^(?:अन्य|other)$/.test(latin)) return "अन्य";
  }
  return "";
}

const TYPES: Array<[RegExp, string]> = [
  [/अंगीकृत|अङ्गीकृत|naturali/i, "अंगीकृत"],
  [/सम्मान|honorary/i, "सम्मानार्थ"],
  [/जन्म|birth/i, "जन्मसिद्ध"],
];

export function cardType(raw: string): string {
  // Longer than any type: a sentence that happens to follow the word for "type".
  if (raw.length > 40) return "";
  const text = words(raw).join("");
  if (/[बव]ं?श[जअ]|तशज|descent/i.test(text) || (text.length >= 3 && near(text, "वंशज", 1))) return "वंशज";
  return TYPES.find(([re]) => re.test(text))?.[1] ?? "";
}

/** No local level has more than 35 wards. */
export function cardWard(raw: string): string {
  const number = raw.match(/[०-९0-9]+/)?.[0] ?? "";
  const ward = Number(neDigitsToAscii(number));
  return number.length <= 2 && ward >= 1 && ward <= 35 ? number : "";
}

/** Cuts what follows the number on its line. The numbers in use since the 2060s always have the groups 2-2-2-5. */
export function cardNumber(raw: string): string {
  const number = (raw.match(/^(.*?[०-९0-9][०-९0-9\s\-–/|.।]*)(?:(?:[,(\u0904-\u0939]|(?<=\s)[A-Za-z]{2}).*)?$/)?.[1] ?? raw).replace(/[\s,\-–/|.।]+$/, "").trim();
  if (!/[०-९0-9]/.test(number)) return "";
  const digits = number.replace(/[^०-९0-9]/g, "");
  if (digits.length === 11 && /^[०-९0-9\s\-–/|.।]+$/.test(number) && /[०-९0-9]\D*[-–/|.।]/.test(number)) {
    return digits.replace(/^(..)(..)(..)(.....)$/, "$1-$2-$3-$4");
  }
  return number;
}

/** Marks before a name, and the number or label printed after it. */
export function cardName(raw: string): string {
  if (/^\s*x+\s*$/i.test(raw)) return raw.trim();
  const name = raw
    .replace(/^[^\u0904-\u0939A-Za-z]+/, "")
    .replace(/^(?:(?:थर|वतन|र\s+ठेगाना)(?:[\s,:;.\-–]+|$))+/, "")
    .replace(/\s+(?:ना\.?\s*[सप]?\.?\s*[्ा]?\.?\s*(?:नं|न)\.?|ना\.\s*प्र).*$/, "")
    .replace(/[\s,:;|/\-–०-९0-9]+$/, "")
    .trim();
  const letters = name.replace(/[^\u0904-\u0939A-Za-z]/g, "");
  if (letters.length < 2 || /^(?:साल|महिना|गते|मिति|लिङ्ग|ठेगाना)/.test(name)) return "";
  return name;
}

/** A place name without the rule or bracket that stood before it. */
export function cardPlace(raw: string): string {
  const place = raw.replace(/^[\s/|\\,;.:()[\]।]+/, "").trim();
  // Only the rest of the printed "उ.म.न.पा./गा.वि.स.", with nothing written after it.
  return /^(?:गा[.\s]*(?:[बव]ि?)?[.\s]*(?:स[.\s]*)?|न[.\s]*(?:पा)?[.\s]*|थ[.\s]*)$/.test(place) ? "" : place;
}

/** The district printed after the office name, or nothing when what follows is a stamp or a stray mark. */
export function officePlace(raw: string): string {
  const place = raw.replace(/[^\u0900-\u0963A-Za-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (place.length < 3 || /सरकार|प्रतिलिपि|नेपाल|प्रमाण/.test(place)) return "";
  const district = snapDistrict(place);
  return district.meta ? district.nepali : "";
}

const NE_DIGIT = /[०-९0-9]/;

/**
 * Handwritten dates stand on a dotted line, and its dots are read into the figures: "२०.३३।.१२।९".
 * The date is written out clean only when it can be read one way; otherwise the reading is kept as it is.
 */
export function cardDate(raw: string): string {
  const inWords = raw.match(/^(.*?साल[^०-९0-9]*?)([०-९0-9][०-९0-9.\s]*)(.*?महिना[^०-९0-9]*)([०-९0-9][०-९0-9.\s]*)?(.*?गते[^०-९0-9]*)([०-९0-9][०-९0-9.\s]*)(.*)$/u);
  if (inWords) {
    const [, a, year, b, month = "", c, day, rest] = inWords;
    const plain = (v: string) => v.replace(/[.\s]+(?=[०-९0-9])/g, "").replace(/\.+(?=\s*$)/, "");
    return a + plain(year) + b + plain(month) + c + plain(day) + rest;
  }
  // A bracket or stamp mark before the date is not part of it.
  raw = raw.replace(/^[^\u0900-\u096fA-Za-z0-9]+(?=[०-९0-9])/, "");
  const start = raw.search(NE_DIGIT);
  if (start < 0) return raw;
  const text = raw.slice(start).replace(/[^०-९0-9]+$/, "");
  if (!/^[०-९0-9\s./।|\-–]+$/.test(text)) return raw;

  // The figures, and what stands before each of them: nothing, a dot, or a real separator.
  const figures: string[] = [];
  const before: number[] = [];
  let gap = 0;
  for (const ch of text) {
    if (NE_DIGIT.test(ch)) {
      figures.push(ch);
      before.push(gap);
      gap = 0;
    } else {
      gap = Math.max(gap, /[/।|\-–]/.test(ch) ? 2 : 1);
    }
  }
  const value = (from: number, to: number) => Number(neDigitsToAscii(figures.slice(from, to).join("")));
  const readings = new Set<string>();
  const n = figures.length;
  const year = value(0, 4);
  if (n < 6 || year < 1950 || year > 2100 || before.slice(1, 4).includes(2)) return raw;
  // A separator is sometimes read as a figure; it is skipped only where no separator was read.
  for (const skipA of [0, 1]) {
    for (const monthLength of [1, 2]) {
      for (const skipB of [0, 1]) {
        const m = 4 + skipA;
        const d = m + monthLength + skipB;
        const dayLength = n - d;
        if (dayLength < 1 || dayLength > 2) continue;
        if (skipA ? before[4] || before[5] : !before[4]) continue;
        if (skipB ? before[d - 1] || before[d] : !before[d]) continue;
        if ((monthLength === 2 && before[m + 1] === 2) || (dayLength === 2 && before[d + 1] === 2)) continue;
        const [month, day] = [value(m, m + monthLength), value(d, n)];
        if (month < 1 || month > 12 || day < 1 || day > 32) continue;
        readings.add([figures.slice(0, 4), figures.slice(m, m + monthLength), figures.slice(d)].map((g) => g.join("")).join("/"));
      }
    }
  }
  // Two figures run together may also be one number with its separator lost, as in "२०३३११।१५".
  if (readings.size !== 1 || (!before[4] && n - 4 <= 4)) return raw;
  const clean = [...readings][0];
  // A date that was already clean keeps the separators it was printed with.
  return text.replace(/\s+/g, "").split(/[./।|\-–]/).join("/") === clean ? raw : clean;
}
