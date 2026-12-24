/* Specialized Spatial + Gazetteer Parsers for the 4 Core Nepali Official Documents:
   1. Citizenship Certificate (नेपाली नागरिकताको प्रमाणपत्र) — Birth Place vs Permanent Address separation + ब/व typo tolerance
   2. Land Ownership Certificate / Lalpurja (जग्गाधनी दर्ता प्रमाण पुर्जा)
   3. Property / Land Revenue Tax Receipt (मालपोत / सम्पत्ति कर रसिद)
   4. Tax Clearance Certificate (कर चुक्ता प्रमाणपत्र)
*/

import { FRONT_MARKS, TITLE, marksIn, sideOf } from "./cardSides";
import type { Box } from "./detect";
import type { LineResult, TableResult } from "./ocrClient";
import { REVIEW_CONFIDENCE_THRESHOLD } from "./recognition";
import type { TableCellResult } from "./table";
import {
  bsToAd,
  formatBsDateWithAd,
  neDigitsToAscii,
  parseAdDate,
  snapDistrict,
} from "./nepaliGazetteer";
import { repairCardLabels } from "./cardLabels";
import { cardDate, cardName, cardNumber, cardPlace, cardSex, cardType, cardWard, officePlace } from "./cardValues";
import { normalizeFieldValue } from "./fieldNormalizer";
import { readAmount, readFiscalYear, readLandCertificate, readTaxReceipt, type Reading } from "./landPapers";

import {
  DOC_META,
  createEmptyFields,
  type DocType,
  type ExtractedField,
} from "./docMeta";

export { DOC_META, createEmptyFields, type DocType, type ExtractedField };

export interface MatchedValue {
  value: string;
  line: LineResult | null;
  prefixStripped?: boolean;
  suffixStripped?: boolean;
}

const ENGLISH_SIDE_RE = /Govern?i?ment\s+of\s+Nepal|Citizens?\s*hip\s+Certificate\s+No/i;

const EMPTY_MATCH: MatchedValue = { value: "", line: null };

export interface ParsedDocument {
  docType: DocType;
  detectedAuto: boolean;
  fields: ExtractedField[];
  snappedCount: number;
  avgConfidence: number;
}

interface DocSignal {
  pattern: RegExp;
  weight: number;
}

const DOC_TYPE_SIGNALS: Record<DocType, DocSignal[]> = {
  citizenship: [
    // High-specificity document titles and issuing authorities
    { pattern: /नेपाली\s*नागरिकताको\s*प्रमाणपत्र|नागरिकताको\s*प्रमाण|Citizens?\s*hip\s+Certificate/i, weight: 10 },
    { pattern: /प्रशासन\s*का(?:र्?या?|या?र्?)लय/, weight: 8 },
    // Lower-weight body labels that may also appear on Lalpurja or tax documents
    { pattern: /ना\.?\s*प्र\.?\s*नं/, weight: 2 },
    { pattern: /स्थायी\s*[बव]ासस्थान/, weight: 2 },
  ],
  tax_clearance: [
    // High-specificity titles and revenue authorities
    { pattern: /कर\s*चुक्ता\s*प्रमाणपत्र|कर\s*चुक्ता|चुक्ता\s*प्रमाणपत्र/, weight: 10 },
    { pattern: /आन्तरिक\s*राजस्व\s*कार्यालय|करदाता\s*सेवा\s*कार्यालय|Inland\s+Revenue\s+Office/i, weight: 8 },
    // Medium-specificity tax clearance body labels
    { pattern: /स्थायी\s*लेखा/, weight: 5 },
    { pattern: /आयकर/, weight: 4 },
  ],
  tax_receipt: [
    // High-specificity receipt titles
    { pattern: /(?:सम्पत्ति(?:\s*तथा\s*भूमिकर)?|भूमिकर|मालपोत)\s*(?:कर\s*)?रसिद/, weight: 10 },
    // Medium-specificity receipt labels
    { pattern: /सम्पत्ति\s*कर|भूमिकर/, weight: 7 },
    { pattern: /रसिद/, weight: 6 },
    { pattern: /तिरो|कर\s*रकम/, weight: 4 },
    // Shared label across tax receipts and tax clearance certificates
    { pattern: /आर्थिक\s*[बव]र्ष/, weight: 1 },
  ],
  lalpurja: [
    // High-specificity land ownership titles and authorities
    { pattern: /जग्गाधनी\s*दर्ता\s*प्रमाण\s*पुर्जा|लालपुर्जा|प्रमाण\s*पुर्जा/, weight: 10 },
    { pattern: /मालपोत\s*कार्यालय/, weight: 8 },
    // Medium-specificity land ownership terms
    { pattern: /जग्गाधनी/, weight: 6 },
    { pattern: /नक्सा\s*सिट/, weight: 4 },
    // Shared label that also appears on property tax receipts
    { pattern: /कित्ता\s*नं/, weight: 2 },
  ],
};

const DOC_TYPE_ORDER: DocType[] = ["citizenship", "tax_clearance", "tax_receipt", "lalpurja"];
const HEADER_LINE_COUNT = 4;
const HEADER_BOOST_MULTIPLIER = 1.5;

/** Auto-detect which of the 4 official document types the OCR lines belong to. */
export function detectDocType(lines: LineResult[]): DocType {
  if (lines.length === 0) return "citizenship";
  const sorted = [...lines].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  const headerText = sorted
    .slice(0, HEADER_LINE_COUNT)
    .map((l) => l.text)
    .join("\n");
  const fullText = sorted.map((l) => l.text).join("\n");

  let bestType: DocType = "citizenship";
  let bestScore = 0;

  for (const docType of DOC_TYPE_ORDER) {
    let score = 0;
    for (const signal of DOC_TYPE_SIGNALS[docType]) {
      if (signal.pattern.test(headerText)) {
        score += signal.weight * HEADER_BOOST_MULTIPLIER;
      } else if (signal.pattern.test(fullText)) {
        score += signal.weight;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestType = docType;
    }
  }

  return bestScore > 0 ? bestType : "citizenship";
}

function cleanVal(s: string): string {
  return s
    .replace(/^[:：.\-–—\s।]+/, "")
    .replace(/[:：.\s।]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripAfter(text: string, regex: RegExp): string {
  const m = text.match(regex);
  if (!m || m.index === undefined) return "";
  return cleanVal(text.slice(m.index + m[0].length));
}

// `\b` never matches after Devanagari, so the end of a Nepali label is checked with a lookahead.
const OTHER_FIELD_LABEL_RE =
  /^(?:लि[ङ्गङग]+|[बव]डा\s*नं?\.?|ना\.?\s*प्र\.?|ना\.?\s*कि\.?|जन्म\s*(?:स्थान|मिति)|स्थायी|जिल्ला|उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?|कित्ता\s*नं|सिट\s*नं|क्षेत्रफल|किसिम|मिति|रसिद\s*नं|आर्थिक\s*[बव]र्ष|दर्?ज[ाो]|(?:Sex|Ward\s*No|District|Date|Full\s*Name)\b)(?![\u0900-\u0963])/i;

/** A local-level type printed after its place name ("गोदावरी" + "गा.वि.स.") is part of the value. */
const LOCAL_LEVEL_SUFFIX_RE =
  /^(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|(?:उ\.?\s*)?(?:म\.?\s*)?न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)$/;

function mergeLineResults(lines: LineResult[], joinedValue: string): LineResult {
  if (lines.length === 1) return lines[0];
  const x0 = Math.min(...lines.map((l) => l.box[0]));
  const y0 = Math.min(...lines.map((l) => l.box[1]));
  const x1 = Math.max(...lines.map((l) => l.box[0] + l.box[2]));
  const y1 = Math.max(...lines.map((l) => l.box[1] + l.box[3]));
  const hasRecBox = lines.some((l) => l.recognitionBox !== undefined);
  let recognitionBox: Box | undefined;
  if (hasRecBox) {
    const recBoxes = lines.map((l) => l.recognitionBox ?? l.box);
    const rx0 = Math.min(...recBoxes.map((b) => b[0]));
    const ry0 = Math.min(...recBoxes.map((b) => b[1]));
    const rx1 = Math.max(...recBoxes.map((b) => b[0] + b[2]));
    const ry1 = Math.max(...recBoxes.map((b) => b[1] + b[3]));
    recognitionBox = [rx0, ry0, Math.max(0, rx1 - rx0), Math.max(0, ry1 - ry0)];
  }
  const totalChars = lines.reduce((n, l) => n + Math.max(1, Array.from(l.text.trim()).length), 0);
  const confidence =
    lines.reduce((n, l) => n + l.confidence * Math.max(1, Array.from(l.text.trim()).length), 0) /
    Math.max(1, totalChars);
  const hasRawConf = lines.some((l) => l.rawConfidence !== undefined);
  const rawConfidence = hasRawConf
    ? lines.reduce(
        (n, l) => n + (l.rawConfidence ?? l.confidence) * Math.max(1, Array.from(l.text.trim()).length),
        0
      ) / Math.max(1, totalChars)
    : undefined;
  const hasPadTta = lines.some((l) => l.usedPadTta !== undefined);
  const usedPadTta = hasPadTta ? lines.some((l) => Boolean(l.usedPadTta)) : undefined;
  const review =
    lines.some((l) => Boolean(l.review)) || confidence < REVIEW_CONFIDENCE_THRESHOLD;

  return {
    box: [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)],
    ...(recognitionBox ? { recognitionBox } : {}),
    text: joinedValue,
    confidence,
    ...(rawConfidence !== undefined ? { rawConfidence } : {}),
    ...(usedPadTta !== undefined ? { usedPadTta } : {}),
    review,
    ms: lines.reduce((n, l) => n + l.ms, 0),
  };
}

const centerY = (l: LineResult): number => l.box[1] + l.box[3] / 2;

/** Orders boxes by printed row, then left to right, so a value one pixel higher than its label
 *  does not end up before it. */
function sortByRow(lines: LineResult[]): LineResult[] {
  const rows: LineResult[][] = [];
  for (const line of [...lines].sort((a, b) => centerY(a) - centerY(b))) {
    const row = rows[rows.length - 1];
    const first = row?.[0];
    if (first && centerY(line) - centerY(first) <= 0.35 * Math.min(line.box[3], first.box[3])) row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box[0] - b.box[0]));
}

/** Keeps the boxes on the anchor's own row. Padded boxes overlap the rows above and below, so a box
 *  that lines up better with another label left of it belongs to that label. */
function sameRow(anchor: LineResult, nearby: LineResult[], all: LineResult[]): LineResult[] {
  const acy = centerY(anchor);
  const labels = all.filter(
    (l) =>
      l !== anchor &&
      Math.abs(l.box[0] - anchor.box[0]) <= Math.max(60, anchor.box[3] * 2) &&
      Math.abs(centerY(l) - acy) > 0.4 * Math.min(l.box[3], anchor.box[3])
  );
  const own = nearby.filter((o) => {
    const dy = Math.abs(centerY(o) - acy);
    return !labels.some((l) => Math.abs(centerY(o) - centerY(l)) < dy);
  });
  if (own.length < 2) return own;
  const closest = own.reduce((a, b) => (Math.abs(centerY(b) - acy) < Math.abs(centerY(a) - acy) ? b : a));
  return own.filter(
    (o) => Math.abs(centerY(o) - centerY(closest)) <= 0.5 * Math.min(o.box[3], closest.box[3])
  );
}

/** Keeps "गा.वि.स." with the place when that is the only level printed in its label. Without it a former
 *  V.D.C. would be translated as the municipality that later took its name. */
function withVdc(match: MatchedValue): string {
  const label = match.value ? (match.line?.text.split(match.value)[0] ?? "") : "";
  const isVdc = /गा\.?\s*[बव]ि\.?\s*स/.test(label) && !/न\.?\s*पा|पालिका/.test(label);
  return isVdc && !/गा\.?\s*[बव]ि|पालिका/.test(match.value) ? `${match.value} गा.वि.स.` : match.value;
}

/** Several people's certificates are often scanned on one page. Fields describe the first one only,
 *  so a value missing there is never filled in from someone else's card. */
function firstCertificate(lines: LineResult[]): LineResult[] {
  const nextCard = (from: number, to: number, start: RegExp): number => {
    let seen = 0;
    for (let i = from; i < to; i++) if (start.test(lines[i].text.trim()) && ++seen === 2) return i;
    return to;
  };
  const back = lines.findIndex((l) => ENGLISH_SIDE_RE.test(l.text));
  const frontEnd = back >= 0 ? back : lines.length;
  return [
    ...lines.slice(0, nextCard(0, frontEnd, /^नेपाल[ीिा]?\s*नागरिकताको\s*प्रमाण\S*$/)),
    ...lines.slice(frontEnd, nextCard(frontEnd, lines.length, /^Citizens?\s*hip\s+Certificate\s+No/i)),
  ];
}

function findRightValue(anchor: LineResult, all: LineResult[]): MatchedValue {
  const [ax, ay, aw, ah] = anchor.box;
  if (!aw && !ah) return EMPTY_MATCH;
  const acy = ay + ah / 2;
  const axEnd = ax + aw;
  const nearby = all.filter((o) => {
    if (o === anchor) return false;
    const [ox, oy, ow, oh] = o.box;
    if (!ow && !oh) return false;
    const ocy = oy + oh / 2;
    const maxH = Math.max(ah, oh, 12);
    return Math.abs(ocy - acy) <= maxH * 0.95 && ox >= axEnd - 24 && ox - axEnd <= Math.max(480, ah * 22);
  });
  const cands = sameRow(anchor, nearby, all).sort((a, b) => a.box[0] - b.box[0]);

  const collected: string[] = [];
  const collectedLines: LineResult[] = [];
  let prevEnd = axEnd;
  let prevMaxH = Math.max(ah, 12);

  for (const cand of cands) {
    const text = cand.text.trim();
    if (!text) continue;
    // Skip standalone punctuation boxes like ":" between label and value
    if (/^[:：\-–—]+$/.test(text)) {
      prevEnd = Math.max(prevEnd, cand.box[0] + cand.box[2]);
      continue;
    }
    const isPlaceSuffix = collected.length > 0 && LOCAL_LEVEL_SUFFIX_RE.test(text);
    const isLabel = !isPlaceSuffix && (OTHER_FIELD_LABEL_RE.test(text) || /[:：]\s*$/.test(text));
    if (isLabel) break;

    const [ox, , ow, oh] = cand.box;
    const maxH = Math.max(prevMaxH, oh, 12);
    if (collected.length > 0) {
      const gap = ox - prevEnd;
      if (gap > Math.max(80, maxH * 3.5)) break;
    }

    collected.push(text);
    collectedLines.push(cand);
    prevEnd = Math.max(prevEnd, ox + ow);
    prevMaxH = maxH;
  }

  if (!collected.length) return EMPTY_MATCH;
  const value = cleanVal(collected.join(" "));
  return value ? { value, line: mergeLineResults(collectedLines, value) } : EMPTY_MATCH;
}

function matchVal(
  lines: LineResult[],
  regex: RegExp,
  cutRegex?: RegExp,
  accept?: (value: string) => boolean
): MatchedValue {
  for (const l of lines) {
    if (regex.test(l.text)) {
      let v = stripAfter(l.text, regex);
      let srcLine: LineResult | null = v ? l : null;
      let prefixStripped = Boolean(v) && v !== l.text.trim();
      let suffixStripped = false;
      if (!v) {
        const right = findRightValue(l, lines);
        v = right.value;
        srcLine = right.line;
        prefixStripped = false;
      }
      if (cutRegex) {
        const beforeCut = v;
        v = cleanVal(v.replace(cutRegex, ""));
        if (v !== beforeCut) suffixStripped = true;
      }
      if (v && (!accept || accept(v))) {
        return {
          value: v,
          line: srcLine ?? l,
          prefixStripped,
          suffixStripped,
        };
      }
    }
  }
  return EMPTY_MATCH;
}

/** Cards print XXX where there is nothing to state. The reader takes some of the letters for O, C or Y. */
function plainBlank(value: string): string {
  return /^(?=.*x)[xocyk]{3,5}$/i.test(value.trim()) ? "XXX" : value;
}

function firstMatch(...cands: MatchedValue[]): MatchedValue {
  for (const c of cands) {
    if (c.value) return c;
  }
  return EMPTY_MATCH;
}

/** The first reading that can be the field's value, as cleaned by `clean`. */
function firstValue(clean: (raw: string) => string, ...cands: MatchedValue[]): MatchedValue {
  for (const c of cands) {
    const value = c.value && clean(c.value);
    if (value) return { ...c, value };
  }
  return EMPTY_MATCH;
}

function detectSubstringStripping(fullText: string, value: string): { prefixStripped: boolean; suffixStripped: boolean } {
  const full = fullText.trim();
  const val = value.trim();
  if (!full || !val || full === val) {
    return { prefixStripped: false, suffixStripped: false };
  }
  const idx = full.indexOf(val);
  if (idx === -1) {
    return { prefixStripped: false, suffixStripped: false };
  }
  return {
    prefixStripped: full.slice(0, idx).trim().length > 0,
    suffixStripped: full.slice(idx + val.length).trim().length > 0,
  };
}

interface TableCellMatch {
  value: string;
  cell: TableCellResult | null;
}

function unionBoxes(boxes: readonly Box[]): Box | undefined {
  if (boxes.length === 0) return undefined;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    if (b[0] < x0) x0 = b[0];
    if (b[1] < y0) y0 = b[1];
    if (b[0] + b[2] > x1) x1 = b[0] + b[2];
    if (b[1] + b[3] > y1) y1 = b[1] + b[3];
  }
  if (!Number.isFinite(x0)) return undefined;
  return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
}

