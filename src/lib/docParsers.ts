/* Specialized Spatial + Gazetteer Parsers for the 4 Core Nepali Official Documents:
   1. Citizenship Certificate (नेपाली नागरिकताको प्रमाणपत्र) — Birth Place vs Permanent Address separation + ब/व typo tolerance
   2. Land Ownership Certificate / Lalpurja (जग्गाधनी दर्ता प्रमाण पुर्जा)
   3. Property / Land Revenue Tax Receipt (मालपोत / सम्पत्ति कर रसिद)
   4. Tax Clearance Certificate (कर चुक्ता प्रमाणपत्र)
*/

import type { Box } from "./detect";
import type { LineResult, TableResult } from "./ocrClient";
import { escapeMarkdownCell, toMarkdownTable } from "./table";
import {
  bsToAd,
  convertNepalArea,
  formatBsDateWithAd,
  neDigitsToAscii,
  nprToWords,
  parseAdDate,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  transliterateDeva,
} from "./nepaliGazetteer";

export type DocType = "citizenship" | "lalpurja" | "tax_receipt" | "tax_clearance";

export interface ExtractedField {
  key: string;
  label: string;
  labelNe: string;
  nepali: string;
  english: string;
  snapped?: boolean;
  rawOcr?: string;
  initialRawOcr?: string;
  sourceBox?: Box;
  sourceRecognitionBox?: Box;
  sourceConfidence?: number;
  sourceRawConfidence?: number;
  sourceUsedPadTta?: boolean;
  userEdited?: boolean;
  badge?: string;
  group: "identity" | "address" | "family" | "property" | "financial" | "office";
}

export interface MatchedValue {
  value: string;
  line: LineResult | null;
}

const EMPTY_MATCH: MatchedValue = { value: "", line: null };

export interface ParsedDocument {
  docType: DocType;
  detectedAuto: boolean;
  fields: ExtractedField[];
  snappedCount: number;
  avgConfidence: number;
}

export const DOC_META: Record<
  DocType,
  {
    id: DocType;
    title: string;
    titleNe: string;
    short: string;
    subtitle: string;
    headerTop: string;
    headerSub: string;
    certTitle: string;
  }
> = {
  citizenship: {
    id: "citizenship",
    title: "Citizenship Certificate",
    titleNe: "नेपाली नागरिकताको प्रमाणपत्र",
    short: "Citizenship",
    subtitle: "77-District, Palika & Caste auto-snap + B.S. → A.D. DOB (incl. handwritten months)",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF HOME AFFAIRS · DISTRICT ADMINISTRATION OFFICE",
    certTitle: "NEPALI CITIZENSHIP CERTIFICATE",
  },
  lalpurja: {
    id: "lalpurja",
    title: "Land Ownership (Lalpurja)",
    titleNe: "जग्गाधनी दर्ता प्रमाण पुर्जा",
    short: "Lalpurja",
    subtitle: "Kitta, Map Sheet, Ropani/Bigha → Sq.m & Land Revenue Office",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF LAND MANAGEMENT, COOPERATIVES AND POVERTY ALLEVIATION",
    certTitle: "LAND OWNERSHIP REGISTRATION CERTIFICATE",
  },
  tax_receipt: {
    id: "tax_receipt",
    title: "Property / Land Tax Receipt",
    titleNe: "सम्पत्ति / मालपोत कर रसिद",
    short: "Tax Receipt",
    subtitle: "Fiscal year, valuation, NPR → legal English words & receipt details",
    headerTop: "LOCAL GOVERNMENT OF NEPAL",
    headerSub: "OFFICE OF THE MUNICIPAL EXECUTIVE · REVENUE SECTION",
    certTitle: "PROPERTY & LAND REVENUE TAX RECEIPT",
  },
  tax_clearance: {
    id: "tax_clearance",
    title: "Tax Clearance Certificate",
    titleNe: "कर चुक्ता प्रमाणपत्र",
    short: "Tax Clearance",
    subtitle: "Ref/Dispatch No., PAN, fiscal year clearance & authority block",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "OFFICE OF THE MUNICIPAL / WARD / INLAND REVENUE AUTHORITY",
    certTitle: "TAX CLEARANCE CERTIFICATE",
  },
};

/** Auto-detect which of the 4 official document types the OCR lines belong to. */
export function detectDocType(lines: LineResult[]): DocType {
  const joined = lines.map((l) => l.text).join("\n");
  if (/नागरिकताको\s*प्रमाण|ना\.?\s*प्र\.?\s*नं|प्रशासन\s*का(?:र्?या?|या?र्?)लय|स्थायी\s*[बव]ासस्थान/.test(joined)) {
    return "citizenship";
  }
  if (/कर\s*चुक्ता|चुक्ता\s*प्रमाणपत्र|आयकर|स्थायी\s*लेखा/.test(joined)) {
    return "tax_clearance";
  }
  if (/रसिद|सम्पत्ति\s*कर|भूमिकर|तिरो|आर्थिक\s*[बव]र्ष|कर\s*रकम/.test(joined)) {
    return "tax_receipt";
  }
  if (/जग्गाधनी|लालपुर्जा|प्रमाण\s*पुर्जा|कित्ता\s*नं|मालपोत\s*कार्यालय|नक्सा\s*सिट/.test(joined)) {
    return "lalpurja";
  }
  return "citizenship";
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

const OTHER_FIELD_LABEL_RE =
  /^(?:लि[ङ्गङग]+|[बव]डा\s*नं?\.?|ना\.?\s*प्र\.?|ना\.?\s*कि\.?|जन्म\s*(?:स्थान|मिति)|स्थायी|जिल्ला|उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?|कित्ता\s*नं|सिट\s*नं|क्षेत्रफल|किसिम|मिति|रसिद\s*नं|आर्थिक\s*[बव]र्ष|दर्?ज[ाो]|Sex|Ward\s*No|District|Date|Full\s*Name)\b/i;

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

  return {
    box: [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)],
    ...(recognitionBox ? { recognitionBox } : {}),
    text: joinedValue,
    confidence,
    ...(rawConfidence !== undefined ? { rawConfidence } : {}),
    ...(usedPadTta !== undefined ? { usedPadTta } : {}),
    ms: lines.reduce((n, l) => n + l.ms, 0),
  };
}

