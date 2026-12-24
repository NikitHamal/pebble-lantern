/* Tells the front of a citizenship card from the back by the words printed on each. */

export type Side = "front" | "back";

/** What each side of a citizenship card prints, from the top down. */
export const FRONT_MARKS: readonly RegExp[] = [
  /नेपाल\s*सरका|गृह\s*\S?न्त्रालय|जिल्ला\s*प्रशासन/,
  /^\W*नेपा\S*\s*नागरिक\S*\s*प्रमाण\S*\W*$/,
  /(?:जन्म|(?<![\u0900-\u0963])न्[मभ])\s*(?:स्था|मिति)/,
  /(?:स्थायी|स्थाई|ायी)\s*[बव]ास/,
  /[बव]ा[बव]ुको/,
  /आमाको/,
];
/** English above, Nepali below. Older cards have the Nepali part only. */
export const BACK_MARKS: readonly RegExp[] = [
  /Gover\S*\s+of\s+Nepal|issued\s+this/i,
  /Certificate\s*No/i,
  /Fu\w{1,2}\s*Name/i,
  /Date\s*of\s*Birth/i,
  /Permanent\s*Address/i,
  /नागरिकता\s*ऐन/,
  /(?:बाहक|पाउने)\S*\s*(?:दस्तखत|नाम)/,
  /नागरिकता\S*\s*किसि/,
  /औ[ंँ]?ठाको/,
  /(?:जारी\s*गर्ने|दिने)\s*अधिकारी/,
];
export const TITLE = FRONT_MARKS[1];
export const ENGLISH_NUMBER = BACK_MARKS[1];
export const ACT = BACK_MARKS[5];

/** Indexes of the marks found, in printed order. */
export function marksIn(lines: readonly { text: string }[], marks: readonly RegExp[]): number[] {
  return marks.flatMap((mark, i) => (lines.some((l) => mark.test(l.text)) ? [i] : []));
}

export function sideOf(lines: readonly { text: string }[]): Side | null {
  const front = marksIn(lines, FRONT_MARKS).length;
  const back = marksIn(lines, BACK_MARKS).length;
  if (Math.max(front, back) < 2 || front === back) return null;
  return front > back ? "front" : "back";
}