function lineFromTableCells(cells: readonly TableCellResult[], joinedValue: string): LineResult | null {
  if (cells.length === 0) return null;
  const allBoxes: Box[] = [];
  const recBoxes: Box[] = [];
  let hasRecBox = false;
  for (const cell of cells) {
    const cellCropUnion = cell.cropBoxes && cell.cropBoxes.length > 0 ? unionBoxes(cell.cropBoxes) : undefined;
    if (cellCropUnion) {
      allBoxes.push(cellCropUnion);
    } else if (cell.recognitionBox) {
      allBoxes.push(cell.recognitionBox);
    }
    if (cell.recognitionBox) {
      hasRecBox = true;
      recBoxes.push(cell.recognitionBox);
    } else if (cellCropUnion) {
      recBoxes.push(cellCropUnion);
    }
  }
  const box = unionBoxes(allBoxes);
  if (!box) return null;
  const recognitionBox = hasRecBox ? unionBoxes(recBoxes) : undefined;

  const confCells = cells.filter((c) => typeof c.confidence === "number");
  const hasConf = confCells.length > 0;
  const totalConfWeight = confCells.reduce((n, c) => n + Math.max(1, Array.from(c.text.trim()).length), 0);
  const confidence = hasConf
    ? confCells.reduce((n, c) => n + (c.confidence as number) * Math.max(1, Array.from(c.text.trim()).length), 0) /
      Math.max(1, totalConfWeight)
    : 1;

  const hasRawConf = cells.some((c) => c.rawConfidence !== undefined);
  const rawConfCells = hasRawConf
    ? cells.filter((c) => typeof (c.rawConfidence ?? c.confidence) === "number")
    : [];
  const totalRawWeight = rawConfCells.reduce((n, c) => n + Math.max(1, Array.from(c.text.trim()).length), 0);
  const rawConfidence =
    hasRawConf && rawConfCells.length > 0
      ? rawConfCells.reduce(
          (n, c) => n + ((c.rawConfidence ?? c.confidence) as number) * Math.max(1, Array.from(c.text.trim()).length),
          0
        ) / Math.max(1, totalRawWeight)
      : undefined;

  const hasPadTta = cells.some((c) => c.usedPadTta !== undefined);
  const usedPadTta = hasPadTta ? cells.some((c) => Boolean(c.usedPadTta)) : undefined;

  const hasReview = cells.some((c) => c.review !== undefined) || hasConf;
  const review = hasReview
    ? cells.some((c) => Boolean(c.review)) || (hasConf && confidence < REVIEW_CONFIDENCE_THRESHOLD)
    : undefined;

  return {
    box,
    ...(recognitionBox ? { recognitionBox } : {}),
    text: joinedValue,
    confidence,
    ...(rawConfidence !== undefined ? { rawConfidence } : {}),
    ...(usedPadTta !== undefined ? { usedPadTta } : {}),
    ...(review !== undefined ? { review } : {}),
    ms: 0,
    isTableCell: true,
  };
}

function tableOrLine(
  tableMatch: string | TableCellMatch | readonly TableCellMatch[] | null,
  lineMatch: MatchedValue,
  sorted: LineResult[]
): MatchedValue {
  let tableVal = "";
  let tableCells: TableCellResult[] = [];
  if (typeof tableMatch === "string") {
    tableVal = tableMatch;
  } else if (tableMatch && "value" in tableMatch) {
    tableVal = tableMatch.value;
    if (tableMatch.cell) tableCells = [tableMatch.cell];
  } else if (tableMatch) {
    tableVal = tableMatch.map((m) => m.value).join(", ");
    tableCells = tableMatch.map((m) => m.cell).filter((c): c is TableCellResult => c !== null);
  }

  if (tableVal) {
    const trimmed = tableVal.trim();
    const matchedLine =
      sorted.find((l) => l.text.trim() === trimmed) ??
      sorted.find((l) => l.text.includes(trimmed)) ??
      lineFromTableCells(tableCells, trimmed) ??
      lineMatch.line;
    const flags = matchedLine ? detectSubstringStripping(matchedLine.text, trimmed) : undefined;
    return { value: tableVal, line: matchedLine, ...(flags ?? {}) };
  }
  return lineMatch;
}

function matchRegexInLines(lines: LineResult[], joined: string, regex: RegExp): MatchedValue {
  for (const l of lines) {
    const m = l.text.match(regex);
    if (m?.[0]) {
      return { value: m[0], line: l, ...detectSubstringStripping(l.text, m[0]) };
    }
  }
  const jm = joined.match(regex);
  if (jm?.[0]) {
    const hit = lines.find((l) => l.text.includes(jm[0])) ?? null;
    const flags = hit ? detectSubstringStripping(hit.text, jm[0]) : undefined;
    return { value: jm[0], line: hit, ...(flags ?? {}) };
  }
  return EMPTY_MATCH;
}

function provenanceFrom(
  line: LineResult | null | undefined,
  initialRawOcr?: string,
  stripFlags?: { prefixStripped?: boolean; suffixStripped?: boolean }
): Partial<ExtractedField> {
  const prov: Partial<ExtractedField> = {};
  const raw = (initialRawOcr ?? "").trim();
  if (line) {
    prov.sourceBox = line.box;
    if (line.recognitionBox) prov.sourceRecognitionBox = line.recognitionBox;
    prov.sourceConfidence = line.confidence;
    if (line.rawConfidence !== undefined) prov.sourceRawConfidence = line.rawConfidence;
    if (line.usedPadTta !== undefined) prov.sourceUsedPadTta = line.usedPadTta;
    if (line.review !== undefined) prov.sourceReview = line.review;
    const fullLine = line.text.trim();
    if (fullLine) prov.sourceLineText = fullLine;
    const inferred = detectSubstringStripping(fullLine, raw);
    const prefixStripped =
      stripFlags?.prefixStripped !== undefined ? stripFlags.prefixStripped : inferred.prefixStripped;
    const suffixStripped =
      stripFlags?.suffixStripped !== undefined ? stripFlags.suffixStripped : inferred.suffixStripped;
    prov.sourcePrefixStripped = prefixStripped;
    prov.sourceSuffixStripped = suffixStripped;
  }
  if (raw) prov.initialRawOcr = raw;
  return prov;
}