function findRightValue(anchor: LineResult, all: LineResult[]): MatchedValue {
  const [ax, ay, aw, ah] = anchor.box;
  if (!aw && !ah) return EMPTY_MATCH;
  const acy = ay + ah / 2;
  const axEnd = ax + aw;
  const cands = all
    .filter((o) => {
      if (o === anchor) return false;
      const [ox, oy, ow, oh] = o.box;
      if (!ow && !oh) return false;
      const ocy = oy + oh / 2;
      const maxH = Math.max(ah, oh, 12);
      return Math.abs(ocy - acy) <= maxH * 0.95 && ox >= axEnd - 24 && ox - axEnd <= Math.max(480, ah * 22);
    })
    .sort((a, b) => a.box[0] - b.box[0]);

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
    const isLabel = OTHER_FIELD_LABEL_RE.test(text) || /[:：]\s*$/.test(text);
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

function matchVal(lines: LineResult[], regex: RegExp, cutRegex?: RegExp): MatchedValue {
  for (const l of lines) {
    if (regex.test(l.text)) {
      let v = stripAfter(l.text, regex);
      let srcLine: LineResult | null = v ? l : null;
      if (!v) {
        const right = findRightValue(l, lines);
        v = right.value;
        srcLine = right.line;
      }
      if (cutRegex) v = cleanVal(v.replace(cutRegex, ""));
      if (v) return { value: v, line: srcLine ?? l };
    }
  }
  return EMPTY_MATCH;
}

function firstMatch(...cands: MatchedValue[]): MatchedValue {
  for (const c of cands) {
    if (c.value) return c;
  }
  return EMPTY_MATCH;
}

function matchRegexInLines(lines: LineResult[], joined: string, regex: RegExp): MatchedValue {
  for (const l of lines) {
    const m = l.text.match(regex);
    if (m?.[0]) return { value: m[0], line: l };
  }
  const jm = joined.match(regex);
  if (jm?.[0]) {
    const hit = lines.find((l) => l.text.includes(jm[0])) ?? null;
    return { value: jm[0], line: hit };
  }
  return EMPTY_MATCH;
}

function provenanceFrom(
  line: LineResult | null | undefined,
  initialRawOcr?: string
): Partial<ExtractedField> {
  const prov: Partial<ExtractedField> = {};
  if (line) {
    prov.sourceBox = line.box;
    if (line.recognitionBox) prov.sourceRecognitionBox = line.recognitionBox;
    prov.sourceConfidence = line.confidence;
    if (line.rawConfidence !== undefined) prov.sourceRawConfidence = line.rawConfidence;
    if (line.usedPadTta !== undefined) prov.sourceUsedPadTta = line.usedPadTta;
  }
  const raw = (initialRawOcr ?? "").trim();
  if (raw) prov.initialRawOcr = raw;
  return prov;
}

export function parseDocument(
  lines: LineResult[],
  forcedType?: DocType,
  tables: TableResult[] = []
): ParsedDocument {
  const sorted = [...lines].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  const autoType = detectDocType(sorted);
  const docType = forcedType || autoType;
  const avgConfidence = sorted.length
    ? Math.round((sorted.reduce((acc, l) => acc + l.confidence, 0) / sorted.length) * 100)
    : 0;

  let fields: ExtractedField[] = [];

  if (docType === "citizenship") {
    const joined = sorted.map((l) => l.text).join(" ");

    // Locate Nepali front vs English back vs Officer block
    const backIdx = sorted.findIndex((l) => /Govern?i?ment\s+of\s+Nepal|Citizens?\s*hip\s+Certificate\s+No/i.test(l.text));
    const frontLines = backIdx > 0 ? sorted.slice(0, backIdx) : sorted;
    const backLines = backIdx >= 0 ? sorted.slice(backIdx) : [];
    const officerIdx = sorted.findIndex((l) => /जारी\s*ग[र्र]?ने\s*अधिकार|अधिकारिको|प्रशासकीय\s*अधिकृत/.test(l.text));
    const officerLines = officerIdx >= 0 ? sorted.slice(Math.max(0, officerIdx - 1)) : [];

    // Citizenship No. (Nepali front or English back)
    const noMatch = firstMatch(
      matchVal(frontLines, /ना\.?\s*प्र\.?\s*नं?\.?\s*[:：\-/]?/),
      matchVal(backLines, /Citizens?\s*hip\s*Certificate\s*No\.?\s*[:：\-]?/i),
      matchRegexInLines(sorted, joined, /[०-९0-9]{1,3}[-/][०-९0-9]{1,3}[-/][०-९0-9]{2,4}[-/][०-९0-9]{2,6}/)
    );
    const rawNo = noMatch.value;

    // Holder Full Name (Nepali front + English back exact spelling)
    const nameNeMatch = matchVal(
      frontLines.filter((l) => !/([बव]ा[बव]ु?को|आमाको|पतिको|पत्नी|अधिकार)/.test(l.text)),
      /नाम\s*,?\s*थर\s*[:：\-;.]?/,
      /लि[ङ्गङग]+.*$/
    );
    const nameEnMatch = matchVal(backLines, /Full\s*Name\s*[:：.\-]?/i);
    const rawNameNe = nameNeMatch.value;
    const rawNameEn = nameEnMatch.value;
    const nameSourceLine = nameNeMatch.line ?? nameEnMatch.line;

    // Sex (Nepali front or English back)
    const sexMatch = firstMatch(
      matchVal(frontLines, /लि[ङ्गङग]+\s*[:：\-]?/),
      matchVal(backLines, /Sex\s*[:：\-]?/i)
    );
    const rawSex = sexMatch.value;

    // Date of Birth (Nepali B.S. + English back A.D.) — strictly validate date/year so address lines are never grabbed
    const isDateLike = (s: string) => /(?:साल|महिना|गते|(?:२०|१९|20|19)[०-९0-9]{2}|[०-९0-9]{2,4}[-/.][०-९0-9]{1,2})/.test(s);
    const dobCand = matchVal(frontLines, /जन्म\s*मिति\s*[:：\-]?/);
    const dobMatch = firstMatch(
      isDateLike(dobCand.value) ? dobCand : EMPTY_MATCH,
      matchRegexInLines(sorted, joined, /साल\s*[:：]?\s*[०-९0-9]{4}\s*महिना\s*[:：]?\s*\S+\s*गते\s*[:：]?\s*[०-९0-9]{1,2}/),
      matchRegexInLines(sorted, joined, /(?:२०|१९|20|19)[०-९0-9]{2}[-/.][०-९0-9]{1,2}[-/.][०-९0-9]{1,2}/)
    );
    const rawDob = dobMatch.value;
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

    const birthDistMatch = firstMatch(
      matchVal(birthLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/),
      matchVal(backBirthLines, /District\s*[:：\-]?/i)
    );
    const rawBirthDist = birthDistMatch.value;
    const birthMunMatch = firstMatch(
      matchVal(birthLines, MUN_LABEL_NE_RE, /[बव]डा.*$/),
      matchVal(backBirthLines, MUN_LABEL_EN_RE)
    );
    const rawBirthMun = birthMunMatch.value;
    const birthWardMatch = firstMatch(
      matchVal(birthLines, /[बव]?डा\s*नं?\.?\s*[:：\-]?/),
      matchVal(backBirthLines, /W{1,2}a[rn]d\s*No\.?\s*[:：\-]?/i)
    );
    const rawBirthWard = birthWardMatch.value;

    const distMatch = firstMatch(
      matchVal(permLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/),
      matchVal(backPermLines, /District\s*[:：\-]?/i),
      matchVal(frontLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/)
    );
    const rawDist = distMatch.value;
    const munMatch = firstMatch(
      matchVal(permLines, MUN_LABEL_NE_RE, /[बव]डा.*$/),
      matchVal(backPermLines, MUN_LABEL_EN_RE),
      matchVal(frontLines, MUN_LABEL_NE_RE, /[बव]डा.*$/)
    );
    const rawMun = munMatch.value;
    const wardMatch = firstMatch(
      matchVal(permLines, /[बव]डा\s*नं?\.?\s*[:：\-]?/),
      matchVal(backPermLines, /W{1,2}a[rn]d\s*No\.?\s*[:：\-]?/i),
      matchVal(frontLines, /[बव]डा\s*नं?\.?\s*[:：\-]?/)
    );
    const rawWard = wardMatch.value;

    // Family section (Father + CC No., Mother, Spouse)
    const fatherIdx = frontLines.findIndex((l) => /[बव]ा[बव][ु्]?को\s*नाम/.test(l.text));
    const fatherMatch = matchVal(frontLines, /[बव]ा[बव][ु्]?को\s*नाम\s*(?:थर)?\s*[:：\-]?/);
    const rawFather = fatherMatch.value;
    const fatherRowLines = fatherIdx >= 0 ? frontLines.slice(fatherIdx, fatherIdx + 3) : [];
    const fatherNoMatch = matchVal(fatherRowLines, /ना\.?\s*प्र\.?\s*नं?\.?\s*[:：\-]?/);
    const rawFatherNo = fatherNoMatch.value;
    const motherMatch = firstMatch(
      matchVal(frontLines, /आमाको\s*नाम\s*(?:थर)?\s*[:：\-]?/),
      fatherIdx >= 0
        ? matchVal(frontLines.slice(fatherIdx + 2, fatherIdx + 9), /को\s*नाम\s*थर\s*[:：.\-]?/)
        : EMPTY_MATCH
    );
    const rawMother = motherMatch.value;
    const spouseMatch = matchVal(frontLines, /(?:पति\s*\/?\s*पत्नीको|पतिको|पत्नीको)\s*नाम\s*(?:थर)?\s*[:：\-]?/);
    const rawSpouse = spouseMatch.value;

    const typeFallbackLine = sorted.find((l) => /[बव]ंशज|वशज|तशज/.test(l.text)) ?? null;
    const typeMatch = firstMatch(
      matchVal(sorted, /ना\.?\s*कि\.?\s*[:：,\-]?|किसिम\s*[:：\-]?|किसम\s*[:：\-]?/),
      typeFallbackLine ? { value: "वंशज", line: typeFallbackLine } : EMPTY_MATCH
    );
    const rawType = typeMatch.value;
    const officeLineObj = frontLines.find((l) => /प्रशासन\s*का(?:र्?या?|या?र्?)लय/.test(l.text)) ?? null;
    const rawOffice = officeLineObj?.text || "";
    const officerMatch = matchVal(officerLines, /नाम\s*,?\s*थर\s*[:：;.\-/]?/);
    const rawOfficer = officerMatch.value;
    const desigFallbackLine = officerLines.find((l) => /प्रशासकीय\s*अधिकृत/.test(l.text)) ?? null;
    const desigMatch = firstMatch(
      matchVal(officerLines, /दर्?ज[ाो]\s*[:：;.\-/]?/),
      desigFallbackLine ? { value: "प्रशासकीय अधिकृत", line: desigFallbackLine } : EMPTY_MATCH
    );
    const rawDesig = desigMatch.value;
    const issueMatch = matchVal(sorted, /जारी\s*मिति\s*[:：\-/]?/);
    const rawIssue = issueMatch.value;

    const nameSnap = snapPersonName(rawNameNe);
    const titleCaseEn = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    const finalNameEn = rawNameEn ? titleCaseEn(rawNameEn) : nameSnap.english;
    const fatherSnap = snapPersonName(rawFather);
    const motherSnap = snapPersonName(rawMother);
    const spouseSnap = /^x+$/i.test(rawSpouse.trim()) ? { nepali: rawSpouse, english: "N/A", snapped: false } : snapPersonName(rawSpouse);
    const officerSnap = snapPersonName(rawOfficer);
    const birthDistSnap = snapDistrict(rawBirthDist);
    const distSnap = snapDistrict(rawDist || rawOffice.replace(/जिल्ला\s*प्रशासन\s*का(?:र्?या?|या?र्?)लय/, ""));
    const birthMunSnap = snapMunicipality(rawBirthMun, birthDistSnap.english || distSnap.english);
    const munSnap = snapMunicipality(rawMun, distSnap.english);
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
    const issueAd = bsToAd(rawIssue);
    const sexEn = /महिला|female/i.test(rawSex) ? "Female" : /पुरुष|पुरूष|पष|male/i.test(rawSex) ? "Male" : rawSex ? transliterateDeva(rawSex) : "";
    const ctzTypeEn = /[बव]ं?शज|तशज/.test(rawType) ? "Descent" : /अंगीकृत/.test(rawType) ? "Naturalized" : rawType ? transliterateDeva(rawType) : "Descent";
    const desigEn = /प्रशासकीय\s*अधिकृत/.test(rawDesig)
      ? "Administrative Officer"
      : /सहायक\s*प्रमुख\s*जिल्ला/.test(rawDesig)
      ? "Assistant Chief District Officer"
      : /प्रमुख\s*जिल्ला\s*अधिकारी/.test(rawDesig)
      ? "Chief District Officer"
      : /शाखा\s*अधिकृत/.test(rawDesig)
      ? "Section Officer"
      : rawDesig
      ? transliterateDeva(rawDesig)
      : "";

    fields = [
      { key: "citizenshipNo", label: "Citizenship Certificate No.", labelNe: "ना.प्र.नं.", nepali: rawNo, english: neDigitsToAscii(rawNo), ...provenanceFrom(noMatch.line, rawNo), group: "identity" },
      { key: "fullName", label: "Full Name", labelNe: "नाम थर", nepali: nameSnap.nepali, english: finalNameEn, snapped: nameSnap.snapped || !!rawNameEn, rawOcr: rawNameNe || rawNameEn, ...provenanceFrom(nameSourceLine, rawNameNe || rawNameEn), badge: rawNameEn ? "Front+Back" : undefined, group: "identity" },
      { key: "sex", label: "Sex", labelNe: "लिङ्ग", nepali: rawSex || (sexEn === "Female" ? "महिला" : sexEn === "Male" ? "पुरुष" : ""), english: sexEn, ...provenanceFrom(sexMatch.line, rawSex), group: "identity" },
      { key: "dateOfBirth", label: "Date of Birth", labelNe: "जन्म मिति", nepali: rawDob, english: formatBsDateWithAd(rawDob, dobAd), ...provenanceFrom(dobMatch.line, rawDob), badge: dobBadge, group: "identity" },
      { key: "citizenshipType", label: "Citizenship Type", labelNe: "नागरिकताको किसिम", nepali: rawType || "वंशज", english: ctzTypeEn, ...provenanceFrom(typeMatch.line, rawType), group: "identity" },
      { key: "birthDistrict", label: "Birth Place (District)", labelNe: "जन्म स्थान (जिल्ला)", nepali: birthDistSnap.nepali || distSnap.nepali, english: birthDistSnap.english || distSnap.english, snapped: birthDistSnap.snapped, rawOcr: rawBirthDist, ...provenanceFrom(birthDistMatch.line ?? distMatch.line, rawBirthDist || rawDist), badge: birthDistSnap.meta || distSnap.meta, group: "address" },
      { key: "birthMunicipality", label: "Birth Place (VDC / Municipality)", labelNe: "जन्म स्थान (गा.वि.स. / न.पा.)", nepali: birthMunSnap.nepali || rawBirthMun, english: birthMunSnap.english || transliterateDeva(neDigitsToAscii(rawBirthMun)), snapped: birthMunSnap.snapped, rawOcr: rawBirthMun, ...provenanceFrom(birthMunMatch.line, rawBirthMun), group: "address" },
      { key: "birthWardNo", label: "Birth Ward No.", labelNe: "जन्म वडा नं.", nepali: rawBirthWard, english: neDigitsToAscii(rawBirthWard).replace(/[^\d]/g, ""), ...provenanceFrom(birthWardMatch.line, rawBirthWard), group: "address" },
      { key: "district", label: "Permanent District", labelNe: "स्थायी जिल्ला", nepali: distSnap.nepali, english: distSnap.english, snapped: distSnap.snapped, rawOcr: rawDist, ...provenanceFrom(distMatch.line ?? officeLineObj, rawDist), badge: distSnap.meta, group: "address" },
      { key: "municipality", label: "Permanent Municipality / VDC", labelNe: "स्थायी न.पा. / गा.वि.स.", nepali: munSnap.nepali, english: munSnap.english || transliterateDeva(neDigitsToAscii(rawMun)), snapped: munSnap.snapped, rawOcr: rawMun, ...provenanceFrom(munMatch.line, rawMun), group: "address" },
      { key: "wardNo", label: "Permanent Ward No.", labelNe: "स्थायी वडा नं.", nepali: rawWard, english: neDigitsToAscii(rawWard).replace(/[^\d]/g, ""), ...provenanceFrom(wardMatch.line, rawWard), group: "address" },
      { key: "fatherName", label: "Father's Full Name", labelNe: "बाबुको नाम थर", nepali: fatherSnap.nepali, english: fatherSnap.english, snapped: fatherSnap.snapped, rawOcr: rawFather, ...provenanceFrom(fatherMatch.line, rawFather), group: "family" },
      { key: "fatherCitizenshipNo", label: "Father's C.C. No.", labelNe: "बाबुको ना.प्र.नं.", nepali: rawFatherNo, english: neDigitsToAscii(rawFatherNo), ...provenanceFrom(fatherNoMatch.line, rawFatherNo), group: "family" },
      { key: "motherName", label: "Mother's Full Name", labelNe: "आमाको नाम थर", nepali: motherSnap.nepali, english: motherSnap.english, snapped: motherSnap.snapped, rawOcr: rawMother, ...provenanceFrom(motherMatch.line, rawMother), group: "family" },
      { key: "spouseName", label: "Spouse's Name", labelNe: "पति / पत्नीको नाम", nepali: spouseSnap.nepali, english: spouseSnap.english, snapped: spouseSnap.snapped, rawOcr: rawSpouse, ...provenanceFrom(spouseMatch.line, rawSpouse), group: "family" },
      { key: "issuingOffice", label: "Issuing Authority", labelNe: "जारी गर्ने कार्यालय", nepali: rawOffice || (distSnap.nepali ? `जिल्ला प्रशासन कार्यालय, ${distSnap.nepali}` : ""), english: distSnap.english ? `District Administration Office, ${distSnap.english}` : "District Administration Office", ...provenanceFrom(officeLineObj, rawOffice), group: "office" },
      { key: "issuingOfficer", label: "Issuing Officer", labelNe: "जारी गर्ने अधिकारी", nepali: officerSnap.nepali, english: officerSnap.english, snapped: officerSnap.snapped, rawOcr: rawOfficer, ...provenanceFrom(officerMatch.line, rawOfficer), group: "office" },
      { key: "issuingDesignation", label: "Officer Designation", labelNe: "दर्जा", nepali: rawDesig, english: desigEn, ...provenanceFrom(desigMatch.line, rawDesig), group: "office" },
      { key: "issueDate", label: "Issued Date", labelNe: "जारी मिति", nepali: rawIssue, english: formatBsDateWithAd(rawIssue, issueAd), ...provenanceFrom(issueMatch.line, rawIssue), badge: issueAd ? "B.S. → A.D." : undefined, group: "office" },
    ];
  } else if (docType === "lalpurja") {
    const ownerMatch = matchVal(sorted, /जग्गाधनीको\s*नाम\s*(?:थर)?\s*[:：\-]?|नाम\s*थर\s*[:：\-]?/);
    const fatherMatch = matchVal(sorted, /(?:[बव]ा[बव]ु|पति)(?:को)?\s*नाम\s*[:：\-]?/);
    const distMatch = matchVal(sorted, /जिल्ला\s*[:：\-]?/);
    const munMatch = matchVal(
      sorted,
      /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?/
    );
    const wardMatch = matchVal(sorted, /[बव]डा\s*नं?\.?\s*[:：\-]?/);
    const sheetMatch = matchVal(sorted, /(?:नक्सा\s*)?सिट\s*नं?\.?\s*[:：\-]?/);
    const kittaMatch = matchVal(sorted, /कित्ता\s*नं?\.?\s*[:：\-]?/);
    const areaMatch = matchVal(sorted, /क्षेत्रफल\s*[:：\-]?/);
    const gradeMatch = matchVal(sorted, /किसिम\s*[:：\-]?/);

    const rawOwner = ownerMatch.value;
    const rawFather = fatherMatch.value;
    const rawDist = distMatch.value;
    const rawMun = munMatch.value;
    const rawWard = wardMatch.value;
    const rawSheet = sheetMatch.value;
    const rawKitta = kittaMatch.value;
    const rawArea = areaMatch.value;
    const rawGrade = gradeMatch.value;

    const ownerSnap = snapPersonName(rawOwner);
    const fatherSnap = snapPersonName(rawFather);
    const distSnap = snapDistrict(rawDist);
    const munSnap = snapMunicipality(rawMun, distSnap.english);
    const areaConv = convertNepalArea(rawArea, { district: distSnap.english || rawDist });
    const gradeEn = /अब्बल/.test(rawGrade) ? "Abal (Grade A)" : /दोयम/.test(rawGrade) ? "Doyam (Grade B)" : /सिम/.test(rawGrade) ? "Sim (Grade C)" : /चाहर/.test(rawGrade) ? "Chahar (Grade D)" : transliterateDeva(rawGrade);

    fields = [
      { key: "ownerName", label: "Landowner Full Name", labelNe: "जग्गाधनीको नाम थर", nepali: ownerSnap.nepali, english: ownerSnap.english, snapped: ownerSnap.snapped, rawOcr: rawOwner, ...provenanceFrom(ownerMatch.line, rawOwner), group: "identity" },
      { key: "fatherName", label: "Father / Husband's Name", labelNe: "बाबु / पतिको नाम", nepali: fatherSnap.nepali, english: fatherSnap.english, snapped: fatherSnap.snapped, rawOcr: rawFather, ...provenanceFrom(fatherMatch.line, rawFather), group: "family" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, snapped: distSnap.snapped, rawOcr: rawDist, ...provenanceFrom(distMatch.line, rawDist), badge: distSnap.meta, group: "address" },
      { key: "municipality", label: "Municipality / VDC", labelNe: "न.पा. / गा.वि.स.", nepali: munSnap.nepali, english: munSnap.english || transliterateDeva(neDigitsToAscii(rawMun)), snapped: munSnap.snapped, rawOcr: rawMun, ...provenanceFrom(munMatch.line, rawMun), group: "address" },
      { key: "wardNo", label: "Ward No.", labelNe: "वडा नं.", nepali: rawWard, english: neDigitsToAscii(rawWard), ...provenanceFrom(wardMatch.line, rawWard), group: "address" },
      { key: "sheetNo", label: "Map Sheet No.", labelNe: "नक्सा सिट नं.", nepali: rawSheet, english: neDigitsToAscii(rawSheet), ...provenanceFrom(sheetMatch.line, rawSheet), group: "property" },
      { key: "kittaNo", label: "Plot / Parcel (Kitta) No.", labelNe: "कित्ता नं.", nepali: rawKitta, english: neDigitsToAscii(rawKitta), ...provenanceFrom(kittaMatch.line, rawKitta), group: "property" },
      { key: "area", label: "Land Area", labelNe: "क्षेत्रफल", nepali: rawArea, english: areaConv ? `${neDigitsToAscii(rawArea)} (${areaConv})` : neDigitsToAscii(rawArea), ...provenanceFrom(areaMatch.line, rawArea), badge: areaConv ? "Area Converted" : undefined, group: "property" },
      { key: "landType", label: "Land Grade / Category", labelNe: "जग्गाको किसिम", nepali: rawGrade, english: gradeEn, ...provenanceFrom(gradeMatch.line, rawGrade), group: "property" },
      { key: "office", label: "Land Revenue Office", labelNe: "मालपोत कार्यालय", nepali: distSnap.nepali ? `मालपोत कार्यालय, ${distSnap.nepali}` : "", english: distSnap.english ? `Land Revenue Office, ${distSnap.english}` : "Land Revenue Office", ...provenanceFrom(distMatch.line, distSnap.nepali ? `मालपोत कार्यालय, ${distSnap.nepali}` : ""), group: "office" },
    ];
  } else if (docType === "tax_receipt") {
    const receiptMatch = matchVal(sorted, /रसिद\s*नं?\.?\s*[:：\-]?/);
    const fyMatch = matchVal(sorted, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/);
    const dateMatch = matchVal(sorted, /मिति\s*[:：\-]?/);
    const taxpayerMatch = matchVal(sorted, /(?:करदाताको\s*नाम|नाम\s*थर|बुझाउनेको\s*नाम)\s*[:：\-]?/);
    const distMatch = matchVal(sorted, /जिल्ला\s*[:：\-]?/);
    const munInlineRe = /([\u0900-\u097F][\u0900-\u097F\s]{1,35}?(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका))/;
    const munInlineLine = sorted.find((l) => munInlineRe.test(l.text)) ?? null;
    const munInlineVal = munInlineLine?.text.match(munInlineRe)?.[1] ?? "";
    const munMatch = firstMatch(
      matchVal(
        sorted,
        /(?:(?:^|\s)(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)\s*[:：\-]|(?:उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?)/
      ),
      munInlineVal ? { value: munInlineVal, line: munInlineLine } : EMPTY_MATCH
    );
    const kittaMatch = matchVal(sorted, /कित्ता\s*नं?\.?\s*[:：\-]?/);
    const totalMatch = matchVal(sorted, /(?:जम्मा|कुल\s*रकम|रकम\s*रु\.?)\s*[:：\-]?/);

    const rawReceipt = receiptMatch.value;
    const rawFy = fyMatch.value;
    const rawDate = dateMatch.value;
    const rawTaxpayer = taxpayerMatch.value;
    const rawDist = distMatch.value;
    const rawMun = munMatch.value;
    const rawKitta = kittaMatch.value;
    const rawTotal = totalMatch.value;

    const nameSnap = snapPersonName(rawTaxpayer);
    const distSnap = snapDistrict(rawDist);
    const munSnap = snapMunicipality(rawMun, distSnap.english);
    const dateAd = bsToAd(rawDate);
    const words = nprToWords(rawTotal);

    fields = [
      { key: "receiptNo", label: "Receipt Number", labelNe: "रसिद नं.", nepali: rawReceipt, english: neDigitsToAscii(rawReceipt), ...provenanceFrom(receiptMatch.line, rawReceipt), group: "office" },
      { key: "fiscalYear", label: "Fiscal Year", labelNe: "आर्थिक वर्ष", nepali: rawFy, english: neDigitsToAscii(rawFy), ...provenanceFrom(fyMatch.line, rawFy), group: "financial" },
      { key: "paymentDate", label: "Payment Date", labelNe: "मिति", nepali: rawDate, english: formatBsDateWithAd(rawDate, dateAd), ...provenanceFrom(dateMatch.line, rawDate), badge: dateAd ? "B.S. → A.D." : undefined, group: "office" },
      { key: "taxpayerName", label: "Taxpayer Full Name", labelNe: "करदाताको नाम", nepali: nameSnap.nepali, english: nameSnap.english, snapped: nameSnap.snapped, rawOcr: rawTaxpayer, ...provenanceFrom(taxpayerMatch.line, rawTaxpayer), group: "identity" },
      { key: "municipality", label: "Issuing Municipality / Ward", labelNe: "नगरपालिका / वडा", nepali: munSnap.nepali, english: munSnap.english || transliterateDeva(neDigitsToAscii(rawMun)), snapped: munSnap.snapped, rawOcr: rawMun, ...provenanceFrom(munMatch.line, rawMun), group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, snapped: distSnap.snapped, rawOcr: rawDist, ...provenanceFrom(distMatch.line, rawDist), badge: distSnap.meta, group: "address" },
      { key: "kittaNo", label: "Parcel / Kitta No.", labelNe: "कित्ता नं.", nepali: rawKitta, english: neDigitsToAscii(rawKitta), ...provenanceFrom(kittaMatch.line, rawKitta), group: "property" },
      { key: "totalPaid", label: "Total Tax Paid (NPR)", labelNe: "जम्मा बुझाएको रकम", nepali: rawTotal, english: rawTotal ? `NPR ${neDigitsToAscii(rawTotal)}` : "", ...provenanceFrom(totalMatch.line, rawTotal), group: "financial" },
      { key: "amountWords", label: "Amount in Words", labelNe: "अक्षरेपी", nepali: "", english: words, badge: words ? "Auto-Words" : undefined, group: "financial" },
    ];
  } else {
    const isCodeLike = (s: string) => /[०-९0-9]{2,}/.test(s) && s.length <= 28 && !/[।]/.test(s);
    const extractFy = (s: string) => {
      const m = s.match(/([०-९0-9]{4}\s*[./\-]\s*[०-९0-9]{2,4})/);
      return m ? m[1].replace(/\s+/g, "") : "";
    };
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

    const rawApplicantLine = sorted.find((l) => /^(?:श्री|सुश्री|करदाता|नाम\s*थर)\s*[:：\-]?\s*\S/.test(l.text.trim())) ?? null;
    const applicantFallback = matchVal(sorted, /(?:नाम\s*थर|श्री|सुश्री|करदाता)\s*[:：\-]?/);
    const rawApplicant = rawApplicantLine
      ? rawApplicantLine.text.trim().replace(/^(?:श्री|सुश्री|करदाताको\s*नाम|करदाता|नाम\s*थर)\s*[:：\-]?\s*/, "")
      : applicantFallback.value;
    const applicantLine = rawApplicantLine ?? applicantFallback.line;

    const panCand = matchVal(sorted, /(?:स्थायी\s*लेखा\s*नं?\.?|PAN)\s*[:：\-]?/i);
    const rawPan = (neDigitsToAscii(panCand.value).match(/\d{9}/) ? panCand.value.match(/[०-९0-9]{9}/)?.[0] || panCand.value : extractCode(panCand.value));

    const fyLineObj = sorted.find((l) => /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?\s*[०-९0-9]{4}/.test(l.text)) ?? null;
    const fyFallback = matchVal(sorted, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/);
    const rawFy = fyLineObj
      ? extractFy(fyLineObj.text.slice(fyLineObj.text.search(/(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)/)))
      : extractFy(fyFallback.value);
    const fyLine = fyLineObj ?? fyFallback.line;

    // Issuing Office: Inland Revenue Office / Taxpayer Service Office / Municipality
    const IRO_BRANCH_EN: Record<string, string> = {
      "नयाँबानेश्वर": "New Baneshwor",
      "नयाबानेश्वर": "New Baneshwor",
      "बानेश्वर": "Baneshwor",
      "बालाजु": "Balaju",
      "चाबहिल": "Chabahil",
      "कलंकी": "Kalanki",
      "पुतलीसडक": "Putalisadak",
      "त्रिपुरेश्वर": "Tripureshwor",
      "महाराजगञ्ज": "Maharajgunj",
      "ललितपुर": "Lalitpur",
      "भक्तपुर": "Bhaktapur",
      "पोखरा": "Pokhara",
      "हेटौंडा": "Hetauda",
      "हेटौडा": "Hetauda",
      "भरतपुर": "Bharatpur",
      "विराटनगर": "Biratnagar",
      "वीरगञ्ज": "Birgunj",
      "बुटवल": "Butwal",
      "धरान": "Dharan",
      "नेपालगञ्ज": "Nepalgunj",
      "धनगढी": "Dhangadhi",
      "जनकपुर": "Janakpur",
    };
    const iroLineObj = sorted.find((l) => /आन्तरिक\s*राजस्व\s*कार्यालय/.test(l.text)) ?? null;
    const tsoLineObj = sorted.find((l) => /करदाता\s*सेवा\s*कार्यालय/.test(l.text)) ?? null;
    const munLineObj = sorted.find((l) => /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)/.test(l.text)) ?? null;
    const iroLine = iroLineObj?.text.trim() || "";
    const tsoLine = tsoLineObj?.text.trim() || "";
    const munLine = munLineObj?.text.trim() || "";
    const officeSourceLine = iroLineObj ?? tsoLineObj ?? munLineObj;

    let officeNe = "";
    let officeEn = "";
    let officeSnapped = false;
    if (iroLine) {
      officeNe = iroLine;
      const branchNe = iroLine.replace(/.*आन्तरिक\s*राजस्व\s*कार्यालय\s*[,:\-]?\s*/, "").trim();
      const branchSnap = IRO_BRANCH_EN[branchNe] || snapMunicipality(branchNe).english || transliterateDeva(branchNe);
      officeEn = branchSnap ? `Inland Revenue Office, ${branchSnap}` : "Inland Revenue Office";
      officeSnapped = Boolean(IRO_BRANCH_EN[branchNe]);
    } else if (tsoLine) {
      officeNe = tsoLine;
      const branchNe = tsoLine.replace(/.*करदाता\s*सेवा\s*कार्यालय\s*[,:\-]?\s*/, "").trim();
      const branchSnap = IRO_BRANCH_EN[branchNe] || snapMunicipality(branchNe).english || transliterateDeva(branchNe);
      officeEn = branchSnap ? `Taxpayer Service Office, ${branchSnap}` : "Taxpayer Service Office";
      officeSnapped = Boolean(IRO_BRANCH_EN[branchNe]);
    } else if (munLine) {
      const mSnap = snapMunicipality(munLine);
      officeNe = mSnap.nepali || munLine;
      officeEn = mSnap.english || transliterateDeva(neDigitsToAscii(munLine));
      officeSnapped = mSnap.snapped;
    }

    // District: match "<District> जिल्ला", explicit "जिल्ला: <District>", or known district in address lines
    let rawDist = "";
    let distSourceLine: LineResult | null = null;
    for (const l of sorted) {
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
          const cand = snapDistrict(w);
          if (cand.snapped) {
            rawDist = cand.nepali;
            distSourceLine = l;
            break;
          }
        }
        if (rawDist) break;
      }
    }

    // Bottom income / tax table cells (e.g. पारिश्रमिक आय रु | दाखिला भएको आयकर रु)
    let rawIncome = "";
    let rawTaxPaid = "";
    let incomeSourceLine: LineResult | null = null;
    let taxPaidSourceLine: LineResult | null = null;
    const incomeHdr = sorted.find((l) => /पारिश्रमिक\s*आय|करयोग्य\s*आय/.test(l.text));
    if (incomeHdr) {
      const numsBelow = sorted
        .filter((l) => l.box[1] > incomeHdr.box[1] && l.box[1] < incomeHdr.box[1] + 120 && /^[०-९0-9,]+\.[०-९0-9]{2}$/.test(l.text.trim()))
        .sort((a, b) => a.box[0] - b.box[0]);
      if (numsBelow.length >= 1) {
        rawIncome = numsBelow[0].text.trim();
        incomeSourceLine = numsBelow[0];
      }
      if (numsBelow.length >= 2) {
        rawTaxPaid = numsBelow[1].text.trim();
        taxPaidSourceLine = numsBelow[1];
      }
    }
    if ((!rawIncome || !rawTaxPaid) && tables.length) {
      for (const tbl of tables) {
        for (let r = 0; r < tbl.grid.length - 1; r++) {
          const row = tbl.grid[r];
          const nextRow = tbl.grid[r + 1];
          const incCol = row.findIndex((c) => /पारिश्रमिक\s*आय|करयोग्य\s*आय/.test(c));
          const taxCol = row.findIndex((c) => /दाखिला.*आयकर|आयकर\s*रु/.test(c));
          if (!rawIncome && incCol >= 0 && nextRow[incCol]?.trim()) {
            rawIncome = nextRow[incCol].trim();
            incomeSourceLine = sorted.find((l) => l.text.trim() === rawIncome) ?? null;
          }
          if (!rawTaxPaid && taxCol >= 0 && nextRow[taxCol]?.trim()) {
            rawTaxPaid = nextRow[taxCol].trim();
            taxPaidSourceLine = sorted.find((l) => l.text.trim() === rawTaxPaid) ?? null;
          }
        }
      }
    }

    const nameSnap = snapPersonName(rawApplicant);
    const distSnap = snapDistrict(rawDist);
    const dateAd = bsToAd(rawDate);
    const fyEn = neDigitsToAscii(rawFy).replace(/\./g, "/");

    fields = [
      { key: "refNo", label: "Reference / Cert. No.", labelNe: "च.नं. / नं.", nepali: rawRef, english: neDigitsToAscii(rawRef), ...provenanceFrom(refLine, rawRef), group: "office" },
      { key: "dispatchNo", label: "Dispatch / Patra Sankhya", labelNe: "प.सं.", nepali: rawDispatch, english: neDigitsToAscii(rawDispatch), ...provenanceFrom(dispatchLine, rawDispatch), group: "office" },
      { key: "issueDate", label: "Certificate Date", labelNe: "मिति", nepali: rawDate, english: formatBsDateWithAd(rawDate, dateAd), ...provenanceFrom(dateCand.line, rawDate), badge: dateAd ? "B.S. → A.D." : undefined, group: "office" },
      { key: "applicantName", label: "Applicant / Entity Name", labelNe: "निवेदक / करदाताको नाम", nepali: nameSnap.nepali, english: nameSnap.english, snapped: nameSnap.snapped, rawOcr: rawApplicant, ...provenanceFrom(applicantLine, rawApplicant), group: "identity" },
      { key: "panNo", label: "PAN Number", labelNe: "स्थायी लेखा नं.", nepali: rawPan, english: neDigitsToAscii(rawPan).replace(/[^\d]/g, ""), ...provenanceFrom(panCand.line, rawPan), group: "financial" },
      { key: "fiscalYear", label: "Cleared Fiscal Year(s)", labelNe: "आर्थिक वर्ष", nepali: rawFy, english: fyEn, ...provenanceFrom(fyLine, rawFy), group: "financial" },
      { key: "taxableIncome", label: "Remuneration / Income (NPR)", labelNe: "पारिश्रमिक आय रु.", nepali: rawIncome, english: rawIncome ? `NPR ${neDigitsToAscii(rawIncome)}` : "", ...provenanceFrom(incomeSourceLine, rawIncome), group: "financial" },
      { key: "taxPaid", label: "Income Tax Paid (NPR)", labelNe: "दाखिला आयकर रु.", nepali: rawTaxPaid, english: rawTaxPaid ? `NPR ${neDigitsToAscii(rawTaxPaid)}` : "", ...provenanceFrom(taxPaidSourceLine, rawTaxPaid), group: "financial" },
      { key: "municipality", label: "Issuing Office", labelNe: "कार्यालय / न.पा.", nepali: officeNe, english: officeEn, snapped: officeSnapped, rawOcr: iroLine || tsoLine || munLine, ...provenanceFrom(officeSourceLine, iroLine || tsoLine || munLine), group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, snapped: distSnap.snapped, rawOcr: rawDist, ...provenanceFrom(distSourceLine, rawDist), badge: distSnap.meta, group: "address" },
    ];
  }

  const snappedCount = fields.filter((f) => f.snapped).length;
  return { docType, detectedAuto: !forcedType, fields, snappedCount, avgConfidence };
}

