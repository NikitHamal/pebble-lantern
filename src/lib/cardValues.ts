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
  const number = (raw.match(/^(.*?[०-९0-9][०-९0-9\s\-–/|.।]*)(?:[,(\u0904-\u0939].*)?$/)?.[1] ?? raw).replace(/[\s,\-–/|.।]+$/, "").trim();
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
    .replace(/^(?:थर|वतन)[\s,:]+(?:वतन[\s,:]+)?/, "")
    .replace(/\s+(?:ना\.?\s*[सप]?\.?\s*[्ा]?\.?\s*(?:नं|न)\.?|ना\.\s*प्र).*$/, "")
    .replace(/[\s,:;|/\-–०-९0-9]+$/, "")
    .trim();
  const letters = name.replace(/[^\u0904-\u0939A-Za-z]/g, "");
  if (letters.length < 2 || /^(?:साल|महिना|गते|मिति|लिङ्ग|ठेगाना)/.test(name)) return "";
  return name;
}

/** A place name without the rule or bracket that stood before it. */
export const cardPlace = (raw: string) => raw.replace(/^[\s/|\\,;.:()[\]।]+/, "").trim();

/** The district printed after the office name, or nothing when what follows is a stamp or a stray mark. */
export function officePlace(raw: string): string {
  const place = raw.replace(/[^\u0900-\u0963A-Za-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (place.length < 3 || /सरकार|प्रतिलिपि|नेपाल|प्रमाण/.test(place)) return "";
  const district = snapDistrict(place);
  return district.meta ? district.nepali : "";
}