/** Expands tbl.cells rowSpan/colSpan into a bounds-safe 2D grid without mutating tbl.grid. */
function resolveTableGrid(tbl: TableResult): {
  grid: string[][];
  cellGrid: (TableCellResult | null)[][];
} {
  const rows = Math.max(tbl.rows || 0, tbl.grid.length);
  const cols = Math.max(
    tbl.cols || 0,
    tbl.grid.reduce((max, r) => Math.max(max, r.length), 0)
  );
  const cellGrid: (TableCellResult | null)[][] = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => null)
  );
  if (!rows || !cols || !tbl.cells || tbl.cells.length === 0) {
    return { grid: tbl.grid, cellGrid };
  }

  const grid: string[][] = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => tbl.grid[r]?.[c] ?? "")
  );
  for (const cell of tbl.cells) {
    const text = (cell.text || tbl.grid[cell.row]?.[cell.col] || "").trim();
    const rStart = Math.max(0, cell.row);
    const cStart = Math.max(0, cell.col);
    const rEnd = Math.min(rows, cell.row + Math.max(1, cell.rowSpan || 1));
    const cEnd = Math.min(cols, cell.col + Math.max(1, cell.colSpan || 1));
    for (let r = rStart; r < rEnd; r++) {
      for (let c = cStart; c < cEnd; c++) {
        if (!cellGrid[r][c]) cellGrid[r][c] = cell;
        if (text && !grid[r][c]) grid[r][c] = text;
      }
    }
  }
  return { grid, cellGrid };
}

const SUMMARY_ROW_LABEL_RE = /^(?:जम्मा|कुल(?:\s*रकम)?|योग|total|grand\s*total)(?:$|\s|[:：\-])/i;

/** Collects all non-empty cell values and their source TableCellResult beneath a matching column header. */
function findTableMatchesByHeader(
  tables: TableResult[],
  headerRegex: RegExp,
  options?: { skipSummaryRows?: boolean; dedupe?: boolean }
): TableCellMatch[] {
  const skipSummary = options?.skipSummaryRows ?? false;
  const dedupe = options?.dedupe ?? false;
  const matches: TableCellMatch[] = [];
  const seen = new Set<string>();

  for (const tbl of tables) {
    const { grid, cellGrid } = resolveTableGrid(tbl);
    for (let r = 0; r < grid.length - 1; r++) {
      const row = grid[r];
      for (let c = 0; c < row.length; c++) {
        const headerCell = row[c] ?? "";
        if (!headerRegex.test(headerCell)) continue;
        const headerVal = cleanVal(headerCell);
        for (let nr = r + 1; nr < grid.length; nr++) {
          const dataRow = grid[nr] ?? [];
          if (skipSummary && dataRow.some((cell, ci) => ci < c && SUMMARY_ROW_LABEL_RE.test(cleanVal(cell ?? "")))) {
            continue;
          }
          const val = cleanVal(dataRow[c] ?? "");
          if (!val || val === headerVal || headerRegex.test(val)) continue;
          if (skipSummary && SUMMARY_ROW_LABEL_RE.test(val)) continue;
          if (dedupe) {
            if (seen.has(val)) continue;
            seen.add(val);
          }
          matches.push({ value: val, cell: cellGrid[nr]?.[c] ?? null });
        }
        if (matches.length > 0) return matches;
      }
    }
  }
  return matches;
}

/** Collects all non-empty cell values beneath a matching column header across detected tables. */
export function findTableValuesByHeader(
  tables: TableResult[],
  headerRegex: RegExp,
  options?: { skipSummaryRows?: boolean; dedupe?: boolean }
): string[] {
  return findTableMatchesByHeader(tables, headerRegex, options).map((m) => m.value);
}

/** Finds the first cell match directly beneath a matching column header in any detected table. */
function findTableMatchByHeader(tables: TableResult[], headerRegex: RegExp): TableCellMatch | null {
  return findTableMatchesByHeader(tables, headerRegex)[0] ?? null;
}

/** Queries structured tables for all matches under a matching column header, falling back to key->right value. */
function matchTableFieldAllMatches(
  tables: TableResult[],
  regex: RegExp,
  options?: { skipSummaryRows?: boolean; dedupe?: boolean }
): TableCellMatch[] {
  if (!tables.length) return [];
  const below = findTableMatchesByHeader(tables, regex, options);
  if (below.length > 0) return below;
  const right = findTableMatchRight(tables, regex);
  return right ? [right] : [];
}

/** Normalizes a single or multi-row field value array while preserving exact single-row behavior. */
function normalizeMultiFieldValues(
  fieldKey: string,
  values: string[],
  context?: { district?: string },
  englishJoiner = ", "
) {
  if (values.length <= 1) {
    return normalizeFieldValue(fieldKey, values[0] ?? "", context).patch;
  }
  const normalized = values.map((v) => normalizeFieldValue(fieldKey, v, context).patch);
  return {
    nepali: normalized.map((n) => n.nepali).filter(Boolean).join(", "),
    english: normalized.map((n) => n.english).filter(Boolean).join(englishJoiner),
    snapped: normalized.some((n) => n.snapped),
    badge: normalized.find((n) => n.badge)?.badge,
  };
}

/** Finds a cell match to the right of a matching label cell in a key-value table row. */
function findTableMatchRight(tables: TableResult[], labelRegex: RegExp): TableCellMatch | null {
  for (const tbl of tables) {
    const { grid, cellGrid } = resolveTableGrid(tbl);
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c] ?? "";
        if (labelRegex.test(cell)) {
          const inline = stripAfter(cell, labelRegex);
          if (inline) return { value: inline, cell: cellGrid[r]?.[c] ?? null };
          const labelVal = cleanVal(cell);
          for (let nc = c + 1; nc < row.length; nc++) {
            const val = cleanVal(row[nc] ?? "");
            if (val && val !== labelVal && !labelRegex.test(val)) {
              return { value: val, cell: cellGrid[r]?.[nc] ?? null };
            }
          }
        }
      }
    }
  }
  return null;
}

/** Queries structured table grids first (column header -> below cell, then key -> right cell). */
function matchTableFieldMatch(tables: TableResult[], regex: RegExp): TableCellMatch | null {
  if (!tables.length) return null;
  return findTableMatchByHeader(tables, regex) ?? findTableMatchRight(tables, regex);
}

/** Finds a numeric total from a summary row (e.g. "जम्मा" / "कुल") by reading the rightmost numeric cell. */
function findTableSummaryTotalMatch(tables: TableResult[], labelRegex: RegExp): TableCellMatch | null {
  for (const tbl of tables) {
    const { grid, cellGrid } = resolveTableGrid(tbl);
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r];
      const labelIdx = row.findIndex((c) => labelRegex.test(c ?? ""));
      if (labelIdx >= 0) {
        for (let c = row.length - 1; c > labelIdx; c--) {
          const val = cleanVal(row[c] ?? "");
          if (/[०-९0-9]/.test(val)) return { value: val, cell: cellGrid[r]?.[c] ?? null };
        }
      }
    }
  }
  return null;
}

const joinAmount = (value: string) => value.replace(/([०-९0-9])\s+(?=[०-९0-9]{2},)/g, "$1");

/** Column headers and other labels that a label search can pick up as the value next to it. */
const HEADER_WORDS_RE = /किसि?म|वर्ग|कित्ता|शीट|सिट|जग्गाको|हकहिस्सा|नागरि?कता|विवरण|कैफियत|मूल्य|सम्पत्ति|भू?मी?िकर/;
const notHeader = (value: string) => (HEADER_WORDS_RE.test(value) || value.length > 60 ? "" : value.replace(/^[\s/.:\-]+/, ""));
const plotNumber = (value: string) =>
  /[०-९0-9]/.test(value) && !/[\u0900-\u0963]{4,}/.test(value) ? value : "";

/** The value from the paper's own layout, or else the one found by its label if it can be this field's. */
function layoutOrLabel(layout: Reading, label: MatchedValue, clean: (raw: string) => string): MatchedValue {
  if (layout.value) {
    const flags = layout.line ? detectSubstringStripping(layout.line.text, layout.value) : undefined;
    return { ...layout, ...(flags ?? {}) };
  }
  return firstValue(clean, label);
}

const BACK_NUMBER_RE = /Citizens?\s*hip\s*Certificate\s*No\.?\s*[:：\-]?/i;

