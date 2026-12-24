/* Repairs misread printed labels on the Nepali side of a citizenship certificate.
   The wording and order of the labels are the same on every card, so a poorly read label can be
   recovered from its place in the label column. Names, numbers and places are never changed here. */

import type { LineResult } from "./ocrClient";

const COLUMN_LABELS = [
  "नाम थर",
  "जन्म स्थान",
  "स्थायी बासस्थान",
  "जन्म मिति",
  "बाबुको नाम थर",
  "ठेगाना",
  "आमाको नाम थर",
  "ठेगाना",
  "पति/पत्नीको नाम थर",
  "ठेगाना",
] as const;

const VALUE_LABELS = ["जिल्ला", "गा.वि.स.", "न.पा.", "वडा नं.", "ना.प्र.नं.", "ना.कि.", "लिङ्ग"] as const;

/** A label this close to its printed wording identifies the column on its own. */
const ANCHOR_SIMILARITY = 0.75;
/** Enough for a label whose column and order are already known. */
const PLACED_SIMILARITY = 0.34;
const PREFIX_SIMILARITY = 0.6;
const MIN_ANCHORS = 2;

const letters = (s: string): string[] => Array.from(s.normalize("NFC").replace(/[^\u0900-\u0963]/g, ""));

/** 1 for identical letters, 0 for nothing in common. Punctuation and spacing are ignored. */
function similarity(a: string, b: string): number {
  const x = letters(a);
  const y = letters(b);
  if (!x.length || !y.length) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) {
      next[j] = Math.min(prev[j] + 1, next[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = next;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

const centerY = (l: LineResult) => l.box[1] + l.box[3] / 2;

/** Matches the label column to the printed order, keeping the best-scoring increasing assignment. */
function alignColumn(column: LineResult[]): Map<LineResult, string> {
  const n = column.length;
  const m = COLUMN_LABELS.length;
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const score = column.map((l) =>
    COLUMN_LABELS.map((label) => {
      const s = similarity(l.text, label);
      return s >= PLACED_SIMILARITY ? s : 0;
    })
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const paired = score[i][j] ? score[i][j] + best[i + 1][j + 1] : 0;
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], paired);
    }
  }
  const out = new Map<LineResult, string>();
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (score[i][j] && best[i][j] === score[i][j] + best[i + 1][j + 1]) out.set(column[i++], COLUMN_LABELS[j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return out;
}

function repairValueLabel(text: string): string {
  // The crop can start inside this short label: "ङ्ग : पुरुष".
  const cutSex = text.match(/^[\s.:'’|]*(?:ि|न)?[ङड]्ग\s*[:：;.\-]*\s*(?=[पम])/);
  if (cutSex) return `लिङ्ग: ${text.slice(cutSex[0].length)}`;
  if (VALUE_LABELS.some((label) => letters(text).join("").startsWith(letters(label).join("")))) return text;
  // Compare the opening words, up to the first digit, with each label.
  const words = [...text.matchAll(/[\u0900-\u0963]+[.,:;\s]*/g)];
  let best = { score: PREFIX_SIMILARITY, label: "", end: 0 };
  for (let n = 0, end = 0; n < Math.min(4, words.length) && words[n].index === end; n++) {
    end += words[n][0].length;
    for (const label of VALUE_LABELS) {
      const score = similarity(text.slice(0, end), label);
      if (score > best.score) best = { score, label, end };
    }
  }
  if (best.label) return `${best.label}: ${text.slice(best.end)}`.trim();
  return text;
}

// `\D` would also match Nepali digits and drop the first digit of a day, so digits are listed.
const BIRTH_DATE_RE =
  /^[^०-९0-9]{0,8}([०-९0-9]{4})[^०-९0-9]{2,12}([०-९0-9]{1,2})[^०-९0-9]{2,10}([०-९0-9]{1,2})[^०-९0-9]{0,3}$/;

/** Returns the lines with recognisable but misread labels replaced by their printed wording. */
export function repairCardLabels(lines: LineResult[]): LineResult[] {
  const anchors = lines.filter((l) => COLUMN_LABELS.some((label) => similarity(l.text, label) >= ANCHOR_SIMILARITY));
  if (anchors.length < MIN_ANCHORS) return lines;
  const xs = anchors.map((l) => l.box[0]).sort((a, b) => a - b);
  const columnX = xs[xs.length >> 1];
  const height = anchors.map((l) => l.box[3]).sort((a, b) => a - b)[anchors.length >> 1];

  const column = lines
    .filter((l) => Math.abs(l.box[0] - columnX) <= height * 1.5)
    // A longer line holds its value too and is left to the normal patterns.
    .filter((l) => letters(l.text).length <= 20 && !/[०-९0-9]{3}/.test(l.text))
    .sort((a, b) => centerY(a) - centerY(b));
  const placed = alignColumn(column);
  const birthRow = [...placed].find(([, label]) => label === "जन्म मिति")?.[0];

  return lines.map((line) => {
    const label = placed.get(line);
    if (label) {
      if (similarity(line.text, label) === 1) return line;
      const crossedOut = line.text.match(/[xX×]{1,}\s*$/);
      return { ...line, text: `${label}:${crossedOut ? " XXX" : ""}` };
    }
    if (line.box[0] < columnX + height * 2) return line;
    if (birthRow && Math.abs(centerY(line) - centerY(birthRow)) <= 0.5 * line.box[3]) {
      const date = line.text.match(BIRTH_DATE_RE);
      if (date) return { ...line, text: `साल: ${date[1]} महिना: ${date[2]} गते: ${date[3]}` };
    }
    const text = repairValueLabel(line.text);
    return text === line.text ? line : { ...line, text };
  });
}