/** Formats extracted fields, detected tables, and raw OCR lines into clean GitHub-Flavored Markdown. */
export function buildMarkdown(
  docName: string,
  pageNum: number,
  docType: DocType,
  fields: ExtractedField[],
  lines: LineResult[],
  tables: TableResult[] = []
): string {
  const filled = fields.filter((f) => f.english.trim() || f.nepali.trim());
  const tableRows = filled
    .map((f) => {
      const label = escapeMarkdownCell(f.label);
      const nepali = escapeMarkdownCell(f.nepali) || "—";
      const english = escapeMarkdownCell(f.english) || "—";
      return `| ${label} | ${nepali} | ${english} |`;
    })
    .join("\n");
  const rawLines = lines
    .filter((l) => !l.isTableCell)
    .map((l) => `- ${l.text}${l.review ? " _(review)_" : ""}`)
    .join("\n");

  const sections: string[] = [
    `# ${DOC_META[docType].title} — ${docName} (Page ${pageNum})`,
    "",
    "| Field | Nepali | English |",
    "| :--- | :--- | :--- |",
    tableRows || "| — | — | — |",
  ];

  const renderedTables = tables
    .map((t) => (t.markdown && t.markdown.trim() ? t.markdown.trim() : toMarkdownTable(t.grid)))
    .filter(Boolean);
  if (renderedTables.length > 0) {
    sections.push("", "## Detected Tables", "", renderedTables.join("\n\n"));
  }

  sections.push("", "## Raw OCR Lines", rawLines || "_No text detected._");
  return sections.join("\n");
}

/** Formats extracted fields, detected tables, and OCR lines into structured JSON export payload. */
export function buildJsonExport(params: {
  file: string | null;
  page: number;
  pageCount: number;
  documentType: DocType;
  fields: ExtractedField[];
  tables: TableResult[];
  lines: LineResult[];
}): string {
  return JSON.stringify(
    {
      file: params.file,
      page: params.page,
      pageCount: params.pageCount,
      documentType: params.documentType,
      fields: Object.fromEntries(
        params.fields.map((f) => [f.key, { nepali: f.nepali, english: f.english }])
      ),
      tables: params.tables.map((t) => ({
        box: t.box,
        rows: t.rows,
        cols: t.cols,
        grid: t.grid,
        cells: t.cells.map((c) => ({
          row: c.row,
          col: c.col,
          rowSpan: c.rowSpan,
          colSpan: c.colSpan,
          text: c.text,
        })),
        markdown: t.markdown,
      })),
      lines: params.lines.map((l) => ({
        text: l.text,
        confidence: +l.confidence.toFixed(3),
        box: l.box,
        isTableCell: Boolean(l.isTableCell),
        ...(l.review ? { review: true } : {}),
      })),
    },
    null,
    2
  );
}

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