export function parseDocument(
  lines: LineResult[],
  forcedType?: DocType,
  tables: TableResult[] = []
): ParsedDocument {
  const allLines = sortByRow(lines);
  const sorted = allLines;
  const autoType = detectDocType(sorted);
  const docType = forcedType || autoType;
  const avgConfidence = sorted.length
    ? Math.round((sorted.reduce((acc, l) => acc + l.confidence, 0) / sorted.length) * 100)
    : 0;

  let fields: ExtractedField[] = [];

  if (docType === "citizenship") {
    const sorted = firstCertificate(allLines);
    const joined = sorted.map((l) => l.text).join(" ");
    // A back read on its own names the officer the same way a front names the holder.
    const onlyBack = sideOf(sorted) === "back" && marksIn(sorted, FRONT_MARKS).length < 2;
    const nepaliBack = onlyBack ? sorted : [];

    // Locate Nepali front vs English back vs Officer block
    const backIdx = sorted.findIndex((l) => ENGLISH_SIDE_RE.test(l.text));
    const frontLines = repairCardLabels(
      // Abbreviation dots are printed as small rings on newer cards.
      (onlyBack ? [] : backIdx >= 0 ? sorted.slice(0, backIdx) : sorted).map((l) =>
        /[°॰]/.test(l.text) ? { ...l, text: l.text.replace(/[°॰]/g, ".") } : l
      )
    );
    const backLines = onlyBack ? sorted : backIdx >= 0 ? sorted.slice(backIdx) : [];
    const issuerIdx = sorted.findIndex((l) => /(?:जारी\s*गर्ने|प्रमाण\S*\s*दिने)\s*अधिकारी|प्रमाण\s*-?\s*पत्र[\s,]*ज[ाो]री\s*गर्ने/.test(l.text));
    const officerIdx =
      issuerIdx >= 0
        ? issuerIdx
        : sorted.findIndex((l) => /जारी\s*ग[र्र]?ने\s*अधिकार|अधिकारिको|प्रशासकीय\s*अधिकृत/.test(l.text));
    const officerLines = (officerIdx >= 0 ? sorted.slice(Math.max(0, officerIdx - 1)) : []).filter(
      (l) => !/पतिको|पत्नी|[बव]ा[बव]ुको|आमाको|बाहक/.test(l.text)
    );

    // Citizenship No. (Nepali front or English back)
    // The holder's number is printed above the father's row, which has its own number.
    const hasDigit = (v: string) => /[०-९0-9]/.test(v);
    const firstFatherIdx = frontLines.findIndex((l) => /[बव]ा[बव][ु्]?को\s*नाम/.test(l.text));
    const fatherTop = firstFatherIdx >= 0 ? frontLines[firstFatherIdx] : null;
    const holderLines = fatherTop
      ? frontLines.filter((l) => centerY(l) < centerY(fatherTop) - 0.5 * fatherTop.box[3])
      : frontLines;
    const noMatch = firstValue(
      cardNumber,
      matchVal(holderLines, /ना\.?\s*प्र\.?\s*नं?\.?\s*[:：\-/]?/, undefined, hasDigit),
      matchVal(backLines, BACK_NUMBER_RE, /\s*S[eo][xc]\b.*$/i),
      matchVal(nepaliBack, /ना\.?\s*प्र\.?\s*प\.?\s*नं?\.?\s*[:：]?\s*-?/, undefined, hasDigit),
      matchRegexInLines(sorted, joined, /[०-९0-9]{1,3}[-/][०-९0-9]{1,3}[-/][०-९0-9]{2,4}[-/][०-९0-9]{2,6}/),
      matchRegexInLines(holderLines, "", /(?<![०-९0-9/-])[०-९0-9]{2,6}\/[०-९0-9]{2,6}(?![०-९0-9/-])/)
    );
    // Old cards have the number alone, beside or just below the title.
    const cardTitle = frontLines.find((l) => TITLE.test(l.text.trim()));
    const loneNo =
      noMatch.value || !cardTitle
        ? null
        : frontLines.find(
            (l) =>
              /^[०-९]{2,7}$/.test(l.text.trim()) &&
              l.box[0] + l.box[2] <= cardTitle.box[0] + cardTitle.box[2] * 0.25 &&
              Math.abs(centerY(l) - centerY(cardTitle)) <= 2 * cardTitle.box[3]
          );
    // The English side repeats the number. Where the two differ, the clearer line is taken and the other kept for checking.
    const backNoMatch = noMatch.value ? firstValue(cardNumber, matchVal(backLines, BACK_NUMBER_RE, /\s*S[eo][xc]\b.*$/i)) : EMPTY_MATCH;
    const plainNo = (v: string) => neDigitsToAscii(v).replace(/[^0-9]/g, "");
    const sidesDiffer =
      noMatch.line !== backNoMatch.line &&
      plainNo(noMatch.value).length === 11 &&
      plainNo(backNoMatch.value).length === 11 &&
      plainNo(noMatch.value) !== plainNo(backNoMatch.value);
    const backNoClearer = sidesDiffer && (backNoMatch.line?.confidence ?? 0) > (noMatch.line?.confidence ?? 0);
    const noSource = backNoClearer ? backNoMatch : noMatch;
    const otherNo = sidesDiffer ? neDigitsToAscii((backNoClearer ? noMatch : backNoMatch).value) : undefined;
    const rawNo = noSource.value || (loneNo?.text.trim() ?? "");

    // Holder Full Name (Nepali front + English back exact spelling)
    const nameNeMatch = firstValue(cardName, onlyBack ? matchVal(sorted, /बाहक\S*\s*नाम\s*[:：\-]?/) : matchVal(
      frontLines.filter((l) => !/([बव]ा[बव]ु?को|आमाको|पतिको|पत्नी|अधिकार(?!ी(?!को)))/.test(l.text)),
      /नाम\s*,?\s*थर\s*[:：\-;.]?/,
      /लि[ङ्गङग]+.*$/
    ));
    const nameEnMatch = matchVal(backLines, /Fu\w{1,2}\s*Name\s*[:：.\-]*/i);
    const rawNameNe = nameNeMatch.value;
    // The reader sometimes sees the first letter twice. Names do start with two vowels, as in "Aarati".
    const rawNameEn = nameEnMatch.value.replace(/^([b-df-hj-np-tv-z])\1/i, "$1");
    const nameSourceLine = nameNeMatch.line ?? nameEnMatch.line;

    // Sex (Nepali front or English back)
    const sexMatch = firstValue(
      cardSex,
      matchVal(frontLines, /लि[ङ्गङग]+\s*[:：\-]?/),
      matchVal(backLines, /Sex\s*[:：\-]?/i)
    );
    const rawSex = sexMatch.value;

    // Date of Birth (Nepali B.S. + English back A.D.) — strictly validate date/year so address lines are never grabbed
    const isDateLike = (s: string) => /(?:साल|महिना|गते|(?:२०|१९|20|19)[०-९0-9]{2}|[०-९0-9]{2,4}[-/.][०-९0-9]{1,2})/.test(s);
    const dobCand = matchVal(frontLines, /जन्म\s*मिति\s*[:：\-]?/);
    const dobMatch = firstMatch(
      isDateLike(dobCand.value) ? dobCand : EMPTY_MATCH,
      onlyBack ? EMPTY_MATCH : matchRegexInLines(sorted, joined, /साल\s*[:：]?\s*[०-९0-9]{4}\s*महिना\s*[:：]?\s*\S+\s*गते\s*[:：]?\s*[०-९0-9]{1,2}/),
      onlyBack ? EMPTY_MATCH : matchRegexInLines(sorted, joined, /(?:२०|१९|20|19)[०-९0-9]{2}[-/.][०-९0-9]{1,2}[-/.][०-९0-9]{1,2}/)
    );
    // Older cards print "२०४६ साल ०५ महिना १९ गते", with each word after its number.
    const oldDob = dobMatch.value.match(/^[^०-९0-9]*([०-९0-9]{4})\s*साल[\s.]*([०-९0-9]{1,2})/u);
    const oldDay = oldDob && dobMatch.line
      ? frontLines
          .filter((l) => Math.abs(centerY(l) - centerY(dobMatch.line!)) < dobMatch.line!.box[3])
          .map((l) => l.text.match(/महिना[\s.]*([०-९0-9]{1,2})(?![०-९0-9])/)?.[1])
          .find(Boolean)
      : null;
    const rawDob = oldDob ? `साल: ${oldDob[1]} महिना: ${oldDob[2]}${oldDay ? ` गते: ${oldDay}` : ""}` : cardDate(dobMatch.value);
    const backJoined = backLines.map((l) => l.text).join(" ");
    const backDobMatch = backJoined.match(/Ye\s*ar\s*[:.\-\s]*(\d{4}).*?Month\s*[:.\-\s]*([A-Za-z0-9]+).*?Day\s*[:.\-\s]*(\d{1,2})/i);
    const backDobAd = backDobMatch
      ? `${backDobMatch[1]}-${backDobMatch[2].toUpperCase()}-${backDobMatch[3].padStart(2, "0")} A.D.`
      : "";

    // Separate Birth Place vs Permanent Address vertically (front & back)
    const birthIdx = frontLines.findIndex((l) => /जन्म\s*स्थान/.test(l.text));
    const permIdx = frontLines.findIndex((l) => /स्थायी\s*([बव]ासस्थान|ठेगाना)?/.test(l.text));
    const permLines = permIdx >= 0 ? frontLines.slice(permIdx, permIdx + 6) : frontLines;
    const birthLines = birthIdx >= 0 ? frontLines.slice(birthIdx, permIdx > birthIdx ? permIdx : birthIdx + 4) : [];

    const backBirthIdx = backLines.findIndex((l) => /Birth\s*Place/i.test(l.text));
    const backPermIdx = backLines.findIndex((l) => /Per?manent\s*Address/i.test(l.text));
    const backBirthLines = backBirthIdx >= 0 ? backLines.slice(backBirthIdx, backPermIdx > backBirthIdx ? backPermIdx : backBirthIdx + 4) : [];
    const backPermLines = backPermIdx >= 0 ? backLines.slice(backPermIdx, backPermIdx + 4) : [];

    const MUN_LABEL_NE_RE =
      /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?/;
    const MUN_LABEL_EN_RE =
      /(?:Sub-?Metropolitan(?:\s*City)?|Metropolitan(?:\s*City)?|Rural\s*Municipality|Municipality|V\.?D\.?C\.?)\s*[:：\-]?/i;

    const WARD_EN_RE = /\s*W{1,2}a[rn]d\b.*$/i;

    const birthDistMatch = firstMatch(
      matchVal(birthLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/),
      matchVal(backBirthLines, /District\s*[:：\-]?/i)
    );
    const rawBirthDist = birthDistMatch.value;
    const birthMunMatch = firstValue(
      cardPlace,
      matchVal(birthLines, MUN_LABEL_NE_RE, /[बव]डा.*$/),
      matchVal(backBirthLines, MUN_LABEL_EN_RE, WARD_EN_RE)
    );
    const rawBirthMun = birthMunMatch.value;
    const birthWardMatch = firstValue(
      cardWard,
      matchVal(birthLines, /[बव]?डा\s*(?:नं?)?\.?\s*[:：\-]?/),
      matchVal(backBirthLines, /W{1,2}a[rn]d\s*No\.?\s*[:：\-]?/i)
    );
    const rawBirthWard = birthWardMatch.value;

    const distMatch = firstMatch(
      matchVal(permLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/),
      matchVal(backPermLines, /District\s*[:：\-]?/i),
      matchVal(frontLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/)
    );
    const rawDist = distMatch.value;
    const munMatch = firstValue(
      cardPlace,
      matchVal(permLines, MUN_LABEL_NE_RE, /[बव]डा.*$/),
      matchVal(backPermLines, MUN_LABEL_EN_RE, WARD_EN_RE),
      matchVal(frontLines, MUN_LABEL_NE_RE, /[बव]डा.*$/)
    );
    const rawMun = munMatch.value;
    const permWard = matchVal(permLines, /[बव]डा\s*(?:नं?)?\.?\s*[:：\-]?/);
    const wardMatch = firstValue(
      cardWard,
      permWard,
      matchVal(backPermLines, /W{1,2}a[rn]d\s*No\.?\s*[:：\-]?/i),
      permWard.value ? EMPTY_MATCH : matchVal(frontLines, /[बव]डा\s*(?:नं?)?\.?\s*[:：\-]?/)
    );
    const rawWard = wardMatch.value;

    // Family section (Father + CC No., Mother, Spouse)
    const fatherIdx = frontLines.findIndex((l) => /[बव]ा[बव][ु्]?को\s*नाम/.test(l.text));
    const fatherMatch = firstValue(cardName, matchVal(frontLines, /[बव]ा[बव][ु्]?को\s*नाम[\s,.]*(?:थर)?\s*[:：\-]?/));
    const fatherRowLines = fatherIdx >= 0 ? frontLines.slice(fatherIdx, fatherIdx + 3) : [];
    const fatherNoMatch = firstValue((raw) => (/^\s*x/i.test(raw) ? raw : cardNumber(raw)), matchVal(fatherRowLines, /ना\.?\s*प्र\.?\s*नं?\.?\s*[:：\-]?/));
    const rawFatherNo = plainBlank(fatherNoMatch.value);
    const motherMatch = firstValue(
      cardName,
      matchVal(frontLines, /आमाको\s*नाम[\s,.]*(?:थर)?\s*[:：\-]?/),
      fatherIdx >= 0
        ? matchVal(frontLines.slice(fatherIdx + 2, fatherIdx + 9), /को\s*नाम\s*थर\s*[:：.\-]?/)
        : EMPTY_MATCH
    );
    const spouseMatch = firstValue(cardName, matchVal(onlyBack ? sorted : frontLines, /(?:पति\s*\/?\s*पत्नीको|पतिको|पत्नीको)\s*नाम[\s,.]*(?:थर)?\s*[:：\-]?/));
    const rawSpouse = plainBlank(spouseMatch.value);

    // When both printed labels were lost, the two names between the birth date and the spouse are the parents, father first.
    const spouseLabel = frontLines.find((l) => /पत्नीको|पतिको/.test(l.text));
    const parents =
      !fatherMatch.value && !motherMatch.value && fatherIdx < 0 && dobMatch.line && spouseLabel
        ? frontLines.filter(
            (l) =>
              centerY(l) > centerY(dobMatch.line!) + 0.5 * dobMatch.line!.box[3] &&
              centerY(l) < centerY(spouseLabel) - 0.5 * spouseLabel.box[3] &&
              /^[\u0900-\u0963]{2,}(?:\s+[\u0900-\u0963]{2,}){1,3}$/.test(l.text.trim()) &&
              !/नाम|थर|ठेगाना|वडा|पालिका|जिल्ला|वंशज|मिति|स्थान/.test(l.text)
          )
        : [];
    const parentMatch = (i: number, read: MatchedValue): MatchedValue =>
      parents.length === 2 ? { value: parents[i].text.trim(), line: parents[i] } : read;
    const fatherRead = parentMatch(0, fatherMatch);
    const motherRead = parentMatch(1, motherMatch);
    const rawFather = plainBlank(fatherRead.value);
    const rawMother = plainBlank(motherRead.value);

    const typeFallbackLine = sorted.find((l) => /[बव]ंशज|वशज|तशज/.test(l.text)) ?? null;
    const typeMatch = firstValue(
      cardType,
      matchVal(sorted, /ना\.?\s*कि\.?\s*[:：,\-]?|किसिम\s*[:：\-]?|किसम\s*[:：\-]?/),
      typeFallbackLine ? { value: "वंशज", line: typeFallbackLine } : EMPTY_MATCH
    );
    const rawType = typeMatch.value;
    // The back asks the finder to hand the card in "at the nearest district administration office".
    const officeLineObj =
      frontLines.find((l) => /प्रशासन\s*का(?:र्?या?|या?र्?)लय(?!मा)/.test(l.text) && !/नजिक|प्रहरी/.test(l.text)) ?? null;
    // "प्रथम प्रतिलिपि" is often stamped over the start of the office name.
    const rawOffice = (officeLineObj?.text ?? "").replace(
      /^(?!.*(?:जिल्ला|इलाका)\s*प्रशासन).*प्रतिलिपि.*?(?=प्रशासन)/,
      "जिल्ला "
    );
    // The office name is printed in red and often lost, but its district is typed in black above the title.
    const titleIdx = frontLines.findIndex((l) => /नागरिकता/.test(l.text));
    const officeDistrict = frontLines
      .slice(0, Math.max(0, titleIdx))
      .map((line) => ({ line, ne: snapDistrict(line.text, { exactOnly: true }) }))
      .filter(({ ne }) => ne.meta)
      .map(({ line, ne }) => ({ line, ne: ne.nepali }))[0];
    const officerMatch = firstValue(cardName, matchVal(officerLines, /नाम\s*,?\s*(?:थर\s*[:：;.\-/]*|[:：][\-\s]*)/));
    const rawOfficer = officerMatch.value;
    const desigFallbackLine = officerLines.find((l) => /प्रशासकीय\s*अधिकृत/.test(l.text)) ?? null;
    const desigMatch = firstMatch(
      matchVal(officerLines, /दर्?ज[ाो]\s*[:：;.\-/]?/),
      desigFallbackLine ? { value: "प्रशासकीय अधिकृत", line: desigFallbackLine } : EMPTY_MATCH
    );
    const rawDesig = /[\u0904-\u0939A-Za-z]/.test(desigMatch.value) ? desigMatch.value : "";
    const issueMatch = firstMatch(
      matchVal(sorted, /जारी\s*मिति\s*[:：\-/]?/),
      // Old cards print only "मिति" under the officer.
      issuerIdx >= 0 ? matchVal(sorted.slice(issuerIdx), /^\s*मिति\s*[:：\-/]*/, undefined, (v) => /[०-९0-9]{4}/.test(v)) : EMPTY_MATCH
    );
    const rawIssue = cardDate(issueMatch.value);

    const titleCaseEn = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    const nameNorm = normalizeFieldValue("fullName", rawNameNe).patch;
    const finalNameEn = rawNameEn ? titleCaseEn(rawNameEn) : nameNorm.english;
    const fatherNorm = normalizeFieldValue("fatherName", rawFather).patch;
    const motherNorm = normalizeFieldValue("motherName", rawMother).patch;
    const spouseNorm = normalizeFieldValue("spouseName", rawSpouse).patch;
    const officerNorm = normalizeFieldValue("issuingOfficer", rawOfficer).patch;

    const birthDistNorm = normalizeFieldValue("birthDistrict", rawBirthDist).patch;
    const ownPlace = officePlace(rawOffice.replace(/^.*प्रशासन\s*का(?:र्?या?|या?र्?)लय/, "")) || officeDistrict?.ne;
    const distSource = rawDist || ownPlace || "";
    const distNorm = normalizeFieldValue("district", distSource).patch;
    const birthMunNorm = normalizeFieldValue("birthMunicipality", withVdc(birthMunMatch), {
      // A district that could not be placed says nothing about which places are near.
      district: birthDistNorm.badge ? birthDistNorm.english : distNorm.english,
    }).patch;
    const munNorm = normalizeFieldValue("municipality", withVdc(munMatch), {
      district: distNorm.english,
    }).patch;

    const convertedDobAd = bsToAd(rawDob);
    const dobAd = backDobAd || convertedDobAd;
    let dobMismatch = false;
    if (backDobAd && convertedDobAd) {
      const parsedBack = parseAdDate(backDobAd);
      const parsedConverted = parseAdDate(convertedDobAd);
      if (parsedBack && parsedConverted) {
        dobMismatch =
          parsedBack.year !== parsedConverted.year ||
          parsedBack.month !== parsedConverted.month ||
          parsedBack.day !== parsedConverted.day;
      } else {
        dobMismatch = backDobAd.trim().toLowerCase() !== convertedDobAd.trim().toLowerCase();
      }
    }
    const dobBadge = dobMismatch
      ? "B.S./A.D. Mismatch"
      : backDobAd && convertedDobAd
      ? "Front+Back"
      : backDobAd
      ? "Back A.D."
      : convertedDobAd
      ? "B.S. → A.D."
      : undefined;
    const dobEnglish = formatBsDateWithAd(rawDob, dobAd);

    const issueNorm = normalizeFieldValue("issueDate", rawIssue).patch;
    const sexNorm = normalizeFieldValue("sex", rawSex).patch;
    const ctzTypeNorm = normalizeFieldValue("citizenshipType", rawType || "वंशज").patch;
    const desigNorm = normalizeFieldValue("issuingDesignation", rawDesig).patch;
    // Without a district of its own the office is only assumed, and shown as not read.
    const districtOffice = !rawOffice || /जिल्ला\s*प्रशासन/.test(rawOffice);
    const officePlaceNe = ownPlace || (distNorm.badge ? distNorm.nepali : "");
    const officeSource =
      districtOffice && (rawOffice || officePlaceNe)
        ? `जिल्ला प्रशासन कार्यालय${officePlaceNe ? `, ${officePlaceNe}` : ""}`
        : rawOffice;
    const officeRead = districtOffice && !ownPlace ? undefined : (officeLineObj ?? officeDistrict?.line);
    const officeNorm = normalizeFieldValue("issuingOffice", officeSource, { district: distNorm.english }).patch;
    const ctzNoNorm = normalizeFieldValue("citizenshipNo", rawNo).patch;
    const birthWardNorm = normalizeFieldValue("birthWardNo", rawBirthWard).patch;
    const wardNorm = normalizeFieldValue("wardNo", rawWard).patch;
    const fatherNoNorm = normalizeFieldValue("fatherCitizenshipNo", rawFatherNo).patch;

    const nameMatch = nameNeMatch.line ? nameNeMatch : nameEnMatch;
    fields = [
      { key: "citizenshipNo", label: "Citizenship Certificate No.", labelNe: "ना.प्र.नं.", nepali: ctzNoNorm.nepali, english: ctzNoNorm.english, ...provenanceFrom(noSource.line ?? loneNo, rawNo, noSource.line ? noSource : undefined), otherSide: otherNo, group: "identity" },
      { key: "fullName", label: "Full Name", labelNe: "नाम थर", nepali: nameNorm.nepali, english: finalNameEn, snapped: nameNorm.snapped || !!rawNameEn, rawOcr: rawNameNe || rawNameEn, ...provenanceFrom(nameSourceLine, rawNameNe || rawNameEn, nameMatch), badge: rawNameEn ? "Front+Back" : undefined, group: "identity" },
      { key: "sex", label: "Sex", labelNe: "लिङ्ग", nepali: sexNorm.nepali, english: sexNorm.english, ...provenanceFrom(sexMatch.line, rawSex, sexMatch), group: "identity" },
      { key: "dateOfBirth", label: "Date of Birth", labelNe: "जन्म मिति", nepali: rawDob, english: dobEnglish, ...provenanceFrom(dobMatch.line, rawDob, dobMatch), badge: dobBadge, otherSide: dobMismatch ? convertedDobAd : undefined, group: "identity" },
      { key: "citizenshipType", label: "Citizenship Type", labelNe: "नागरिकताको किसिम", nepali: ctzTypeNorm.nepali || "वंशज", english: ctzTypeNorm.english || "Descent", ...provenanceFrom(typeMatch.line, rawType, typeMatch), group: "identity" },
      { key: "birthDistrict", label: "Birth Place (District)", labelNe: "जन्म स्थान (जिल्ला)", nepali: birthDistNorm.nepali || distNorm.nepali, english: birthDistNorm.english || distNorm.english, snapped: birthDistNorm.snapped, rawOcr: rawBirthDist, ...provenanceFrom(birthDistMatch.line ?? distMatch.line, rawBirthDist || rawDist, birthDistMatch.line ? birthDistMatch : distMatch), badge: birthDistNorm.badge || distNorm.badge, group: "address" },
      { key: "birthMunicipality", label: "Birth Place (VDC / Municipality)", labelNe: "जन्म स्थान (गा.वि.स. / न.पा.)", nepali: birthMunNorm.nepali || rawBirthMun, english: birthMunNorm.english, snapped: birthMunNorm.snapped, rawOcr: rawBirthMun, ...provenanceFrom(birthMunMatch.line, rawBirthMun, birthMunMatch), badge: birthMunNorm.badge, group: "address" },
      { key: "birthWardNo", label: "Birth Ward No.", labelNe: "जन्म वडा नं.", nepali: birthWardNorm.nepali, english: birthWardNorm.english, ...provenanceFrom(birthWardMatch.line, rawBirthWard, birthWardMatch), group: "address" },
      { key: "district", label: "Permanent District", labelNe: "स्थायी जिल्ला", nepali: distNorm.nepali, english: distNorm.english, snapped: distNorm.snapped, rawOcr: rawDist, ...provenanceFrom(distMatch.line ?? officeLineObj, rawDist, distMatch.line ? distMatch : undefined), badge: distNorm.badge, group: "address" },
      { key: "municipality", label: "Permanent Municipality / VDC", labelNe: "स्थायी न.पा. / गा.वि.स.", nepali: munNorm.nepali, english: munNorm.english, snapped: munNorm.snapped, rawOcr: rawMun, ...provenanceFrom(munMatch.line, rawMun, munMatch), badge: munNorm.badge, group: "address" },
      { key: "wardNo", label: "Permanent Ward No.", labelNe: "स्थायी वडा नं.", nepali: wardNorm.nepali, english: wardNorm.english, ...provenanceFrom(wardMatch.line, rawWard, wardMatch), group: "address" },
      { key: "fatherName", label: "Father's Full Name", labelNe: "बाबुको नाम थर", nepali: fatherNorm.nepali, english: fatherNorm.english, snapped: fatherNorm.snapped, rawOcr: rawFather, ...provenanceFrom(fatherRead.line, rawFather, fatherRead), group: "family" },
      { key: "fatherCitizenshipNo", label: "Father's C.C. No.", labelNe: "बाबुको ना.प्र.नं.", nepali: fatherNoNorm.nepali, english: fatherNoNorm.english, ...provenanceFrom(fatherNoMatch.line, rawFatherNo, fatherNoMatch), group: "family" },
      { key: "motherName", label: "Mother's Full Name", labelNe: "आमाको नाम थर", nepali: motherNorm.nepali, english: motherNorm.english, snapped: motherNorm.snapped, rawOcr: rawMother, ...provenanceFrom(motherRead.line, rawMother, motherRead), group: "family" },
      { key: "spouseName", label: "Spouse's Name", labelNe: "पति / पत्नीको नाम", nepali: spouseNorm.nepali, english: spouseNorm.english, snapped: spouseNorm.snapped, rawOcr: rawSpouse, ...provenanceFrom(spouseMatch.line, rawSpouse, spouseMatch), group: "family" },
      { key: "issuingOffice", label: "Issuing Authority", labelNe: "जारी गर्ने कार्यालय", nepali: officeNorm.nepali, english: officeNorm.english || "District Administration Office", snapped: officeNorm.snapped, ...provenanceFrom(officeRead, rawOffice), group: "office" },
      { key: "issuingOfficer", label: "Issuing Officer", labelNe: "जारी गर्ने अधिकारी", nepali: officerNorm.nepali, english: officerNorm.english, snapped: officerNorm.snapped, rawOcr: rawOfficer, ...provenanceFrom(officerMatch.line, rawOfficer, officerMatch), group: "office" },
      { key: "issuingDesignation", label: "Officer Designation", labelNe: "दर्जा", nepali: desigNorm.nepali, english: desigNorm.english, ...provenanceFrom(desigMatch.line, rawDesig, desigMatch), group: "office" },
      { key: "issueDate", label: "Issued Date", labelNe: "जारी मिति", nepali: issueNorm.nepali, english: issueNorm.english, ...provenanceFrom(issueMatch.line, rawIssue, issueMatch), badge: issueNorm.badge, group: "office" },
    ];
  } else if (docType === "lalpurja") {
    const paper = readLandCertificate(sorted);
    const ownerMatch = layoutOrLabel(paper.owner, tableOrLine(
      matchTableFieldMatch(tables, /जग्गाधनीको\s*नाम\s*(?:थर)?\s*[:：\-]?|नाम\s*थर\s*[:：\-]?/),
      matchVal(sorted, /जग्गाधनीको\s*नाम\s*(?:थर)?\s*[:：\-]?|नाम\s*थर\s*[:：\-]?/),
      sorted
    ), notHeader);
    const fatherMatch = layoutOrLabel(paper.father, tableOrLine(
      matchTableFieldMatch(tables, /(?:[बव]ा[बव]ु|पति)(?:को)?\s*नाम\s*[:：\-]?/),
      matchVal(sorted, /(?:[बव]ा[बव]ु|पति)(?:को)?\s*नाम\s*[:：\-]?/),
      sorted
    ), notHeader);
    const distMatch = layoutOrLabel(paper.district, tableOrLine(
      matchTableFieldMatch(tables, /जिल्ला\s*[:：\-]?/),
      matchVal(sorted, /जिल्ला\s*[:：\-]?/),
      sorted
    ), notHeader);
    const munRe = /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?/;
    const munMatch = layoutOrLabel(paper.municipality, tableOrLine(
      matchTableFieldMatch(tables, munRe),
      matchVal(sorted, munRe),
      sorted
    ), notHeader);
    const wardTableMatches = matchTableFieldAllMatches(tables, /[बव]डा\s*नं?\.?\s*[:：\-]?/, {
      skipSummaryRows: true,
      dedupe: true,
    });
    const wardTableVals = wardTableMatches.map((m) => m.value);
    const wardMatch = layoutOrLabel(paper.ward, tableOrLine(
      wardTableMatches,
      matchVal(sorted, /[बव]डा\s*नं?\.?\s*[:：\-]?/),
      sorted
    ), notHeader);
    const sheetTableMatches = matchTableFieldAllMatches(tables, /(?:नक्सा\s*)?सिट\s*नं?\.?\s*[:：\-]?/, {
      skipSummaryRows: true,
      dedupe: true,
    });
    const sheetTableVals = sheetTableMatches.map((m) => m.value);
    const sheetMatch = layoutOrLabel(paper.sheet, tableOrLine(
      sheetTableMatches,
      matchVal(sorted, /(?:नक्सा\s*)?सिट\s*नं?\.?\s*[:：\-]?/),
      sorted
    ), notHeader);
    const kittaTableMatches = matchTableFieldAllMatches(tables, /कित्ता\s*नं?\.?\s*[:：\-]?/, {
      skipSummaryRows: true,
    }).filter((m) => Boolean(plotNumber(m.value)));
    const kittaTableVals = kittaTableMatches.map((m) => m.value);
    const kittaMatch = layoutOrLabel(paper.kitta, tableOrLine(
      kittaTableMatches,
      matchVal(sorted, /कित्ता\s*नं?\.?\s*[:：\-]?/),
      sorted
    ), plotNumber);
    const areaTableMatches = matchTableFieldAllMatches(tables, /क्षेत्रफल\s*[:：\-]?/, {
      skipSummaryRows: true,
    });
    const areaTableVals = areaTableMatches.map((m) => m.value);
    const areaMatch = layoutOrLabel(paper.area, tableOrLine(
      areaTableMatches,
      matchVal(sorted, /क्षेत्रफल\s*[:：\-]?/),
      sorted
    ), (v) => (/[०-९0-9]/.test(v) ? v : ""));
    const gradeTableMatches = matchTableFieldAllMatches(tables, /(?:जग्गाको\s*)?किसिम\s*[:：\-]?/, {
      skipSummaryRows: true,
      dedupe: true,
    });
    const gradeTableVals = gradeTableMatches.map((m) => m.value);
    const gradeMatch = layoutOrLabel(paper.landType, tableOrLine(
      gradeTableMatches,
      matchVal(sorted, /किसिम\s*[:：\-]?/),
      sorted
    ), notHeader);

    const rawOwner = ownerMatch.value;
    const rawFather = fatherMatch.value;
    const rawDist = distMatch.value;
    const rawMun = munMatch.value;
    const rawWard = wardMatch.value;
    const rawSheet = sheetMatch.value;
    const rawKitta = kittaMatch.value;
    const rawArea = areaMatch.value;
    const rawGrade = gradeMatch.value;

    const ownerNorm = normalizeFieldValue("ownerName", rawOwner).patch;
    const fatherNorm = normalizeFieldValue("fatherName", rawFather).patch;
    const distNorm = normalizeFieldValue("district", rawDist).patch;
    const munNorm = normalizeFieldValue("municipality", rawMun, { district: distNorm.english }).patch;
    const wardNorm = normalizeMultiFieldValues("wardNo", !paper.ward.value && wardTableVals.length > 1 ? wardTableVals : [rawWard]);
    const sheetNorm = normalizeMultiFieldValues("sheetNo", !paper.sheet.value && sheetTableVals.length > 1 ? sheetTableVals : [rawSheet]);
    const kittaNorm = normalizeMultiFieldValues("kittaNo", !paper.kitta.value && kittaTableVals.length > 1 ? kittaTableVals : [rawKitta]);
    const areaNorm = normalizeMultiFieldValues(
      "area",
      paper.area.value ? rawArea.split("; ") : areaTableVals.length > 1 ? areaTableVals : [rawArea],
      { district: distNorm.english || rawDist },
      "; "
    );
    const gradeNorm = normalizeMultiFieldValues("landType", !paper.landType.value && gradeTableVals.length > 1 ? gradeTableVals : [rawGrade]);
    const officeSource = distNorm.nepali ? `मालपोत कार्यालय, ${distNorm.nepali}` : "";
    const officeNorm = normalizeFieldValue("office", officeSource, { district: distNorm.english }).patch;

    fields = [
      { key: "ownerName", label: "Landowner Full Name", labelNe: "जग्गाधनीको नाम थर", nepali: ownerNorm.nepali, english: ownerNorm.english, snapped: ownerNorm.snapped, rawOcr: rawOwner, ...provenanceFrom(ownerMatch.line, rawOwner, ownerMatch), group: "identity" },
      { key: "fatherName", label: "Father / Husband's Name", labelNe: "बाबु / पतिको नाम", nepali: fatherNorm.nepali, english: fatherNorm.english, snapped: fatherNorm.snapped, rawOcr: rawFather, ...provenanceFrom(fatherMatch.line, rawFather, fatherMatch), group: "family" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distNorm.nepali, english: distNorm.english, snapped: distNorm.snapped, rawOcr: rawDist, ...provenanceFrom(distMatch.line, rawDist, distMatch), badge: distNorm.badge, group: "address" },
      { key: "municipality", label: "Municipality / VDC", labelNe: "न.पा. / गा.वि.स.", nepali: munNorm.nepali, english: munNorm.english, snapped: munNorm.snapped, rawOcr: rawMun, ...provenanceFrom(munMatch.line, rawMun, munMatch), badge: munNorm.badge, group: "address" },
      { key: "wardNo", label: "Ward No.", labelNe: "वडा नं.", nepali: wardNorm.nepali, english: wardNorm.english, ...provenanceFrom(wardMatch.line, rawWard, wardMatch), group: "address" },
      { key: "sheetNo", label: "Map Sheet No.", labelNe: "नक्सा सिट नं.", nepali: sheetNorm.nepali, english: sheetNorm.english, ...provenanceFrom(sheetMatch.line, rawSheet, sheetMatch), group: "property" },
      { key: "kittaNo", label: "Plot / Parcel (Kitta) No.", labelNe: "कित्ता नं.", nepali: kittaNorm.nepali, english: kittaNorm.english, ...provenanceFrom(kittaMatch.line, rawKitta, kittaMatch), group: "property" },
      { key: "area", label: "Land Area", labelNe: "क्षेत्रफल", nepali: areaNorm.nepali, english: areaNorm.english, ...provenanceFrom(areaMatch.line, rawArea, areaMatch), badge: areaNorm.badge, group: "property" },
      { key: "landType", label: "Land Grade / Category", labelNe: "जग्गाको किसिम", nepali: gradeNorm.nepali, english: gradeNorm.english, ...provenanceFrom(gradeMatch.line, rawGrade, gradeMatch), group: "property" },
      { key: "office", label: "Land Revenue Office", labelNe: "मालपोत कार्यालय", nepali: officeNorm.nepali, english: officeNorm.english || "Land Revenue Office", ...provenanceFrom(distMatch.line, officeSource, distMatch), group: "office" },
    ];
  } else if (docType === "tax_receipt") {
    const paper = readTaxReceipt(sorted);
    const receiptMatch = layoutOrLabel(paper.receiptNo, tableOrLine(
      matchTableFieldMatch(tables, /रसिद\s*नं?\.?\s*[:：\-]?/),
      matchVal(sorted, /रसिद\s*नं?\.?\s*[:：\-]?/),
      sorted
    ), plotNumber);
    const fyTableMatches = matchTableFieldAllMatches(tables, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/, {
      skipSummaryRows: true,
      dedupe: true,
    });
    const fyMatch = layoutOrLabel(paper.fiscalYear, tableOrLine(
      fyTableMatches,
      matchVal(sorted, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/),
      sorted
    ), readFiscalYear);
    const dateMatch = layoutOrLabel(paper.date, tableOrLine(
      matchTableFieldMatch(tables, /मिति\s*[:：\-]?/),
      matchVal(sorted, /मिति\s*[:：\-]?/),
      sorted
    ), (v) => (/[०-९0-9]{4}|[०-९0-9]\s*[./\-]\s*[०-९0-9]/.test(v) ? v : ""));
    const taxpayerMatch = layoutOrLabel(paper.taxpayer, tableOrLine(
      matchTableFieldMatch(tables, /(?:करदाताको\s*नाम|नाम\s*थर|बुझाउनेको\s*नाम)\s*[:：\-]?/),
      matchVal(sorted, /(?:करदाताको\s*नाम|नाम\s*थर|बुझाउनेको\s*नाम)\s*[:：\-]?/),
      sorted
    ), notHeader);
    const distMatch = layoutOrLabel(paper.district, tableOrLine(
      matchTableFieldMatch(tables, /जिल्ला\s*[:：\-]?/),
      matchVal(sorted, /जिल्ला\s*[:：\-]?/),
      sorted
    ), notHeader);
    const munInlineRe = /([\u0900-\u097F][\u0900-\u097F\s]{1,35}?(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका))/;
    const munInlineLine = sorted.find((l) => munInlineRe.test(l.text)) ?? null;
    const munInlineVal = munInlineLine?.text.match(munInlineRe)?.[1] ?? "";
    const munMatch = layoutOrLabel(paper.municipality, tableOrLine(
      matchTableFieldMatch(
        tables,
        /(?:(?:^|\s)(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)\s*[:：\-]?|(?:उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?)/
      ),
      firstMatch(
        matchVal(
          sorted,
          /(?:(?:^|\s)(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)\s*[:：\-]|(?:उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?)/
        ),
        munInlineVal ? { value: munInlineVal, line: munInlineLine } : EMPTY_MATCH
      ),
      sorted
    ), notHeader);
    const kittaTableMatches = matchTableFieldAllMatches(tables, /कित्ता\s*नं?\.?\s*[:：\-]?/, {
      skipSummaryRows: true,
      dedupe: true,
    }).filter((m) => Boolean(plotNumber(m.value)));
    const kittaMatch = layoutOrLabel(paper.kitta, tableOrLine(
      kittaTableMatches,
      matchVal(sorted, /कित्ता\s*नं?\.?\s*[:：\-]?/),
      sorted
    ), plotNumber);
    const totalTableMatch =
      findTableSummaryTotalMatch(tables, /(?:जम्मा|कुल\s*रकम|कुल)/) ??
      matchTableFieldMatch(tables, /(?:जम्मा\s*रकम|जम्मा|कुल\s*रकम|कर\s*रकम|रकम\s*रु\.?)\s*[:：\-]?/);
    const totalMatch = layoutOrLabel(paper.total, tableOrLine(
      totalTableMatch,
      matchVal(sorted, /(?:जम्मा\s*(?:रकम\s*)?(?:रु\.?)?|कुल\s*रकम\s*(?:रु\.?)?|रकम\s*रु\.?)\s*[:：\-]?/),
      sorted
    ), (v) => (v.length < 40 ? readAmount(v) : ""));

    const rawReceipt = receiptMatch.value;
    const rawFy = fyMatch.value;
    const rawDate = dateMatch.value;
    const rawTaxpayer = taxpayerMatch.value;
    const rawDist = distMatch.value;
    const rawMun = munMatch.value;
    const rawKitta = kittaMatch.value;
    const rawTotal = totalMatch.value;

    const receiptNorm = normalizeFieldValue("receiptNo", rawReceipt).patch;
    const fyNorm = normalizeFieldValue("fiscalYear", rawFy).patch;
    const dateNorm = normalizeFieldValue("paymentDate", rawDate).patch;
    const nameNorm = normalizeFieldValue("taxpayerName", rawTaxpayer).patch;
    const distNorm = normalizeFieldValue("district", rawDist).patch;
    const munNorm = normalizeFieldValue("municipality", rawMun, { district: distNorm.english }).patch;
    const kittaNorm = normalizeFieldValue("kittaNo", rawKitta).patch;
    const totalRes = normalizeFieldValue("totalPaid", rawTotal);
    const amountWordsPatch = totalRes.derivedPatches?.amountWords;

    fields = [
      { key: "receiptNo", label: "Receipt Number", labelNe: "रसिद नं.", nepali: receiptNorm.nepali, english: receiptNorm.english, ...provenanceFrom(receiptMatch.line, rawReceipt, receiptMatch), group: "office" },
      { key: "fiscalYear", label: "Fiscal Year", labelNe: "आर्थिक वर्ष", nepali: fyNorm.nepali, english: fyNorm.english, ...provenanceFrom(fyMatch.line, rawFy, fyMatch), group: "financial" },
      { key: "paymentDate", label: "Payment Date", labelNe: "मिति", nepali: dateNorm.nepali, english: dateNorm.english, ...provenanceFrom(dateMatch.line, rawDate, dateMatch), badge: dateNorm.badge, group: "office" },
      { key: "taxpayerName", label: "Taxpayer Full Name", labelNe: "करदाताको नाम", nepali: nameNorm.nepali, english: nameNorm.english, snapped: nameNorm.snapped, rawOcr: rawTaxpayer, ...provenanceFrom(taxpayerMatch.line, rawTaxpayer, taxpayerMatch), group: "identity" },
      { key: "municipality", label: "Issuing Municipality / Ward", labelNe: "नगरपालिका / वडा", nepali: munNorm.nepali, english: munNorm.english, snapped: munNorm.snapped, rawOcr: rawMun, ...provenanceFrom(munMatch.line, rawMun, munMatch), badge: munNorm.badge, group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distNorm.nepali, english: distNorm.english, snapped: distNorm.snapped, rawOcr: rawDist, ...provenanceFrom(distMatch.line, rawDist, distMatch), badge: distNorm.badge, group: "address" },
      { key: "kittaNo", label: "Parcel / Kitta No.", labelNe: "कित्ता नं.", nepali: kittaNorm.nepali, english: kittaNorm.english, ...provenanceFrom(kittaMatch.line, rawKitta, kittaMatch), group: "property" },
      { key: "totalPaid", label: "Total Tax Paid (NPR)", labelNe: "जम्मा बुझाएको रकम", nepali: totalRes.patch.nepali, english: totalRes.patch.english, ...provenanceFrom(totalMatch.line, rawTotal, totalMatch), group: "financial" },
      { key: "amountWords", label: "Amount in Words", labelNe: "अक्षरेपी", nepali: "", english: amountWordsPatch?.english || "", badge: amountWordsPatch?.badge, group: "financial" },
    ];
  } else {
    const isCodeLike = (s: string) => /[०-९0-9]{2,}/.test(s) && s.length <= 28 && !/[।]/.test(s);
    const extractFy = (s: string) => {
      const m = s.match(/([०-९0-9]{4}\s*[./\-]\s*[०-९0-9]{2,4})/);
      return m ? m[1].replace(/\s+/g, "") : "";
    };
    // "आ.व" can end the line before the year it belongs to.
    const FY_FOR_RE = /^[०-९0-9]{4}\s*[./\-]\s*[०-९0-9]{2,4}\s*को\s*लागि/;
    const extractCode = (s: string) => {
      const m = s.match(/([०-९0-9][०-९0-9\-./]{1,22})/);
      return m ? m[1].replace(/\s+/g, "") : "";
    };

    const refCand = matchVal(sorted, /(?:चलानी\s*नं?\.?|च\.?\s*नं?\.?)\s*[:：\-]?/);
    const certNoLineObj = sorted.find((l) => /^नं\.?\s*[:：\-]?\s*[०-९0-9]/.test(l.text.trim())) ?? null;
    const rawCertNoLine = certNoLineObj?.text || "";
    const rawRef = isCodeLike(refCand.value)
      ? extractCode(refCand.value)
      : extractCode(rawCertNoLine.replace(/^नं\.?\s*[:：\-]?/, ""));
    const refLine = isCodeLike(refCand.value) ? refCand.line : certNoLineObj;

    const dispatchCand = matchVal(sorted, /(?:पत्र\s*संख्या|प\.?\s*सं\.?)\s*[:：\-]?/);
    const rawDispatch = isCodeLike(dispatchCand.value) ? extractCode(dispatchCand.value) : "";
    const dispatchLine = rawDispatch ? dispatchCand.line : null;

    const dateCand = firstMatch(
      matchVal(sorted, /(?:प्रमाण\s*पत्र\s*तयार\s*मिति|जारी\s*मिति|मिति)\s*[:：\-]?/),
      matchVal(sorted, /प्रिन्ट\s*मिति\s*[:：\-]?/)
    );
    const rawDateMatch = dateCand.value.match(/([०-९0-9]{4}\s*[./\-]\s*[०-९0-9]{1,2}\s*[./\-]\s*[०-९0-9]{1,2})/);
    const rawDate = rawDateMatch ? rawDateMatch[1].replace(/\s+/g, "") : dateCand.value;

    const rawApplicantLine = sorted.find((l) => /^(?:श्री|सुश्री|करदाता(?!\s*सेवा)|नाम\s*थर)\s*[:：\-]?\s*\S/.test(l.text.trim())) ?? null;
    const applicantFallback = matchVal(sorted, /(?:नाम\s*थर|श्री|सुश्री|करदाता(?!\s*सेवा))\s*[:：\-]?/);
    const rawApplicant = rawApplicantLine
      ? rawApplicantLine.text.trim().replace(/^(?:श्री|सुश्री|करदाताको\s*नाम|करदाता|नाम\s*थर)\s*[:：\-]?\s*/, "")
      : applicantFallback.value;
    const applicantLine = rawApplicantLine ?? applicantFallback.line;

    const panCand = tableOrLine(
      matchTableFieldMatch(tables, /(?:स्थायी\s*लेखा\s*नं?\.?|PAN)\s*[:：\-]?/i),
      matchVal(sorted, /(?:स्थायी\s*लेखा\s*नं?\.?|PAN)\s*[:：\-]?/i),
      sorted
    );
    // The nine figures are often printed in groups.
    const panFigures = panCand.value.match(/^[^०-९0-9]*((?:[०-९0-9]\s*){9})(?![०-९0-9])/)?.[1].replace(/\s+/g, "");
    const rawPan = panFigures ?? extractCode(panCand.value);

    const tableFyMatches = matchTableFieldAllMatches(tables, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/, {
      skipSummaryRows: true,
      dedupe: true,
    })
      .map((m) => ({ value: extractFy(m.value), cell: m.cell }))
      .filter((m) => Boolean(m.value));
    const tableFyVals = tableFyMatches.map((m) => m.value);
    const tableFy = tableFyVals.join(", ");
    const tableFyCells = tableFyMatches.map((m) => m.cell).filter((c): c is TableCellResult => c !== null);
    const fyLineObj = sorted.find((l) => /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?\s*[०-९0-9]{4}/.test(l.text)) ?? null;
    const fyFallback = matchVal(sorted, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/);
    const fyFallbackVal = extractFy(fyFallback.value);
    const fyForLineObj = sorted.find((l) => FY_FOR_RE.test(l.text)) ?? null;
    const rawFy =
      tableFy ||
      (fyLineObj
        ? extractFy(fyLineObj.text.slice(fyLineObj.text.search(/(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)/)))
        : fyFallbackVal || extractFy(fyForLineObj?.text ?? ""));
    const fyLine = tableFy
      ? sorted.find((l) => l.text.trim() === tableFy) ??
        sorted.find((l) => l.text.includes(tableFy)) ??
        lineFromTableCells(tableFyCells, tableFy) ??
        (tableFyVals[0] ? sorted.find((l) => l.text.includes(tableFyVals[0])) : null) ??
        fyLineObj ??
        fyFallback.line
      : fyLineObj ?? (fyFallbackVal ? fyFallback.line : fyForLineObj ?? fyFallback.line);

    // Issuing Office: Inland Revenue Office / Taxpayer Service Office / Municipality
    const iroLineObj = sorted.find((l) => /आन्तरिक\s*राजस्व\s*कार्यालय/.test(l.text)) ?? null;
    const tsoLineObj = sorted.find((l) => /करदाता\s*सेवा\s*कार्यालय/.test(l.text)) ?? null;
    const munLineObj = sorted.find((l) => /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)/.test(l.text)) ?? null;
    const iroLine = iroLineObj?.text.trim() || "";
    const tsoLine = tsoLineObj?.text.trim() || "";
    const munLine = munLineObj?.text.trim() || "";
    const rawOfficeLine = iroLine || tsoLine || munLine;
    const officeSourceLine = iroLineObj ?? tsoLineObj ?? munLineObj;

    // District: the one in the address under the applicant's name, "<District> जिल्ला", explicit
    // "जिल्ला: <District>", or a known district in address lines. The letter's text names the employer's.
    let rawDist = "";
    let distSourceLine: LineResult | null = null;
    const address = rawApplicantLine && sorted.find(
      (l) => l !== rawApplicantLine && l.box[1] > rawApplicantLine.box[1] && l.box[1] - rawApplicantLine.box[1] < rawApplicantLine.box[3] * 3 &&
        /^[\u0900-\u0963.\s]+[-–]\s*[०-९0-9]{1,2}\s*,/.test(l.text.trim())
    );
    const addressDistrict = address?.text.split(",")[1]?.replace(/\(.*$/, "").trim() ?? "";
    if (address && addressDistrict && snapDistrict(addressDistrict, { exactOnly: true }).meta) {
      rawDist = addressDistrict;
      distSourceLine = address;
    }
    for (const l of rawDist ? [] : sorted) {
      const mAfter = l.text.match(/जिल्ला\s*[:：\-]\s*([\u0900-\u097F]{2,20})/);
      if (mAfter) {
        rawDist = mAfter[1];
        distSourceLine = l;
        break;
      }
      const mBefore = l.text.match(/([\u0900-\u097F]{2,20})\s+जिल्ला/);
      if (mBefore) {
        rawDist = mBefore[1];
        distSourceLine = l;
        break;
      }
    }
    if (!rawDist) {
      for (const l of sorted) {
        const parts = l.text.split(/[,\s/·]+/).filter((w) => w.length >= 3);
        for (const w of parts) {
          const cand = snapDistrict(w, { exactOnly: true });
          if (Boolean(cand.meta)) {
            rawDist = w;
            distSourceLine = l;
            break;
          }
        }
        if (rawDist) break;
      }
    }

    // Bottom income / tax table cells: query structured tables FIRST, then fall back to flat LineResult heuristics
    const incomeTableMatches = findTableMatchesByHeader(tables, /पारिश्रमिक\s*आय|करयोग्य\s*आय|कुल\s*आय/, {
      skipSummaryRows: true,
    });
    const taxPaidTableMatches = findTableMatchesByHeader(tables, /दाखिला.*आयकर|आयकर\s*रु|जम्मा\s*कर/, {
      skipSummaryRows: true,
    });
    const incomeTableVals = incomeTableMatches.map((m) => m.value);
    const taxPaidTableVals = taxPaidTableMatches.map((m) => m.value);
    const incomeTableCells = incomeTableMatches.map((m) => m.cell).filter((c): c is TableCellResult => c !== null);
    const taxPaidTableCells = taxPaidTableMatches.map((m) => m.cell).filter((c): c is TableCellResult => c !== null);
    let rawIncome = incomeTableVals.join(", ");
    let rawTaxPaid = taxPaidTableVals.join(", ");
    let incomeSourceLine: LineResult | null = rawIncome
      ? sorted.find((l) => l.text.trim() === rawIncome) ??
        lineFromTableCells(incomeTableCells, rawIncome) ??
        (incomeTableVals[0] ? sorted.find((l) => l.text.trim() === incomeTableVals[0]) ?? null : null)
      : null;
    let taxPaidSourceLine: LineResult | null = rawTaxPaid
      ? sorted.find((l) => l.text.trim() === rawTaxPaid) ??
        lineFromTableCells(taxPaidTableCells, rawTaxPaid) ??
        (taxPaidTableVals[0] ? sorted.find((l) => l.text.trim() === taxPaidTableVals[0]) ?? null : null)
      : null;
    if (!rawIncome || !rawTaxPaid) {
      const incomeHdr = sorted.find((l) => /पारिश्रमिक\s*आय|करयोग्य\s*आय/.test(l.text));
      if (incomeHdr) {
        const numsBelow = sorted
          .filter((l) => l.box[1] > incomeHdr.box[1] && l.box[1] < incomeHdr.box[1] + 120 && /^[०-९0-9,]+\.[०-९0-9]{2}$/.test(l.text.trim()))
          .sort((a, b) => a.box[0] - b.box[0]);
        if (!rawIncome && numsBelow.length >= 1) {
          rawIncome = numsBelow[0].text.trim();
          incomeSourceLine = numsBelow[0];
        }
        if (!rawTaxPaid && numsBelow.length >= 2) {
          rawTaxPaid = numsBelow[1].text.trim();
          taxPaidSourceLine = numsBelow[1];
        }
      }
    }

    // A stamp or a wide gap can put a space inside an amount.
    rawIncome = joinAmount(rawIncome);
    rawTaxPaid = joinAmount(rawTaxPaid);

    const distNorm = normalizeFieldValue("district", rawDist).patch;
    const officeNorm = normalizeFieldValue("municipality", rawOfficeLine, { district: distNorm.english }).patch;
    const nameNorm = normalizeFieldValue("applicantName", rawApplicant).patch;
    const refNorm = normalizeFieldValue("refNo", rawRef).patch;
    const dispatchNorm = normalizeFieldValue("dispatchNo", rawDispatch).patch;
    const dateNorm = normalizeFieldValue("issueDate", rawDate).patch;
    const panNorm = normalizeFieldValue("panNo", rawPan).patch;
    const fyNorm = normalizeMultiFieldValues("fiscalYear", tableFyVals.length > 1 ? tableFyVals : [rawFy]);
    const incomeNorm = normalizeMultiFieldValues("taxableIncome", incomeTableVals.length > 1 ? incomeTableVals.map(joinAmount) : [rawIncome]);
    const taxPaidNorm = normalizeMultiFieldValues("taxPaid", taxPaidTableVals.length > 1 ? taxPaidTableVals.map(joinAmount) : [rawTaxPaid]);

    fields = [
      { key: "refNo", label: "Reference / Cert. No.", labelNe: "च.नं. / नं.", nepali: refNorm.nepali, english: refNorm.english, ...provenanceFrom(refLine, rawRef), group: "office" },
      { key: "dispatchNo", label: "Dispatch / Patra Sankhya", labelNe: "प.सं.", nepali: dispatchNorm.nepali, english: dispatchNorm.english, ...provenanceFrom(dispatchLine, rawDispatch), group: "office" },
      { key: "issueDate", label: "Certificate Date", labelNe: "मिति", nepali: dateNorm.nepali, english: dateNorm.english, ...provenanceFrom(dateCand.line, rawDate), badge: dateNorm.badge, group: "office" },
      { key: "applicantName", label: "Applicant / Entity Name", labelNe: "निवेदक / करदाताको नाम", nepali: nameNorm.nepali, english: nameNorm.english, snapped: nameNorm.snapped, rawOcr: rawApplicant, ...provenanceFrom(applicantLine, rawApplicant), group: "identity" },
      { key: "panNo", label: "PAN Number", labelNe: "स्थायी लेखा नं.", nepali: panNorm.nepali, english: panNorm.english, ...provenanceFrom(panCand.line, rawPan), group: "financial" },
      { key: "fiscalYear", label: "Cleared Fiscal Year(s)", labelNe: "आर्थिक वर्ष", nepali: fyNorm.nepali, english: fyNorm.english, ...provenanceFrom(fyLine, rawFy), group: "financial" },
      { key: "taxableIncome", label: "Remuneration / Income (NPR)", labelNe: "पारिश्रमिक आय रु.", nepali: incomeNorm.nepali, english: incomeNorm.english, ...provenanceFrom(incomeSourceLine, rawIncome), group: "financial" },
      { key: "taxPaid", label: "Income Tax Paid (NPR)", labelNe: "दाखिला आयकर रु.", nepali: taxPaidNorm.nepali, english: taxPaidNorm.english, ...provenanceFrom(taxPaidSourceLine, rawTaxPaid), group: "financial" },
      { key: "municipality", label: "Issuing Office", labelNe: "कार्यालय / न.पा.", nepali: officeNorm.nepali, english: officeNorm.english, snapped: officeNorm.snapped, rawOcr: rawOfficeLine, ...provenanceFrom(officeSourceLine, rawOfficeLine), badge: officeNorm.badge, group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distNorm.nepali, english: distNorm.english, snapped: distNorm.snapped, rawOcr: rawDist, ...provenanceFrom(distSourceLine, rawDist), badge: distNorm.badge, group: "address" },
    ];
  }

  const snappedCount = fields.filter((f) => f.snapped).length;
  return { docType, detectedAuto: !forcedType, fields, snappedCount, avgConfidence };
}

export { buildJsonExport, buildMarkdown } from "./export";

/** Realistic instant demo samples for all 4 document types (shows intentional blurry OCR typos getting auto-snapped!). */
export function getDemoSample(docType: DocType): ParsedDocument {
  const sampleLines: Record<DocType, string[]> = {
    citizenship: [
      "नेपाल सरकार · गृह मन्त्रालय",
      "जिल्ला प्रशासन कार्यालय, काठमान्डौ",
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "नाम थर: आभास वसनेत",
      "लिङ्ग: पुरुष",
      "जन्म मिति: साल २०५६ महिना साउन गते १२",
      "ना.कि.: वंशज",
      "जन्म स्थान: जिल्ला काठमान्डौ",
      "स्थायी बासस्थान: जिल्ला काठमान्डौ",
      "न.पा.: बूढानीलकण्ठ नगरपालिका",
      "वडा नं.: ०८",
      "बाबुको नाम थर: हरि बहादुर वसनेत",
      "आमाको नाम थर: सीता देवी वसनेत",
      "जारी मिति: २०७६-०२-१८",
    ],
    lalpurja: [
      "नेपाल सरकार · मालपोत कार्यालय",
      "जग्गाधनी दर्ता प्रमाण पुर्जा",
      "जग्गाधनीको नाम थर: प्रिया स्रेष्ठ",
      "बाबुको नाम: राम कुमार स्रेष्ठ",
      "जिल्ला: ललितपूर",
      "न.पा.: गोदावरी नगरपालिका",
      "वडा नं.: ०३",
      "नक्सा सिट नं.: १०२-११८५-१४",
      "कित्ता नं.: ४८२",
      "क्षेत्रफल: ०-४-२-०",
      "किसिम: अब्बल",
    ],
    tax_receipt: [
      "गौरादह नगरपालिका · वडा नं. ५ कार्यालय",
      "सम्पत्ति तथा भूमिकर रसिद",
      "रसिद नं.: ०८१-०९४२१",
      "आर्थिक वर्ष: २०८१/०८२",
      "मिति: २०८१-०९-१५",
      "करदाताको नाम: रमेश अधिकारि",
      "जिल्ला: झापा",
      "नगरपालिका: गौरादह नगरपालिका",
      "कित्ता नं.: ११२४",
      "जम्मा रकम रु.: ४८५०",
    ],
    tax_clearance: [
      "काठमाडौं महानगरपालिका · वडा नं. १० कार्यालय",
      "कर चुक्ता प्रमाणपत्र",
      "प.सं.: २०८१/०८२",
      "च.नं.: ४१९२",
      "मिति: २०८२-०१-२२",
      "नाम थर: लक्ष्मण खडका",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
      "जिल्ला: काठमान्डौ",
      "नगरपालिका: काठमाडौं महानगरपालिका",
    ],
  };

  const fakeLines: LineResult[] = sampleLines[docType].map((text, idx) => ({
    box: [24, 24 + idx * 34, 420, 26],
    text,
    confidence: 0.94 + (idx % 5) * 0.01,
    ms: 8,
  }));

  return parseDocument(fakeLines, docType);
}
