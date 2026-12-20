/* Modular Document Registry for Pebble Lantern
   Registers 7 commercial Nepali document types + 1 generic fallback:
   1. citizenship      (नेपाली नागरिकताको प्रमाणपत्र)
   2. lalpurja         (जग्गाधनी दर्ता प्रमाण पुर्जा)
   3. tax_receipt      (सम्पत्ति / मालपोत कर रसिद)
   4. tax_clearance    (कर चुक्ता प्रमाणपत्र)
   5. pan_certificate  (स्थायी लेखा नम्बर दर्ता प्रमाणपत्र)
   6. pension          (निवृत्तिभरण अधिकार पत्र / पट्टा)
   7. agreement        (करार / सम्झौता पत्र)
   8. generic          (Generic Document fallback)

   Adding a new document type only requires registering one DocModule here —
   no switch blocks in App.tsx, FieldEditor.tsx, DocTypeSelector.tsx, or CertificatePreview.tsx.
*/

import type { LineResult, TableResult } from "./ocrClient";
import {
  bsToAd,
  convertNepalArea,
  neDigitsToAscii,
  nprToWords,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  transliterateDeva,
} from "./nepaliGazetteer";

export type DocType =
  | "citizenship"
  | "lalpurja"
  | "tax_receipt"
  | "tax_clearance"
  | "pan_certificate"
  | "pension"
  | "agreement"
  | "generic";

export type DocCategory =
  | "identity"
  | "land"
  | "tax"
  | "pension_agreements"
  | "fallback";

export type NormalizerKind =
  | "person_name"
  | "district"
  | "municipality"
  | "bs_date"
  | "nepal_area"
  | "npr_amount"
  | "numeric_code"
  | "text";

export type FieldGroup =
  | "identity"
  | "address"
  | "family"
  | "property"
  | "financial"
  | "office";

export interface ExtractedField {
  key: string;
  label: string;
  labelNe: string;
  nepali: string;
  english: string;
  normalizer: NormalizerKind;
  snapped?: boolean;
  rawOcr?: string;
  badge?: string;
  group: FieldGroup;
  /** Optional sibling field key (e.g. "amountWords") auto-updated when an npr_amount field changes. */
  derivedWordsKey?: string;
  /** Optional sibling district field key used for district-aware municipality/area normalization (defaults to "district"). */
  districtKey?: string;
  /** When true, FieldEditor hides the Nepali input column (e.g. English-only amountWords). */
  readOnlyNepali?: boolean;
}

export interface StructuredTableColumn {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
}

export interface StructuredTable {
  id: string;
  title: string;
  columns: StructuredTableColumn[];
  rows: Record<string, string>[];
}

export interface ParsedDocument {
  docType: DocType;
  detectedAuto: boolean;
  fields: ExtractedField[];
  tables?: StructuredTable[];
  snappedCount: number;
  avgConfidence: number;
}

export interface DocMeta {
  id: DocType;
  title: string;
  titleNe: string;
  short: string;
  subtitle: string;
  headerTop: string;
  headerSub: string;
  certTitle: string;
}

export interface ClassifierRule {
  pattern: RegExp;
  weight: number;
}

export interface CertificateMetaItem {
  label: string;
  key: string;
}

export type CertificateSection =
  | {
      type: "summary_grid";
      title?: string;
      boxed?: boolean;
      items: { label: string; key: string }[];
    }
  | {
      type: "kv_table";
      title?: string;
      /** Specific field keys to render; if omitted, renders all populated fields. */
      keys?: string[];
    }
  | {
      type: "table";
      /** Matches StructuredTable.id; if omitted, renders all structured tables. */
      tableId?: string;
      title?: string;
      emptyText?: string;
    }
  | {
      type: "clause";
      text: string;
    };

export interface CertificateAuthorityBlock {
  sealLabel: string;
  officerHeading: string;
  officerTitle: string;
  signatureText?: string;
  officerNameKey?: string;
  designationKey?: string;
  dateKey?: string;
}

export interface CertificateLayoutTemplate {
  mode: "citizenship_official" | "declarative";
  headerTop: string;
  headerSub: string;
  /** Optional field key whose English value dynamically overrides headerSub when populated. */
  headerSubFieldKey?: string;
  statutoryNote?: string;
  certTitle: string;
  /** Optional field key whose English value overrides certTitle when populated (e.g., agreementTitle). */
  certTitleFieldKey?: string;
  metaRow?: {
    left: CertificateMetaItem[];
    right: CertificateMetaItem[];
  };
  sections: CertificateSection[];
  authorityBlock?: CertificateAuthorityBlock;
  footerNote?: string;
}

export interface DocDemoSample {
  lines: string[];
  tables?: TableResult[];
}

export interface DocModule {
  id: DocType;
  category: DocCategory;
  meta: DocMeta;
  classifierRules: ClassifierRule[];
  parse: (
    sortedLines: LineResult[],
    tables: TableResult[]
  ) => {
    fields: ExtractedField[];
    tables?: StructuredTable[];
  };
  certificateLayout: CertificateLayoutTemplate;
  demoSample: DocDemoSample;
}

export interface DocCategoryGroup {
  id: DocCategory;
  label: string;
  types: DocType[];
}

export const DOC_CATEGORY_GROUPS: DocCategoryGroup[] = [
  { id: "identity", label: "Identity & Civic", types: ["citizenship"] },
  { id: "land", label: "Land & Property", types: ["lalpurja"] },
  { id: "tax", label: "Tax & Revenue", types: ["tax_receipt", "tax_clearance", "pan_certificate"] },
  { id: "pension_agreements", label: "Pension & Agreements", types: ["pension", "agreement"] },
  { id: "fallback", label: "Fallback", types: ["generic"] },
];

// ---------------------------------------------------------------------------
// Shared Normalization Engine (used by both App.tsx and FieldEditor.tsx)
// ---------------------------------------------------------------------------

export function toCleanEnglishText(val: string): string {
  const ascii = neDigitsToAscii(val)
    .replace(/उ\.?\s*म\.?\s*न\.?\s*पा\.?/g, "Sub-Metropolitan")
    .replace(/म\.?\s*न\.?\s*पा\.?/g, "Metropolitan")
    .replace(/न\.?\s*पा\.?/g, "Municipality")
    .replace(/गा\.?\s*[बव]ि\.?\s*स\.?/g, "V.D.C.")
    .replace(/गा\.?\s*पा\.?/g, "Rural Municipality")
    .replace(/[बव]डा\s*नं?\.?/g, "Ward No.")
    .replace(/जिल्ला/g, "District");
  return /[\u0900-\u097F]/.test(ascii) ? transliterateDeva(ascii) : ascii;
}

export interface NormalizeOptions {
  /** When true (e.g. assigning an OCR box in ScanCanvas), replaces nepali with snapped nepali & records rawOcr. */
  snapNepali?: boolean;
  /** Optional district name (English or Nepali) for disambiguating municipalities and Terai/Hill land area units. */
  districtHint?: string;
}

export function normalizeFieldValue(
  field: Pick<ExtractedField, "normalizer" | "derivedWordsKey">,
  rawText: string,
  options: NormalizeOptions = {}
): { patch: Partial<ExtractedField>; derivedPatches?: Record<string, Partial<ExtractedField>> } {
  const val = options.snapNepali ? rawText.trim() : rawText;
  const patch: Partial<ExtractedField> = {
    nepali: val,
    snapped: false,
    ...(options.snapNepali ? { rawOcr: val } : {}),
  };
  let derivedPatches: Record<string, Partial<ExtractedField>> | undefined;

  switch (field.normalizer) {
    case "district": {
      const s = snapDistrict(val);
      if (options.snapNepali) {
        patch.nepali = s.nepali || val;
        patch.snapped = s.snapped;
      }
      patch.english = s.english || toCleanEnglishText(val);
      patch.badge = s.meta;
      break;
    }
    case "municipality": {
      const s = snapMunicipality(val, options.districtHint);
      if (options.snapNepali) {
        patch.nepali = s.nepali || val;
        patch.snapped = s.snapped;
      }
      patch.english = s.english || toCleanEnglishText(val);
      break;
    }
    case "person_name": {
      const s = snapPersonName(val);
      if (options.snapNepali) {
        patch.nepali = s.nepali || val;
        patch.snapped = s.snapped;
      }
      patch.english = s.english || toCleanEnglishText(val);
      break;
    }
    case "bs_date": {
      const ad = bsToAd(val);
      patch.english = ad ? `${neDigitsToAscii(val)} B.S. (${ad})` : toCleanEnglishText(val);
      patch.badge = ad ? "B.S. → A.D." : undefined;
      break;
    }
    case "nepal_area": {
      const conv = convertNepalArea(
        val,
        options.districtHint ? { district: options.districtHint } : undefined
      );
      patch.english = conv ? `${neDigitsToAscii(val)} (${conv})` : toCleanEnglishText(val);
      patch.badge = conv ? "Area Converted" : undefined;
      break;
    }
    case "npr_amount": {
      const cleanAmt = neDigitsToAscii(val).trim();
      patch.english = cleanAmt ? `NPR ${cleanAmt}` : "";
      if (field.derivedWordsKey) {
        const words = nprToWords(val);
        if (words) {
          derivedPatches = {
            [field.derivedWordsKey]: { english: words, badge: "Auto-Words" },
          };
        }
      }
      break;
    }
    case "numeric_code": {
      patch.english = neDigitsToAscii(val);
      break;
    }
    case "text":
    default: {
      patch.english = toCleanEnglishText(val);
      break;
    }
  }

  return { patch, derivedPatches };
}

export function applyNormalizedFieldEdit(
  fields: ExtractedField[],
  fieldKey: string,
  rawText: string,
  options: NormalizeOptions = {}
): ExtractedField[] {
  const target = fields.find((f) => f.key === fieldKey);
  if (!target) return fields;
  const distKey = target.districtKey ?? "district";
  const distField = fields.find((x) => x.key === distKey);
  const districtHint =
    options.districtHint ?? (distField?.english || distField?.nepali || undefined);
  const { patch, derivedPatches } = normalizeFieldValue(target, rawText, {
    ...options,
    districtHint,
  });
  return fields.map((f) => {
    if (f.key === fieldKey) return { ...f, ...patch };
    if (derivedPatches && derivedPatches[f.key]) {
      return { ...f, ...derivedPatches[f.key] };
    }
    return f;
  });
}

// ---------------------------------------------------------------------------
// Shared Parsing Helpers
// ---------------------------------------------------------------------------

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

function findRightValue(anchor: LineResult, all: LineResult[]): string {
  const [ax, ay, aw, ah] = anchor.box;
  if (!aw && !ah) return "";
  const acy = ay + ah / 2;
  const axEnd = ax + aw;
  const cands = all
    .filter((o) => {
      if (o === anchor) return false;
      const [ox, oy, ow, oh] = o.box;
      if (!ow && !oh) return false;
      const ocy = oy + oh / 2;
      const maxH = Math.max(ah, oh, 12);
      return (
        Math.abs(ocy - acy) <= maxH * 0.95 &&
        ox >= axEnd - 24 &&
        ox - axEnd <= Math.max(480, ah * 22)
      );
    })
    .sort((a, b) => a.box[0] - b.box[0]);

  const collected: string[] = [];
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
    prevEnd = Math.max(prevEnd, ox + ow);
    prevMaxH = maxH;
  }

  return collected.length ? cleanVal(collected.join(" ")) : "";
}

function matchVal(lines: LineResult[], regex: RegExp, cutRegex?: RegExp): string {
  for (const l of lines) {
    if (regex.test(l.text)) {
      let v = stripAfter(l.text, regex);
      if (!v) v = findRightValue(l, lines);
      if (cutRegex) v = cleanVal(v.replace(cutRegex, ""));
      if (v) return v;
    }
  }
  return "";
}

const IRO_BRANCH_EN: Record<string, string> = {
  नयाँबानेश्वर: "New Baneshwor",
  नयाबानेश्वर: "New Baneshwor",
  बानेश्वर: "Baneshwor",
  बालाजु: "Balaju",
  चाबहिल: "Chabahil",
  कलंकी: "Kalanki",
  पुतलीसडक: "Putalisadak",
  त्रिपुरेश्वर: "Tripureshwor",
  महाराजगञ्ज: "Maharajgunj",
  ललितपुर: "Lalitpur",
  भक्तपुर: "Bhaktapur",
  पोखरा: "Pokhara",
  हेटौंडा: "Hetauda",
  हेटौडा: "Hetauda",
  भरतपुर: "Bharatpur",
  विराटनगर: "Biratnagar",
  वीरगञ्ज: "Birgunj",
  बुटवल: "Butwal",
  धरान: "Dharan",
  नेपालगञ्ज: "Nepalgunj",
  धनगढी: "Dhangadhi",
  जनकपुर: "Janakpur",
};

function parseRevenueOffice(sorted: LineResult[]): {
  officeNe: string;
  officeEn: string;
  officeSnapped: boolean;
  rawOfficeLine: string;
} {
  const iroLine = sorted.find((l) => /आन्तरिक\s*राजस्व\s*कार्यालय/.test(l.text))?.text.trim() || "";
  const tsoLine = sorted.find((l) => /करदाता\s*सेवा\s*कार्यालय/.test(l.text))?.text.trim() || "";
  const munLine =
    sorted.find((l) => /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)/.test(l.text))?.text.trim() || "";

  if (iroLine) {
    const branchNe = iroLine.replace(/.*आन्तरिक\s*राजस्व\s*कार्यालय\s*[,:\-·]?\s*/, "").trim();
    const branchSnap =
      IRO_BRANCH_EN[branchNe] || snapMunicipality(branchNe).english || transliterateDeva(branchNe);
    return {
      officeNe: iroLine,
      officeEn: branchSnap ? `Inland Revenue Office, ${branchSnap}` : "Inland Revenue Office",
      officeSnapped: Boolean(IRO_BRANCH_EN[branchNe]),
      rawOfficeLine: iroLine,
    };
  }
  if (tsoLine) {
    const branchNe = tsoLine.replace(/.*करदाता\s*सेवा\s*कार्यालय\s*[,:\-·]?\s*/, "").trim();
    const branchSnap =
      IRO_BRANCH_EN[branchNe] || snapMunicipality(branchNe).english || transliterateDeva(branchNe);
    return {
      officeNe: tsoLine,
      officeEn: branchSnap ? `Taxpayer Service Office, ${branchSnap}` : "Taxpayer Service Office",
      officeSnapped: Boolean(IRO_BRANCH_EN[branchNe]),
      rawOfficeLine: tsoLine,
    };
  }
  if (munLine) {
    const mSnap = snapMunicipality(munLine);
    return {
      officeNe: mSnap.nepali || munLine,
      officeEn: mSnap.english || transliterateDeva(neDigitsToAscii(munLine)),
      officeSnapped: mSnap.snapped,
      rawOfficeLine: munLine,
    };
  }
  return { officeNe: "", officeEn: "", officeSnapped: false, rawOfficeLine: "" };
}

function extractDistrictFromLines(sorted: LineResult[]): string {
  for (const l of sorted) {
    const mAfter = l.text.match(/जिल्ला\s*[:：\-]\s*([\u0900-\u097F]{2,20})/);
    if (mAfter) return mAfter[1];
    const mBefore = l.text.match(/([\u0900-\u097F]{2,20})\s+जिल्ला/);
    if (mBefore) return mBefore[1];
  }
  for (const l of sorted) {
    const parts = l.text.split(/[,\s/·]+/).filter((w) => w.length >= 3);
    for (const w of parts) {
      const cand = snapDistrict(w);
      if (cand.snapped) return cand.nepali;
    }
  }
  return "";
}

function translateLandGrade(rawGrade: string): string {
  if (/अब्बल/i.test(rawGrade)) return "Abal (Grade A)";
  if (/दोयम/i.test(rawGrade)) return "Doyam (Grade B)";
  if (/सिम/i.test(rawGrade)) return "Sim (Grade C)";
  if (/चाहर/i.test(rawGrade)) return "Chahar (Grade D)";
  return toCleanEnglishText(rawGrade);
}

/** Group lines that sit on approximately the same horizontal row (for row-grouped table extraction). */
function groupLinesByRow(lines: LineResult[]): LineResult[][] {
  const rows: LineResult[][] = [];
  const sorted = [...lines].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  for (const line of sorted) {
    const cy = line.box[1] + line.box[3] / 2;
    const match = rows.find((r) => {
      const rCy = r[0].box[1] + r[0].box[3] / 2;
      const tol = Math.max(r[0].box[3], line.box[3], 14) * 0.7;
      return Math.abs(cy - rCy) <= tol;
    });
    if (match) {
      match.push(line);
      match.sort((a, b) => a.box[0] - b.box[0]);
    } else {
      rows.push([line]);
    }
  }
  return rows;
}

function formatAmountCell(raw: string): string {
  const ascii = neDigitsToAscii(raw).replace(/रु\.?|NPR/gi, "").trim();
  return ascii || "—";
}

// ---------------------------------------------------------------------------
// Module 1: Citizenship Certificate
// ---------------------------------------------------------------------------

const citizenshipModule: DocModule = {
  id: "citizenship",
  category: "identity",
  meta: {
    id: "citizenship",
    title: "Citizenship Certificate",
    titleNe: "नेपाली नागरिकताको प्रमाणपत्र",
    short: "Citizenship",
    subtitle: "77-District, Palika & Caste auto-snap + B.S. → A.D. DOB (incl. handwritten months)",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF HOME AFFAIRS · DISTRICT ADMINISTRATION OFFICE",
    certTitle: "NEPALI CITIZENSHIP CERTIFICATE",
  },
  classifierRules: [
    { pattern: /नागरिकताको\s*प्रमाण|citizenship\s*certificate/i, weight: 6 },
    { pattern: /ना\.?\s*प्र\.?\s*नं/i, weight: 5 },
    { pattern: /जिल्ला\s*प्रशासन\s*का(?:र्?या?|या?र्?)लय/i, weight: 4 },
    { pattern: /स्थायी\s*[बव]ासस्थान|जन्म\s*स्थान/i, weight: 3 },
    { pattern: /[बव]ंशज|अंगीकृत/i, weight: 2 },
  ],
  parse(sorted) {
    const joined = sorted.map((l) => l.text).join(" ");

    const backIdx = sorted.findIndex((l) =>
      /Govern?i?ment\s+of\s+Nepal|Citizens?\s*hip\s+Certificate\s+No/i.test(l.text)
    );
    const frontLines = backIdx > 0 ? sorted.slice(0, backIdx) : sorted;
    const backLines = backIdx >= 0 ? sorted.slice(backIdx) : [];
    const officerIdx = sorted.findIndex((l) =>
      /जारी\s*ग[र्र]?ने\s*अधिकार|अधिकारिको|प्रशासकीय\s*अधिकृत/.test(l.text)
    );
    const officerLines = officerIdx >= 0 ? sorted.slice(Math.max(0, officerIdx - 1)) : [];

    const rawNo =
      matchVal(frontLines, /ना\.?\s*प्र\.?\s*नं?\.?\s*[:：\-/]?/) ||
      matchVal(backLines, /Citizens?\s*hip\s*Certificate\s*No\.?\s*[:：\-]?/i) ||
      (joined.match(/[०-९0-9]{1,3}[-/][०-९0-9]{1,3}[-/][०-९0-9]{2,4}[-/][०-९0-9]{2,6}/)?.[0] ?? "");

    const rawNameNe = matchVal(
      frontLines.filter((l) => !/([बव]ा[बव]ु?को|आमाको|पतिको|पत्नी|अधिकार)/.test(l.text)),
      /नाम\s*,?\s*थर\s*[:：\-;.]?/,
      /लि[ङ्गङग]+.*$/
    );
    const rawNameEn = matchVal(backLines, /Full\s*Name\s*[:：.\-]?/i);

    const rawSex =
      matchVal(frontLines, /लि[ङ्गङग]+\s*[:：\-]?/) ||
      matchVal(backLines, /Sex\s*[:：\-]?/i);

    const isDateLike = (s: string) =>
      /(?:साल|महिना|गते|(?:२०|१९|20|19)[०-९0-9]{2}|[०-९0-9]{2,4}[-/.][०-९0-9]{1,2})/.test(s);
    const dobCand = matchVal(frontLines, /जन्म\s*मिति\s*[:：\-]?/);
    const rawDob =
      (isDateLike(dobCand) ? dobCand : "") ||
      (joined.match(/साल\s*[:：]?\s*[०-९0-9]{4}\s*महिना\s*[:：]?\s*\S+\s*गते\s*[:：]?\s*[०-९0-9]{1,2}/)?.[0] ??
        "") ||
      (joined.match(/(?:२०|१९|20|19)[०-९0-9]{2}[-/.][०-९0-9]{1,2}[-/.][०-९0-9]{1,2}/)?.[0] ?? "");
    const backJoined = backLines.map((l) => l.text).join(" ");
    const backDobMatch = backJoined.match(
      /Ye\s*ar\s*[:.\-\s]*(\d{4}).*?Month\s*[:.\-\s]*([A-Za-z0-9]+).*?Day\s*[:.\-\s]*(\d{1,2})/i
    );
    const backDobAd = backDobMatch
      ? `${backDobMatch[1]}-${backDobMatch[2].toUpperCase()}-${backDobMatch[3].padStart(2, "0")} A.D.`
      : "";

    const birthIdx = frontLines.findIndex((l) => /जन्म\s*स्थान/.test(l.text));
    const permIdx = frontLines.findIndex((l) => /स्थायी\s*([बव]ासस्थान|ठेगाना)?/.test(l.text));
    const permLines = permIdx >= 0 ? frontLines.slice(permIdx, permIdx + 6) : frontLines;
    const birthLines =
      birthIdx >= 0 ? frontLines.slice(birthIdx, permIdx > birthIdx ? permIdx : birthIdx + 4) : [];

    const backBirthIdx = backLines.findIndex((l) => /Birth\s*Place/i.test(l.text));
    const backPermIdx = backLines.findIndex((l) => /Per?manent\s*Address/i.test(l.text));
    const backBirthLines =
      backBirthIdx >= 0
        ? backLines.slice(backBirthIdx, backPermIdx > backBirthIdx ? backPermIdx : backBirthIdx + 4)
        : [];
    const backPermLines = backPermIdx >= 0 ? backLines.slice(backPermIdx, backPermIdx + 4) : [];

    const MUN_LABEL_NE_RE =
      /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?/;
    const MUN_LABEL_EN_RE =
      /(?:Sub-?Metropolitan(?:\s*City)?|Metropolitan(?:\s*City)?|Rural\s*Municipality|Municipality|V\.?D\.?C\.?)\s*[:：\-]?/i;

    const rawBirthDist =
      matchVal(birthLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/) ||
      matchVal(backBirthLines, /District\s*[:：\-]?/i);
    const rawBirthMun =
      matchVal(birthLines, MUN_LABEL_NE_RE, /[बव]डा.*$/) ||
      matchVal(backBirthLines, MUN_LABEL_EN_RE);
    const rawBirthWard =
      matchVal(birthLines, /[बव]?डा\s*नं?\.?\s*[:：\-]?/) ||
      matchVal(backBirthLines, /W{1,2}a[rn]d\s*No\.?\s*[:：\-]?/i);

    const rawDist =
      matchVal(permLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/) ||
      matchVal(backPermLines, /District\s*[:：\-]?/i) ||
      matchVal(frontLines, /जिल्ला\s*[:：\-]?/, /[बव]डा.*$/);
    const rawMun =
      matchVal(permLines, MUN_LABEL_NE_RE, /[बव]डा.*$/) ||
      matchVal(backPermLines, MUN_LABEL_EN_RE) ||
      matchVal(frontLines, MUN_LABEL_NE_RE, /[बव]डा.*$/);
    const rawWard =
      matchVal(permLines, /[बव]डा\s*नं?\.?\s*[:：\-]?/) ||
      matchVal(backPermLines, /W{1,2}a[rn]d\s*No\.?\s*[:：\-]?/i) ||
      matchVal(frontLines, /[बव]डा\s*नं?\.?\s*[:：\-]?/);

    const fatherIdx = frontLines.findIndex((l) => /[बव]ा[बव][ु्]?को\s*नाम/.test(l.text));
    const rawFather = matchVal(frontLines, /[बव]ा[बव][ु्]?को\s*नाम\s*(?:थर)?\s*[:：\-]?/);
    const fatherRowLines = fatherIdx >= 0 ? frontLines.slice(fatherIdx, fatherIdx + 3) : [];
    const rawFatherNo = matchVal(fatherRowLines, /ना\.?\s*प्र\.?\s*नं?\.?\s*[:：\-]?/);
    const rawMother =
      matchVal(frontLines, /आमाको\s*नाम\s*(?:थर)?\s*[:：\-]?/) ||
      (fatherIdx >= 0
        ? matchVal(frontLines.slice(fatherIdx + 2, fatherIdx + 9), /को\s*नाम\s*थर\s*[:：.\-]?/)
        : "");
    const rawSpouse = matchVal(
      frontLines,
      /(?:पति\s*\/?\s*पत्नीको|पतिको|पत्नीको)\s*नाम\s*(?:थर)?\s*[:：\-]?/
    );

    const rawType =
      matchVal(sorted, /ना\.?\s*कि\.?\s*[:：,\-]?|किसिम\s*[:：\-]?|किसम\s*[:：\-]?/) ||
      (sorted.some((l) => /[बव]ंशज|वशज|तशज/.test(l.text)) ? "वंशज" : "");
    const rawOffice = frontLines.find((l) => /प्रशासन\s*का(?:र्?या?|या?र्?)लय/.test(l.text))?.text || "";
    const rawOfficer = matchVal(officerLines, /नाम\s*,?\s*थर\s*[:：;.\-/]?/);
    const rawDesig =
      matchVal(officerLines, /दर्?ज[ाो]\s*[:：;.\-/]?/) ||
      (officerLines.some((l) => /प्रशासकीय\s*अधिकृत/.test(l.text)) ? "प्रशासकीय अधिकृत" : "");
    const rawIssue = matchVal(sorted, /जारी\s*मिति\s*[:：\-/]?/);

    const nameSnap = snapPersonName(rawNameNe);
    const titleCaseEn = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    const finalNameEn = rawNameEn ? titleCaseEn(rawNameEn) : nameSnap.english;
    const fatherSnap = snapPersonName(rawFather);
    const motherSnap = snapPersonName(rawMother);
    const spouseSnap = /^x+$/i.test(rawSpouse.trim())
      ? { nepali: rawSpouse, english: "N/A", snapped: false }
      : snapPersonName(rawSpouse);
    const officerSnap = snapPersonName(rawOfficer);
    const birthDistSnap = snapDistrict(rawBirthDist);
    const distSnap = snapDistrict(rawDist || rawOffice.replace(/जिल्ला\s*प्रशासन\s*का(?:र्?या?|या?र्?)लय/, ""));
    const birthMunSnap = snapMunicipality(rawBirthMun, birthDistSnap.english || distSnap.english);
    const munSnap = snapMunicipality(rawMun, distSnap.english);
    const dobAd = bsToAd(rawDob) || backDobAd;
    const issueAd = bsToAd(rawIssue);
    const sexEn = /महिला|female/i.test(rawSex)
      ? "Female"
      : /पुरुष|पुरूष|पष|male/i.test(rawSex)
      ? "Male"
      : rawSex
      ? transliterateDeva(rawSex)
      : "";
    const ctzTypeEn = /[बव]ं?शज|तशज/.test(rawType)
      ? "Descent"
      : /अंगीकृत/.test(rawType)
      ? "Naturalized"
      : rawType
      ? transliterateDeva(rawType)
      : "Descent";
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

    const fields: ExtractedField[] = [
      { key: "citizenshipNo", label: "Citizenship Certificate No.", labelNe: "ना.प्र.नं.", nepali: rawNo, english: neDigitsToAscii(rawNo), normalizer: "numeric_code", group: "identity" },
      { key: "fullName", label: "Full Name", labelNe: "नाम थर", nepali: nameSnap.nepali, english: finalNameEn, normalizer: "person_name", snapped: nameSnap.snapped || !!rawNameEn, rawOcr: rawNameNe || rawNameEn, badge: rawNameEn ? "Front+Back" : undefined, group: "identity" },
      { key: "sex", label: "Sex", labelNe: "लिङ्ग", nepali: rawSex || (sexEn === "Female" ? "महिला" : sexEn === "Male" ? "पुरुष" : ""), english: sexEn, normalizer: "text", group: "identity" },
      { key: "dateOfBirth", label: "Date of Birth", labelNe: "जन्म मिति", nepali: rawDob, english: dobAd ? (rawDob ? `${neDigitsToAscii(rawDob).replace(/[\u0900-\u097F]+/g, " ").replace(/\s+/g, " ").trim()} B.S. (${dobAd})` : dobAd) : transliterateDeva(neDigitsToAscii(rawDob)), normalizer: "bs_date", badge: dobAd ? "B.S. → A.D." : undefined, group: "identity" },
      { key: "citizenshipType", label: "Citizenship Type", labelNe: "नागरिकताको किसिम", nepali: rawType || "वंशज", english: ctzTypeEn, normalizer: "text", group: "identity" },
      { key: "birthDistrict", label: "Birth Place (District)", labelNe: "जन्म स्थान (जिल्ला)", nepali: birthDistSnap.nepali || distSnap.nepali, english: birthDistSnap.english || distSnap.english, normalizer: "district", snapped: birthDistSnap.snapped, rawOcr: rawBirthDist, badge: birthDistSnap.meta || distSnap.meta, group: "address" },
      { key: "birthMunicipality", label: "Birth Place (VDC / Municipality)", labelNe: "जन्म स्थान (गा.वि.स. / न.पा.)", nepali: birthMunSnap.nepali || rawBirthMun, english: birthMunSnap.english || transliterateDeva(neDigitsToAscii(rawBirthMun)), normalizer: "municipality", districtKey: "birthDistrict", snapped: birthMunSnap.snapped, rawOcr: rawBirthMun, group: "address" },
      { key: "birthWardNo", label: "Birth Ward No.", labelNe: "जन्म वडा नं.", nepali: rawBirthWard, english: neDigitsToAscii(rawBirthWard).replace(/[^\d]/g, ""), normalizer: "numeric_code", group: "address" },
      { key: "district", label: "Permanent District", labelNe: "स्थायी जिल्ला", nepali: distSnap.nepali, english: distSnap.english, normalizer: "district", snapped: distSnap.snapped, rawOcr: rawDist, badge: distSnap.meta, group: "address" },
      { key: "municipality", label: "Permanent Municipality / VDC", labelNe: "स्थायी न.पा. / गा.वि.स.", nepali: munSnap.nepali, english: munSnap.english || transliterateDeva(neDigitsToAscii(rawMun)), normalizer: "municipality", snapped: munSnap.snapped, rawOcr: rawMun, group: "address" },
      { key: "wardNo", label: "Permanent Ward No.", labelNe: "स्थायी वडा नं.", nepali: rawWard, english: neDigitsToAscii(rawWard).replace(/[^\d]/g, ""), normalizer: "numeric_code", group: "address" },
      { key: "fatherName", label: "Father's Full Name", labelNe: "बाबुको नाम थर", nepali: fatherSnap.nepali, english: fatherSnap.english, normalizer: "person_name", snapped: fatherSnap.snapped, rawOcr: rawFather, group: "family" },
      { key: "fatherCitizenshipNo", label: "Father's C.C. No.", labelNe: "बाबुको ना.प्र.नं.", nepali: rawFatherNo, english: neDigitsToAscii(rawFatherNo), normalizer: "numeric_code", group: "family" },
      { key: "motherName", label: "Mother's Full Name", labelNe: "आमाको नाम थर", nepali: motherSnap.nepali, english: motherSnap.english, normalizer: "person_name", snapped: motherSnap.snapped, rawOcr: rawMother, group: "family" },
      { key: "spouseName", label: "Spouse's Name", labelNe: "पति / पत्नीको नाम", nepali: spouseSnap.nepali, english: spouseSnap.english, normalizer: "person_name", snapped: spouseSnap.snapped, rawOcr: rawSpouse, group: "family" },
      { key: "issuingOffice", label: "Issuing Authority", labelNe: "जारी गर्ने कार्यालय", nepali: rawOffice || (distSnap.nepali ? `जिल्ला प्रशासन कार्यालय, ${distSnap.nepali}` : ""), english: distSnap.english ? `District Administration Office, ${distSnap.english}` : "District Administration Office", normalizer: "text", group: "office" },
      { key: "issuingOfficer", label: "Issuing Officer", labelNe: "जारी गर्ने अधिकारी", nepali: officerSnap.nepali, english: officerSnap.english, normalizer: "person_name", snapped: officerSnap.snapped, rawOcr: rawOfficer, group: "office" },
      { key: "issuingDesignation", label: "Officer Designation", labelNe: "दर्जा", nepali: rawDesig, english: desigEn, normalizer: "text", group: "office" },
      { key: "issueDate", label: "Issued Date", labelNe: "जारी मिति", nepali: rawIssue, english: issueAd ? `${neDigitsToAscii(rawIssue)} B.S. (${issueAd})` : neDigitsToAscii(rawIssue), normalizer: "bs_date", badge: issueAd ? "B.S. → A.D." : undefined, group: "office" },
    ];

    return { fields };
  },
  certificateLayout: {
    mode: "citizenship_official",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF HOME AFFAIRS · DISTRICT ADMINISTRATION OFFICE",
    certTitle: "NEPALI CITIZENSHIP CERTIFICATE",
    sections: [],
  },
  demoSample: {
    lines: [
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
  },
};

// ---------------------------------------------------------------------------
// Module 2: Land Ownership Certificate (Lalpurja)
// ---------------------------------------------------------------------------

function extractLalpurjaParcels(
  sorted: LineResult[],
  tables: TableResult[],
  fallbackRow: { sheetNo: string; kittaNo: string; area: string; landType: string },
  districtHint?: string
): StructuredTable[] {
  const columns: StructuredTableColumn[] = [
    { key: "sheetNo", label: "Map Sheet No.", align: "left" },
    { key: "kittaNo", label: "Parcel / Kitta No.", align: "center" },
    { key: "area", label: "Land Area", align: "right" },
    { key: "landType", label: "Grade / Category", align: "center" },
  ];
  const rows: Record<string, string>[] = [];

  // 1. Prefer OCR TableResult grids
  for (const tbl of tables) {
    if (!tbl.grid.length) continue;
    let sheetCol = -1;
    let kittaCol = -1;
    let areaCol = -1;
    let gradeCol = -1;
    let startRow = 0;

    for (let r = 0; r < Math.min(2, tbl.grid.length); r++) {
      const hdr = tbl.grid[r];
      const sIdx = hdr.findIndex((c) => /सिट|sheet/i.test(c));
      const kIdx = hdr.findIndex((c) => /कित्ता|kitta|parcel|plot/i.test(c));
      const aIdx = hdr.findIndex((c) => /क्षेत्रफल|area/i.test(c));
      const gIdx = hdr.findIndex((c) => /किसिम|grade|category|विवरण/i.test(c));
      if (kIdx >= 0 || aIdx >= 0 || sIdx >= 0) {
        sheetCol = sIdx;
        kittaCol = kIdx;
        areaCol = aIdx;
        gradeCol = gIdx;
        startRow = r + 1;
        break;
      }
    }

    if (kittaCol >= 0 || areaCol >= 0 || sheetCol >= 0) {
      for (let r = startRow; r < tbl.grid.length; r++) {
        const row = tbl.grid[r];
        const sVal = sheetCol >= 0 ? neDigitsToAscii(row[sheetCol] ?? "").trim() : "";
        const kVal = kittaCol >= 0 ? neDigitsToAscii(row[kittaCol] ?? "").trim() : "";
        const rawArea = areaCol >= 0 ? (row[areaCol] ?? "").trim() : "";
        const conv = convertNepalArea(rawArea, districtHint ? { district: districtHint } : undefined);
        const aVal = rawArea ? (conv ? `${neDigitsToAscii(rawArea)} (${conv})` : neDigitsToAscii(rawArea)) : "";
        const gVal = gradeCol >= 0 ? translateLandGrade(row[gradeCol] ?? "") : "";
        if (sVal || kVal || aVal || gVal) {
          rows.push({
            sheetNo: sVal || "—",
            kittaNo: kVal || "—",
            area: aVal || "—",
            landType: gVal || "—",
          });
        }
      }
    }
  }

  // 2. Fallback: row-grouped OCR lines containing area pattern (e.g. "102-1185-14  482  0-4-2-0  अब्बल")
  if (!rows.length) {
    const groupedRows = groupLinesByRow(sorted);
    for (const grp of groupedRows) {
      const text = grp.map((l) => l.text).join(" ");
      const areaMatch = text.match(/[०-९0-9]+-[०-९0-9]+-[०-९0-9]+(?:-[०-९0-9.]+)?/);
      const kittaMatch = text.match(/(?:कित्ता\s*नं?\.?\s*[:：\-]?\s*)([०-९0-9]+)/);
      const sheetMatch = text.match(/[०-९0-9]{2,4}-[०-९0-9]{3,5}-[०-९0-9]{1,3}/);
      const gradeMatch = text.match(/अब्बल|दोयम|सिम|चाहर/);
      if (areaMatch && (kittaMatch || sheetMatch || gradeMatch || grp.length >= 3)) {
        const rawArea = areaMatch[0];
        const conv = convertNepalArea(rawArea, districtHint ? { district: districtHint } : undefined);
        const sheetVal = sheetMatch ? neDigitsToAscii(sheetMatch[0]) : "";
        // Find standalone kitta number if not labeled
        let kittaVal = kittaMatch ? neDigitsToAscii(kittaMatch[1]) : "";
        if (!kittaVal) {
          const tokens = neDigitsToAscii(text).split(/\s+/);
          const candidate = tokens.find(
            (t) => /^\d{1,6}$/.test(t) && t !== sheetVal && !rawArea.includes(t)
          );
          if (candidate) kittaVal = candidate;
        }
        rows.push({
          sheetNo: sheetVal || fallbackRow.sheetNo || "—",
          kittaNo: kittaVal || "—",
          area: conv ? `${neDigitsToAscii(rawArea)} (${conv})` : neDigitsToAscii(rawArea),
          landType: gradeMatch ? translateLandGrade(gradeMatch[0]) : "—",
        });
      }
    }
  }

  // 3. Single-row fallback from scalar fields
  if (!rows.length && (fallbackRow.kittaNo || fallbackRow.area || fallbackRow.sheetNo)) {
    rows.push({
      sheetNo: fallbackRow.sheetNo || "—",
      kittaNo: fallbackRow.kittaNo || "—",
      area: fallbackRow.area || "—",
      landType: fallbackRow.landType || "—",
    });
  }

  return rows.length ? [{ id: "parcels", title: "Registered Land Parcel Schedule", columns, rows }] : [];
}

const lalpurjaModule: DocModule = {
  id: "lalpurja",
  category: "land",
  meta: {
    id: "lalpurja",
    title: "Land Ownership (Lalpurja)",
    titleNe: "जग्गाधनी दर्ता प्रमाण पुर्जा",
    short: "Lalpurja",
    subtitle: "Kitta, Map Sheet, Ropani/Bigha → Sq.m & Land Revenue Office",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF LAND MANAGEMENT, COOPERATIVES AND POVERTY ALLEVIATION",
    certTitle: "LAND OWNERSHIP REGISTRATION CERTIFICATE",
  },
  classifierRules: [
    { pattern: /जग्गाधनी\s*दर्ता\s*प्रमाण|जग्गाधनी/i, weight: 6 },
    { pattern: /लालपुर्जा|प्रमाण\s*पुर्जा/i, weight: 6 },
    { pattern: /मालपोत\s*कार्यालय/i, weight: 4 },
    { pattern: /नक्सा\s*सिट|कित्ता\s*नं/i, weight: 3 },
    { pattern: /क्षेत्रफल|रोपनी|आना|बिघा|कठ्ठा/i, weight: 2 },
  ],
  parse(sorted, tables) {
    const rawOwner = matchVal(sorted, /जग्गाधनीको\s*नाम\s*(?:थर)?\s*[:：\-]?|नाम\s*थर\s*[:：\-]?/);
    const rawFather = matchVal(sorted, /(?:[बव]ा[बव]ु|पति)(?:को)?\s*नाम\s*[:：\-]?/);
    const rawDist = matchVal(sorted, /जिल्ला\s*[:：\-]?/);
    const rawMun = matchVal(
      sorted,
      /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?/
    );
    const rawWard = matchVal(sorted, /[बव]डा\s*नं?\.?\s*[:：\-]?/);
    const rawSheet = matchVal(sorted, /(?:नक्सा\s*)?सिट\s*नं?\.?\s*[:：\-]?/);
    const rawKitta = matchVal(sorted, /कित्ता\s*नं?\.?\s*[:：\-]?/);
    const rawArea = matchVal(sorted, /क्षेत्रफल\s*[:：\-]?/);
    const rawGrade = matchVal(sorted, /किसिम\s*[:：\-]?/);

    const ownerSnap = snapPersonName(rawOwner);
    const fatherSnap = snapPersonName(rawFather);
    const distSnap = snapDistrict(rawDist);
    const munSnap = snapMunicipality(rawMun, distSnap.english);
    const areaConv = convertNepalArea(rawArea, { district: distSnap.english || rawDist });
    const gradeEn = translateLandGrade(rawGrade);
    const areaEn = areaConv ? `${neDigitsToAscii(rawArea)} (${areaConv})` : neDigitsToAscii(rawArea);

    const fields: ExtractedField[] = [
      { key: "ownerName", label: "Landowner Full Name", labelNe: "जग्गाधनीको नाम थर", nepali: ownerSnap.nepali, english: ownerSnap.english, normalizer: "person_name", snapped: ownerSnap.snapped, rawOcr: rawOwner, group: "identity" },
      { key: "fatherName", label: "Father / Husband's Name", labelNe: "बाबु / पतिको नाम", nepali: fatherSnap.nepali, english: fatherSnap.english, normalizer: "person_name", snapped: fatherSnap.snapped, rawOcr: rawFather, group: "family" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, normalizer: "district", snapped: distSnap.snapped, rawOcr: rawDist, badge: distSnap.meta, group: "address" },
      { key: "municipality", label: "Municipality / VDC", labelNe: "न.पा. / गा.वि.स.", nepali: munSnap.nepali, english: munSnap.english || transliterateDeva(neDigitsToAscii(rawMun)), normalizer: "municipality", snapped: munSnap.snapped, rawOcr: rawMun, group: "address" },
      { key: "wardNo", label: "Ward No.", labelNe: "वडा नं.", nepali: rawWard, english: neDigitsToAscii(rawWard), normalizer: "numeric_code", group: "address" },
      { key: "sheetNo", label: "Map Sheet No.", labelNe: "नक्सा सिट नं.", nepali: rawSheet, english: neDigitsToAscii(rawSheet), normalizer: "numeric_code", group: "property" },
      { key: "kittaNo", label: "Plot / Parcel (Kitta) No.", labelNe: "कित्ता नं.", nepali: rawKitta, english: neDigitsToAscii(rawKitta), normalizer: "numeric_code", group: "property" },
      { key: "area", label: "Land Area", labelNe: "क्षेत्रफल", nepali: rawArea, english: areaEn, normalizer: "nepal_area", badge: areaConv ? "Area Converted" : undefined, group: "property" },
      { key: "landType", label: "Land Grade / Category", labelNe: "जग्गाको किसिम", nepali: rawGrade, english: gradeEn, normalizer: "text", group: "property" },
      { key: "office", label: "Land Revenue Office", labelNe: "मालपोत कार्यालय", nepali: distSnap.nepali ? `मालपोत कार्यालय, ${distSnap.nepali}` : "", english: distSnap.english ? `Land Revenue Office, ${distSnap.english}` : "Land Revenue Office", normalizer: "text", group: "office" },
    ];

    const structuredTables = extractLalpurjaParcels(
      sorted,
      tables,
      {
        sheetNo: neDigitsToAscii(rawSheet),
        kittaNo: neDigitsToAscii(rawKitta),
        area: areaEn,
        landType: gradeEn,
      },
      distSnap.english || rawDist
    );

    return { fields, tables: structuredTables };
  },
  certificateLayout: {
    mode: "declarative",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF LAND MANAGEMENT, COOPERATIVES AND POVERTY ALLEVIATION",
    headerSubFieldKey: "office",
    statutoryNote: "(Issued under the Land Revenue Act, 2034 B.S.)",
    certTitle: "LAND OWNERSHIP REGISTRATION CERTIFICATE",
    sections: [
      {
        type: "summary_grid",
        title: "Landowner & Location Particulars",
        boxed: true,
        items: [
          { label: "Landowner Name", key: "ownerName" },
          { label: "Father / Husband's Name", key: "fatherName" },
          { label: "District", key: "district" },
          { label: "Municipality / VDC", key: "municipality" },
          { label: "Ward No.", key: "wardNo" },
          { label: "Land Revenue Office", key: "office" },
        ],
      },
      {
        type: "table",
        tableId: "parcels",
        title: "Registered Land Parcel Schedule",
      },
      {
        type: "clause",
        text: "Certified that the above-mentioned land parcel(s) are registered in the name of the landowner as per official Land Revenue Office records.",
      },
    ],
    authorityBlock: {
      sealLabel: "Office Seal",
      officerHeading: "Authorized Officer",
      officerTitle: "Land Revenue Officer",
      signatureText: "Signature: Sd.",
    },
  },
  demoSample: {
    lines: [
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
  },
};

// ---------------------------------------------------------------------------
// Module 3: Property / Land Tax Receipt
// ---------------------------------------------------------------------------

const taxReceiptModule: DocModule = {
  id: "tax_receipt",
  category: "tax",
  meta: {
    id: "tax_receipt",
    title: "Property / Land Tax Receipt",
    titleNe: "सम्पत्ति / मालपोत कर रसिद",
    short: "Tax Receipt",
    subtitle: "Fiscal year, valuation, NPR → legal English words & receipt details",
    headerTop: "LOCAL GOVERNMENT OF NEPAL",
    headerSub: "OFFICE OF THE MUNICIPAL EXECUTIVE · REVENUE SECTION",
    certTitle: "PROPERTY & LAND REVENUE TAX RECEIPT",
  },
  classifierRules: [
    { pattern: /सम्पत्ति\s*(?:तथा\s*)?(?:भूमिकर|मालपोत)?\s*कर\s*रसिद|भूमिकर\s*रसिद|मालपोत\s*रसिद/i, weight: 6 },
    { pattern: /रसिद\s*नं/i, weight: 4 },
    { pattern: /सम्पत्ति\s*कर|भूमिकर|तिरो/i, weight: 4 },
    { pattern: /जम्मा\s*(?:रकम|बुझाएको)|कर\s*रकम|अक्षरेपी/i, weight: 2.5 },
    { pattern: /आर्थिक\s*[बव]र्ष/i, weight: 1 },
  ],
  parse(sorted) {
    const rawReceipt = matchVal(sorted, /रसिद\s*नं?\.?\s*[:：\-]?/);
    const rawFy = matchVal(sorted, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/);
    const rawDate = matchVal(sorted, /मिति\s*[:：\-]?/);
    const rawTaxpayer = matchVal(sorted, /(?:करदाताको\s*नाम|नाम\s*थर|बुझाउनेको\s*नाम)\s*[:：\-]?/);
    const rawDist = matchVal(sorted, /जिल्ला\s*[:：\-]?/);
    const rawMun =
      matchVal(
        sorted,
        /(?:(?:^|\s)(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)\s*[:：\-]|(?:उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)\s*[:：\-]?)/
      ) ||
      (sorted
        .map(
          (l) =>
            l.text.match(
              /([\u0900-\u097F][\u0900-\u097F\s]{1,35}?(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका))/
            )?.[1] ?? ""
        )
        .find(Boolean) ?? "");
    const rawKitta = matchVal(sorted, /कित्ता\s*नं?\.?\s*[:：\-]?/);
    const rawTotal = matchVal(sorted, /(?:जम्मा|कुल\s*रकम|रकम\s*रु\.?)\s*[:：\-]?/);

    const nameSnap = snapPersonName(rawTaxpayer);
    const distSnap = snapDistrict(rawDist);
    const munSnap = snapMunicipality(rawMun, distSnap.english);
    const dateAd = bsToAd(rawDate);
    const words = nprToWords(rawTotal);

    const fields: ExtractedField[] = [
      { key: "receiptNo", label: "Receipt Number", labelNe: "रसिद नं.", nepali: rawReceipt, english: neDigitsToAscii(rawReceipt), normalizer: "numeric_code", group: "office" },
      { key: "fiscalYear", label: "Fiscal Year", labelNe: "आर्थिक वर्ष", nepali: rawFy, english: neDigitsToAscii(rawFy), normalizer: "numeric_code", group: "financial" },
      { key: "paymentDate", label: "Payment Date", labelNe: "मिति", nepali: rawDate, english: dateAd ? `${neDigitsToAscii(rawDate)} B.S. (${dateAd})` : neDigitsToAscii(rawDate), normalizer: "bs_date", badge: dateAd ? "B.S. → A.D." : undefined, group: "office" },
      { key: "taxpayerName", label: "Taxpayer Full Name", labelNe: "करदाताको नाम", nepali: nameSnap.nepali, english: nameSnap.english, normalizer: "person_name", snapped: nameSnap.snapped, rawOcr: rawTaxpayer, group: "identity" },
      { key: "municipality", label: "Issuing Municipality / Ward", labelNe: "नगरपालिका / वडा", nepali: munSnap.nepali, english: munSnap.english || transliterateDeva(neDigitsToAscii(rawMun)), normalizer: "municipality", snapped: munSnap.snapped, rawOcr: rawMun, group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, normalizer: "district", snapped: distSnap.snapped, rawOcr: rawDist, badge: distSnap.meta, group: "address" },
      { key: "kittaNo", label: "Parcel / Kitta No.", labelNe: "कित्ता नं.", nepali: rawKitta, english: neDigitsToAscii(rawKitta), normalizer: "numeric_code", group: "property" },
      { key: "totalPaid", label: "Total Tax Paid (NPR)", labelNe: "जम्मा बुझाएको रकम", nepali: rawTotal, english: rawTotal ? `NPR ${neDigitsToAscii(rawTotal)}` : "", normalizer: "npr_amount", derivedWordsKey: "amountWords", group: "financial" },
      { key: "amountWords", label: "Amount in Words", labelNe: "अक्षरेपी", nepali: "", english: words, normalizer: "text", readOnlyNepali: true, badge: words ? "Auto-Words" : undefined, group: "financial" },
    ];

    return { fields };
  },
  certificateLayout: {
    mode: "declarative",
    headerTop: "LOCAL GOVERNMENT OF NEPAL",
    headerSub: "OFFICE OF THE MUNICIPAL EXECUTIVE · REVENUE SECTION",
    headerSubFieldKey: "municipality",
    certTitle: "PROPERTY & LAND REVENUE TAX RECEIPT",
    metaRow: {
      left: [
        { label: "Receipt No.", key: "receiptNo" },
        { label: "Fiscal Year", key: "fiscalYear" },
      ],
      right: [{ label: "Payment Date", key: "paymentDate" }],
    },
    sections: [
      {
        type: "summary_grid",
        title: "Taxpayer & Property Details",
        boxed: true,
        items: [
          { label: "Taxpayer Name", key: "taxpayerName" },
          { label: "Parcel / Kitta No.", key: "kittaNo" },
          { label: "Municipality / Ward", key: "municipality" },
          { label: "District", key: "district" },
        ],
      },
      {
        type: "kv_table",
        title: "Payment Summary",
        keys: ["fiscalYear", "totalPaid", "amountWords"],
      },
      {
        type: "clause",
        text: "Received the above-mentioned property and land revenue tax amount with thanks for the stated fiscal year.",
      },
    ],
    authorityBlock: {
      sealLabel: "Office Seal",
      officerHeading: "Revenue Collector",
      officerTitle: "Municipal Revenue Officer",
      signatureText: "Signature: Sd.",
    },
  },
  demoSample: {
    lines: [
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
  },
};

// ---------------------------------------------------------------------------
// Module 4: Tax Clearance Certificate
// ---------------------------------------------------------------------------

function extractTaxClearanceSchedule(
  sorted: LineResult[],
  tables: TableResult[],
  fallback: { fy: string; income: string; taxPaid: string }
): StructuredTable[] {
  const columns: StructuredTableColumn[] = [
    { key: "fiscalYear", label: "Fiscal Year", align: "left" },
    { key: "taxableIncome", label: "Taxable Income (NPR)", align: "right" },
    { key: "taxPaid", label: "Income Tax Paid (NPR)", align: "right" },
    { key: "status", label: "Status", align: "center" },
  ];
  const rows: Record<string, string>[] = [];

  // 1. Extract from OCR TableResult grids
  for (const tbl of tables) {
    if (!tbl.grid.length) continue;
    let fyCol = -1;
    let incCol = -1;
    let taxCol = -1;
    let statusCol = -1;
    let startRow = 0;

    for (let r = 0; r < Math.min(2, tbl.grid.length); r++) {
      const hdr = tbl.grid[r];
      const fIdx = hdr.findIndex((c) => /आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]|fiscal\s*year|विवरण/i.test(c));
      const iIdx = hdr.findIndex((c) => /पारिश्रमिक\s*आय|करयोग्य\s*आय|taxable\s*income|आय\s*रु/i.test(c));
      const tIdx = hdr.findIndex((c) => /दाखिला.*आयकर|आयकर\s*रु|tax\s*paid/i.test(c));
      const sIdx = hdr.findIndex((c) => /स्थिति|status|कैफियत/i.test(c));
      if (iIdx >= 0 || tIdx >= 0 || fIdx >= 0) {
        fyCol = fIdx;
        incCol = iIdx;
        taxCol = tIdx;
        statusCol = sIdx;
        startRow = r + 1;
        break;
      }
    }

    if (incCol >= 0 || taxCol >= 0 || fyCol >= 0) {
      for (let r = startRow; r < tbl.grid.length; r++) {
        const row = tbl.grid[r];
        const fyRaw = fyCol >= 0 ? row[fyCol] ?? "" : "";
        const fyClean =
          neDigitsToAscii(fyRaw).match(/\d{4}\s*[./\-]\s*\d{2,4}/)?.[0]?.replace(/\s+/g, "").replace(/\./g, "/") ||
          neDigitsToAscii(fyRaw).trim() ||
          fallback.fy ||
          "—";
        const incVal = incCol >= 0 ? formatAmountCell(row[incCol] ?? "") : "—";
        const taxVal = taxCol >= 0 ? formatAmountCell(row[taxCol] ?? "") : "—";
        const rawStatus = statusCol >= 0 ? (row[statusCol] ?? "").trim() : "";
        const statusVal = /चुक्ता|cleared/i.test(rawStatus)
          ? "Cleared"
          : rawStatus
          ? toCleanEnglishText(rawStatus)
          : "Cleared";

        if (incVal !== "—" || taxVal !== "—" || (fyCol >= 0 && fyClean !== "—")) {
          rows.push({
            fiscalYear: fyClean,
            taxableIncome: incVal,
            taxPaid: taxVal,
            status: statusVal,
          });
        }
      }
    }
  }

  // 2. Fallback: row-grouped OCR lines containing fiscal year + amounts
  if (!rows.length) {
    const grouped = groupLinesByRow(sorted);
    for (const grp of grouped) {
      const text = neDigitsToAscii(grp.map((l) => l.text).join(" "));
      const fyM = text.match(/(\d{4}[/.-]\d{2,4})/);
      const amts = text.match(/\d{1,3}(?:,\d{2,3})+(?:\.\d{2})?|\d{4,}\.\d{2}/g);
      if (fyM && amts && amts.length >= 1) {
        rows.push({
          fiscalYear: fyM[1].replace(/\./g, "/"),
          taxableIncome: amts[0],
          taxPaid: amts[1] ?? "0.00",
          status: "Cleared",
        });
      }
    }
  }

  // 3. Single-row fallback from scalar fields
  if (!rows.length && (fallback.fy || fallback.income || fallback.taxPaid)) {
    rows.push({
      fiscalYear: fallback.fy || "—",
      taxableIncome: fallback.income ? formatAmountCell(fallback.income) : "—",
      taxPaid: fallback.taxPaid ? formatAmountCell(fallback.taxPaid) : "—",
      status: "Cleared",
    });
  }

  return rows.length ? [{ id: "fiscal_schedule", title: "Cleared Fiscal Year Schedule", columns, rows }] : [];
}

const taxClearanceModule: DocModule = {
  id: "tax_clearance",
  category: "tax",
  meta: {
    id: "tax_clearance",
    title: "Tax Clearance Certificate",
    titleNe: "कर चुक्ता प्रमाणपत्र",
    short: "Tax Clearance",
    subtitle: "Ref/Dispatch No., PAN, fiscal year clearance & authority block",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "INLAND REVENUE OFFICE",
    certTitle: "TAX CLEARANCE CERTIFICATE",
  },
  classifierRules: [
    { pattern: /कर\s*चुक्ता/i, weight: 6 },
    { pattern: /चुक्ता\s*प्रमाण\s*पत्र/i, weight: 6 },
    { pattern: /tax\s*clearance/i, weight: 6 },
    { pattern: /दाखिला\s*भएको\s*आयकर|पारिश्रमिक\s*आय|करयोग्य\s*आय/i, weight: 4 },
    { pattern: /आयकर\s*ऐन|नियम\s*२६|rule\s*26/i, weight: 3 },
    { pattern: /आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?/i, weight: 1.5 },
    { pattern: /चलानी\s*नं|पत्र\s*संख्या/i, weight: 1 },
    { pattern: /आन्तरिक\s*राजस्व\s*कार्यालय|करदाता\s*सेवा\s*कार्यालय/i, weight: 1 },
  ],
  parse(sorted, tables) {
    const isCodeLike = (s: string) => /[०-९0-9]{2,}/.test(s) && s.length <= 28 && !/[।]/.test(s);
    const extractFy = (s: string) => {
      const m = s.match(/([०-९0-9]{4}\s*[./\-]\s*[०-९0-9]{2,4})/);
      return m ? m[1].replace(/\s+/g, "") : "";
    };
    const extractCode = (s: string) => {
      const m = s.match(/([०-९0-9][०-९0-9\-./]{1,22})/);
      return m ? m[1].replace(/\s+/g, "") : "";
    };

    const rawRefCand = matchVal(sorted, /(?:चलानी\s*नं?\.?|च\.?\s*नं?\.?)\s*[:：\-]?/);
    const rawCertNoLine = sorted.find((l) => /^नं\.?\s*[:：\-]?\s*[०-९0-9]/.test(l.text.trim()))?.text || "";
    const rawRef = isCodeLike(rawRefCand)
      ? extractCode(rawRefCand)
      : extractCode(rawCertNoLine.replace(/^नं\.?\s*[:：\-]?/, ""));

    const rawDispatchCand = matchVal(sorted, /(?:पत्र\s*संख्या|प\.?\s*सं\.?)\s*[:：\-]?/);
    const rawDispatch = isCodeLike(rawDispatchCand) ? extractCode(rawDispatchCand) : "";

    const rawDateCand =
      matchVal(sorted, /(?:प्रमाण\s*पत्र\s*तयार\s*मिति|जारी\s*मिति|मिति)\s*[:：\-]?/) ||
      matchVal(sorted, /प्रिन्ट\s*मिति\s*[:：\-]?/);
    const rawDateMatch = rawDateCand.match(
      /([०-९0-9]{4}\s*[./\-]\s*[०-९0-9]{1,2}\s*[./\-]\s*[०-९0-9]{1,2})/
    );
    const rawDate = rawDateMatch ? rawDateMatch[1].replace(/\s+/g, "") : rawDateCand;

    const rawApplicantLine = sorted.find((l) =>
      /^(?:श्री|सुश्री|करदाता|नाम\s*थर)\s*[:：\-]?\s*\S/.test(l.text.trim())
    );
    const rawApplicant = rawApplicantLine
      ? rawApplicantLine.text
          .trim()
          .replace(/^(?:श्री|सुश्री|करदाताको\s*नाम|करदाता|नाम\s*थर)\s*[:：\-]?\s*/, "")
      : matchVal(sorted, /(?:नाम\s*थर|श्री|सुश्री|करदाता)\s*[:：\-]?/);

    const rawPanCand = matchVal(sorted, /(?:स्थायी\s*लेखा\s*नं?\.?|स्थायी\s*लेखा\s*नम्बर|PAN)\s*[:：\-]?/i);
    const rawPan = neDigitsToAscii(rawPanCand).match(/\d{9}/)
      ? rawPanCand.match(/[०-९0-9]{9}/)?.[0] || rawPanCand
      : extractCode(rawPanCand);

    const fyLine = sorted.find((l) =>
      /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?\s*[०-९0-9]{4}/.test(l.text)
    );
    const rawFy = fyLine
      ? extractFy(fyLine.text.slice(fyLine.text.search(/(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)/)))
      : extractFy(matchVal(sorted, /(?:आर्थिक\s*[बव]र्ष|आ\.?\s*[बव]\.?)\s*[:：\-]?/));

    const { officeNe, officeEn, officeSnapped, rawOfficeLine } = parseRevenueOffice(sorted);
    const rawDist = extractDistrictFromLines(sorted);

    let rawIncome = "";
    let rawTaxPaid = "";
    const incomeHdr = sorted.find((l) => /पारिश्रमिक\s*आय|करयोग्य\s*आय/.test(l.text));
    if (incomeHdr) {
      const numsBelow = sorted
        .filter(
          (l) =>
            l.box[1] > incomeHdr.box[1] &&
            l.box[1] < incomeHdr.box[1] + 120 &&
            /^[०-९0-9,]+\.[०-९0-9]{2}$/.test(l.text.trim())
        )
        .sort((a, b) => a.box[0] - b.box[0]);
      if (numsBelow.length >= 1) rawIncome = numsBelow[0].text.trim();
      if (numsBelow.length >= 2) rawTaxPaid = numsBelow[1].text.trim();
    }
    if ((!rawIncome || !rawTaxPaid) && tables.length) {
      for (const tbl of tables) {
        for (let r = 0; r < tbl.grid.length - 1; r++) {
          const row = tbl.grid[r];
          const nextRow = tbl.grid[r + 1];
          const incCol = row.findIndex((c) => /पारिश्रमिक\s*आय|करयोग्य\s*आय/.test(c));
          const taxCol = row.findIndex((c) => /दाखिला.*आयकर|आयकर\s*रु/.test(c));
          if (!rawIncome && incCol >= 0 && nextRow[incCol]?.trim()) rawIncome = nextRow[incCol].trim();
          if (!rawTaxPaid && taxCol >= 0 && nextRow[taxCol]?.trim()) rawTaxPaid = nextRow[taxCol].trim();
        }
      }
    }

    const nameSnap = snapPersonName(rawApplicant);
    const distSnap = snapDistrict(rawDist);
    const dateAd = bsToAd(rawDate);
    const fyEn = neDigitsToAscii(rawFy).replace(/\./g, "/");

    const fields: ExtractedField[] = [
      { key: "refNo", label: "Reference / Cert. No.", labelNe: "च.नं. / नं.", nepali: rawRef, english: neDigitsToAscii(rawRef), normalizer: "numeric_code", group: "office" },
      { key: "dispatchNo", label: "Dispatch / Patra Sankhya", labelNe: "प.सं.", nepali: rawDispatch, english: neDigitsToAscii(rawDispatch), normalizer: "numeric_code", group: "office" },
      { key: "issueDate", label: "Certificate Date", labelNe: "मिति", nepali: rawDate, english: dateAd ? `${neDigitsToAscii(rawDate)} B.S. (${dateAd})` : neDigitsToAscii(rawDate), normalizer: "bs_date", badge: dateAd ? "B.S. → A.D." : undefined, group: "office" },
      { key: "applicantName", label: "Applicant / Entity Name", labelNe: "निवेदक / करदाताको नाम", nepali: nameSnap.nepali, english: nameSnap.english, normalizer: "person_name", snapped: nameSnap.snapped, rawOcr: rawApplicant, group: "identity" },
      { key: "panNo", label: "PAN Number", labelNe: "स्थायी लेखा नं.", nepali: rawPan, english: neDigitsToAscii(rawPan).replace(/[^\d]/g, ""), normalizer: "numeric_code", group: "financial" },
      { key: "fiscalYear", label: "Cleared Fiscal Year(s)", labelNe: "आर्थिक वर्ष", nepali: rawFy, english: fyEn, normalizer: "numeric_code", group: "financial" },
      { key: "taxableIncome", label: "Remuneration / Income (NPR)", labelNe: "पारिश्रमिक आय रु.", nepali: rawIncome, english: rawIncome ? `NPR ${neDigitsToAscii(rawIncome)}` : "", normalizer: "npr_amount", group: "financial" },
      { key: "taxPaid", label: "Income Tax Paid (NPR)", labelNe: "दाखिला आयकर रु.", nepali: rawTaxPaid, english: rawTaxPaid ? `NPR ${neDigitsToAscii(rawTaxPaid)}` : "", normalizer: "npr_amount", group: "financial" },
      { key: "municipality", label: "Issuing Office", labelNe: "कार्यालय / न.पा.", nepali: officeNe, english: officeEn, normalizer: "municipality", snapped: officeSnapped, rawOcr: rawOfficeLine, group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, normalizer: "district", snapped: distSnap.snapped, rawOcr: rawDist, badge: distSnap.meta, group: "address" },
    ];

    const structuredTables = extractTaxClearanceSchedule(sorted, tables, {
      fy: fyEn,
      income: rawIncome,
      taxPaid: rawTaxPaid,
    });

    return { fields, tables: structuredTables };
  },
  certificateLayout: {
    mode: "declarative",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "INLAND REVENUE OFFICE",
    headerSubFieldKey: "municipality",
    statutoryNote: "(Related to Rule 26 of the Income Tax Rules, 2002)",
    certTitle: "TAX CLEARANCE CERTIFICATE",
    metaRow: {
      left: [
        { label: "Ref. No.", key: "refNo" },
        { label: "Dispatch No.", key: "dispatchNo" },
      ],
      right: [{ label: "Date", key: "issueDate" }],
    },
    sections: [
      {
        type: "summary_grid",
        boxed: true,
        items: [
          { label: "Taxpayer Name", key: "applicantName" },
          { label: "PAN Number", key: "panNo" },
          { label: "District", key: "district" },
          { label: "Issuing Office", key: "municipality" },
        ],
      },
      {
        type: "table",
        tableId: "fiscal_schedule",
        title: "Cleared Fiscal Year Schedule",
      },
    ],
    authorityBlock: {
      sealLabel: "Office Seal",
      officerHeading: "Authorized Officer",
      officerTitle: "Tax Officer",
      signatureText: "Signature: Sd.",
    },
  },
  demoSample: {
    lines: [
      "नेपाल सरकार · आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर",
      "कर चुक्ता प्रमाणपत्र",
      "प.सं.: २०८१/०८२",
      "च.नं.: ४१९२",
      "मिति: २०८२-०१-२२",
      "नाम थर: लक्ष्मण खडका",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
      "जिल्ला: काठमान्डौ",
      "२०७८/०७९  १२,४०,०००.००  १,४८,०००.००",
      "२०७९/०८०  १४,२०,०००.००  १,८४,०००.००",
      "२०८०/०८१  १५,६०,०००.००  २,१२,०००.००",
    ],
  },
};

// ---------------------------------------------------------------------------
// Module 5: Standalone PAN Certificate
// ---------------------------------------------------------------------------

const panCertificateModule: DocModule = {
  id: "pan_certificate",
  category: "tax",
  meta: {
    id: "pan_certificate",
    title: "PAN Registration Certificate",
    titleNe: "स्थायी लेखा नम्बर दर्ता प्रमाणपत्र",
    short: "PAN Certificate",
    subtitle: "9-digit PAN, taxpayer/entity name, registration date & issuing IRO",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF FINANCE · INLAND REVENUE DEPARTMENT",
    certTitle: "PERMANENT ACCOUNT NUMBER (PAN) REGISTRATION CERTIFICATE",
  },
  classifierRules: [
    { pattern: /स्थायी\s*लेखा\s*नम्बर\s*दर्ता|स्थायी\s*लेखा\s*नं\.?\s*दर्ता/i, weight: 7 },
    { pattern: /permanent\s*account\s*number|pan\s*(?:registration|certificate|card)/i, weight: 6 },
    { pattern: /स्थायी\s*लेखा\s*नम्बर|स्थायी\s*लेखा\s*नं/i, weight: 4.5 },
    { pattern: /दर्ता\s*प्रमाण\s*पत्र/i, weight: 3 },
    { pattern: /दर्ता\s*मिति|व्यवसायको\s*नाम|कारोबारको\s*किसिम|करदाताको\s*ठेगाना/i, weight: 3 },
    { pattern: /आन्तरिक\s*राजस्व\s*विभाग|आन्तरिक\s*राजस्व\s*कार्यालय|करदाता\s*सेवा\s*कार्यालय/i, weight: 1.5 },
    // Penalize if Tax Clearance cues are present so tax_clearance never misroutes to pan_certificate
    { pattern: /कर\s*चुक्ता|चुक्ता\s*प्रमाण\s*पत्र|tax\s*clearance/i, weight: -6 },
  ],
  parse(sorted) {
    const joined = sorted.map((l) => l.text).join(" ");
    const panLineMatch = joined.match(
      /(?:स्थायी\s*लेखा\s*नम्बर|स्थायी\s*लेखा\s*नं?\.?|PAN(?:\s*No\.?)?)\s*[:：\-]?\s*([०-९0-9]{9})/i
    );
    const rawPanCand =
      panLineMatch?.[1] ||
      (joined.match(/[०-९0-9]{9}/)?.[0] ?? "") ||
      matchVal(
        sorted.filter((l) => !/दर्ता\s*प्रमाण\s*पत्र/.test(l.text)),
        /(?:स्थायी\s*लेखा\s*नम्बर|स्थायी\s*लेखा\s*नं?\.?|PAN(?:\s*No\.?)?)\s*[:：\-]/i
      );
    const panDigits = neDigitsToAscii(rawPanCand).replace(/[^\d]/g, "");
    const rawPan = rawPanCand.match(/[०-९0-9]{9}/)?.[0] || rawPanCand;

    const rawName = matchVal(
      sorted,
      /(?:करदाताको\s*नाम|व्यवसायको\s*नाम|करदाता\s*\/\s*व्यवसायको\s*नाम|नाम\s*थर|Taxpayer\s*Name)\s*[:：\-]?/i
    );
    const rawBusinessType = matchVal(
      sorted,
      /(?:कारोबारको\s*किसिम|करदाताको\s*किसिम|व्यवसायको\s*प्रकृति|Category)\s*[:：\-]?/i
    );
    const rawAddress = matchVal(sorted, /(?:करदाताको\s*ठेगाना|व्यवसायको\s*ठेगाना|ठेगाना|Address)\s*[:：\-]?/i);
    const rawMun =
      matchVal(sorted, /(?:महानगरपालिका|उपमहानगरपालिका|नगरपालिका|गाउँपालिका|न\.?\s*पा\.?)\s*[:：\-]?/) ||
      (rawAddress.match(/[\u0900-\u097F]+(?:\s+(?:महानगरपालिका|उपमहानगरपालिका|नगरपालिका|गाउँपालिका))/)?.[0] ?? "");
    const rawDist = matchVal(sorted, /जिल्ला\s*[:：\-]?/) || extractDistrictFromLines(sorted);
    const rawRegDate = matchVal(sorted, /(?:दर्ता\s*मिति|जारी\s*मिति|मिति|Registration\s*Date)\s*[:：\-]?/i);

    const { officeNe, officeEn, officeSnapped, rawOfficeLine } = parseRevenueOffice(sorted);

    const nameSnap = snapPersonName(rawName);
    const distSnap = snapDistrict(rawDist);
    const munSnap = snapMunicipality(rawMun);
    const regAd = bsToAd(rawRegDate);

    const fields: ExtractedField[] = [
      { key: "panNo", label: "PAN Number", labelNe: "स्थायी लेखा नम्बर", nepali: rawPan, english: panDigits || neDigitsToAscii(rawPan), normalizer: "numeric_code", group: "identity" },
      { key: "taxpayerName", label: "Taxpayer / Entity Name", labelNe: "करदाता / व्यवसायको नाम", nepali: nameSnap.nepali || rawName, english: nameSnap.english || toCleanEnglishText(rawName), normalizer: "person_name", snapped: nameSnap.snapped, rawOcr: rawName, group: "identity" },
      { key: "businessType", label: "Business / Taxpayer Category", labelNe: "कारोबारको किसिम", nepali: rawBusinessType, english: toCleanEnglishText(rawBusinessType), normalizer: "text", group: "identity" },
      { key: "address", label: "Business / Permanent Address", labelNe: "ठेगाना", nepali: rawAddress, english: toCleanEnglishText(rawAddress), normalizer: "text", group: "address" },
      { key: "municipality", label: "Municipality / Metropolitan", labelNe: "न.पा. / म.न.पा.", nepali: munSnap.nepali || rawMun, english: munSnap.english || toCleanEnglishText(rawMun), normalizer: "municipality", snapped: munSnap.snapped, rawOcr: rawMun, group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, normalizer: "district", snapped: distSnap.snapped, rawOcr: rawDist, badge: distSnap.meta, group: "address" },
      { key: "registrationDate", label: "Registration Date", labelNe: "दर्ता मिति", nepali: rawRegDate, english: regAd ? `${neDigitsToAscii(rawRegDate)} B.S. (${regAd})` : neDigitsToAscii(rawRegDate), normalizer: "bs_date", badge: regAd ? "B.S. → A.D." : undefined, group: "office" },
      { key: "issuingOffice", label: "Issuing Inland Revenue Office", labelNe: "जारी गर्ने कार्यालय", nepali: officeNe, english: officeEn || "Inland Revenue Office", normalizer: "text", snapped: officeSnapped, rawOcr: rawOfficeLine, group: "office" },
    ];

    return { fields };
  },
  certificateLayout: {
    mode: "declarative",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "MINISTRY OF FINANCE · INLAND REVENUE DEPARTMENT",
    headerSubFieldKey: "issuingOffice",
    statutoryNote: "(Issued pursuant to Section 78 of the Income Tax Act, 2058 B.S.)",
    certTitle: "PERMANENT ACCOUNT NUMBER (PAN) REGISTRATION CERTIFICATE",
    metaRow: {
      left: [{ label: "PAN No.", key: "panNo" }],
      right: [{ label: "Registration Date", key: "registrationDate" }],
    },
    sections: [
      {
        type: "summary_grid",
        title: "Registered Taxpayer Particulars",
        boxed: true,
        items: [
          { label: "Taxpayer / Entity Name", key: "taxpayerName" },
          { label: "PAN Number", key: "panNo" },
          { label: "Business Category", key: "businessType" },
          { label: "Issuing Office", key: "issuingOffice" },
        ],
      },
      {
        type: "kv_table",
        title: "Registered Address Details",
        keys: ["address", "municipality", "district", "registrationDate"],
      },
      {
        type: "clause",
        text: "This certificate confirms that the above taxpayer has been registered in the Permanent Account Number (PAN) registry of the Inland Revenue Department, Government of Nepal.",
      },
    ],
    authorityBlock: {
      sealLabel: "Office Seal",
      officerHeading: "Certifying Officer",
      officerTitle: "Chief Tax Officer",
      signatureText: "Signature: Sd.",
    },
  },
  demoSample: {
    lines: [
      "नेपाल सरकार · अर्थ मन्त्रालय",
      "आन्तरिक राजस्व विभाग",
      "आन्तरिक राजस्व कार्यालय, ललितपुर",
      "स्थायी लेखा नम्बर दर्ता प्रमाणपत्र",
      "स्थायी लेखा नम्बर: ३०४८२९१५६",
      "करदाताको नाम: सुमन श्रेष्ठ",
      "कारोबारको किसिम: व्यक्तिगत / परामर्श सेवा",
      "ठेगाना: पुल्चोक, वडा नं. ३",
      "नगरपालिका: ललितपुर महानगरपालिका",
      "जिल्ला: ललितपूर",
      "दर्ता मिति: २०७८-०६-१४",
    ],
  },
};

// ---------------------------------------------------------------------------
// Module 6: Pension Order / Patta
// ---------------------------------------------------------------------------

function extractPensionTable(
  sorted: LineResult[],
  tables: TableResult[],
  fallbackMonthly: string
): StructuredTable[] {
  const columns: StructuredTableColumn[] = [
    { key: "particulars", label: "Benefit / Allowance Particulars", align: "left" },
    { key: "amount", label: "Monthly Amount (NPR)", align: "right" },
    { key: "remarks", label: "Remarks", align: "left" },
  ];
  const rows: Record<string, string>[] = [];

  for (const tbl of tables) {
    if (!tbl.grid.length) continue;
    let partCol = 0;
    let amtCol = 1;
    let remCol = 2;
    let startRow = 0;
    const hdr = tbl.grid[0];
    const pIdx = hdr.findIndex((c) => /विवरण|particulars|शीर्षक|भत्ता/i.test(c));
    const aIdx = hdr.findIndex((c) => /रकम|amount|रु\.?/i.test(c));
    const rIdx = hdr.findIndex((c) => /कैफियत|remarks|अवधि/i.test(c));
    if (pIdx >= 0 || aIdx >= 0) {
      partCol = pIdx >= 0 ? pIdx : 0;
      amtCol = aIdx >= 0 ? aIdx : 1;
      remCol = rIdx >= 0 ? rIdx : 2;
      startRow = 1;
    }
    for (let r = startRow; r < tbl.grid.length; r++) {
      const row = tbl.grid[r];
      const part = toCleanEnglishText(row[partCol] ?? "").trim();
      const amt = formatAmountCell(row[amtCol] ?? "");
      const rem = toCleanEnglishText(row[remCol] ?? "").trim();
      if (part || amt !== "—") {
        rows.push({ particulars: part || "Pension Item", amount: amt, remarks: rem || "—" });
      }
    }
  }

  if (!rows.length) {
    const itemPatterns: { regex: RegExp; label: string }[] = [
      { regex: /आधारभूत\s*(?:निवृत्तिभरण|पेन्सन)\s*[:：\-]?\s*([०-९0-9,]+(?:\.[०-९0-9]{2})?)/, label: "Basic Monthly Pension" },
      { regex: /महंगी\s*भत्ता\s*[:：\-]?\s*([०-९0-9,]+(?:\.[०-९0-9]{2})?)/, label: "Dearness Allowance" },
      { regex: /औषधि\s*उपचार\s*भत्ता\s*[:：\-]?\s*([०-९0-9,]+(?:\.[०-९0-9]{2})?)/, label: "Medical Allowance" },
      { regex: /चाडपर्व\s*खर्च\s*[:：\-]?\s*([०-९0-9,]+(?:\.[०-९0-9]{2})?)/, label: "Festival Allowance" },
    ];
    for (const l of sorted) {
      for (const ip of itemPatterns) {
        const m = l.text.match(ip.regex);
        if (m) {
          rows.push({
            particulars: ip.label,
            amount: formatAmountCell(m[1]),
            remarks: "Approved",
          });
        }
      }
    }
  }

  if (!rows.length && fallbackMonthly) {
    rows.push({
      particulars: "Total Monthly Pension",
      amount: formatAmountCell(fallbackMonthly),
      remarks: "Payable Monthly",
    });
  }

  return rows.length ? [{ id: "pension_benefits", title: "Pension & Allowance Schedule", columns, rows }] : [];
}

const pensionModule: DocModule = {
  id: "pension",
  category: "pension_agreements",
  meta: {
    id: "pension",
    title: "Pension Order / Patta",
    titleNe: "निवृत्तिभरण अधिकार पत्र",
    short: "Pension Order",
    subtitle: "Patta No., retired office, retirement date, monthly benefit & bank account",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "PENSION MANAGEMENT OFFICE · NATIONAL CIVIL RECORDS",
    certTitle: "PENSION AUTHORIZATION CERTIFICATE (PENSION PATTA)",
  },
  classifierRules: [
    { pattern: /निवृत्तिभरण\s*अधिकार\s*पत्र|निवृत्तिभरण\s*पट्टा|पेन्सन\s*पट्टा/i, weight: 7 },
    { pattern: /निवृत्तिभरण|पेन्सन|pension\s*(?:order|patta|authority|book)/i, weight: 5 },
    { pattern: /अवकाश\s*मिति|सेवा\s*निवृत्त|सेवानिवृत्त/i, weight: 4 },
    { pattern: /मासिक\s*(?:निवृत्तिभरण|पेन्सन|रकम)|पट्टा\s*नं/i, weight: 3.5 },
    { pattern: /निवृत्तिभरण\s*व्यवस्थापन\s*कार्यालय|राष्ट्रिय\s*किताबखाना/i, weight: 4 },
    { pattern: /बैंक\s*(?:खाता|नाम)|खाता\s*नं/i, weight: 1.5 },
  ],
  parse(sorted, tables) {
    const rawPatta = matchVal(sorted, /(?:निवृत्तिभरण\s*)?पट्टा\s*नं?\.?\s*[:：\-]?|संकेत\s*नं?\.?\s*[:：\-]?/);
    const rawPensioner = matchVal(
      sorted,
      /(?:निवृत्तिभरण\s*पाउनेको\s*नाम|पेन्सनरको\s*नाम|कर्मचारीको\s*नाम|नाम\s*थर)\s*[:：\-]?/
    );
    const rawRetiredOffice = matchVal(
      sorted,
      /(?:अवकाश\s*प्राप्त\s*कार्यालय|सेवा\s*निवृत्त\s*कार्यालय|अन्तिम\s*कार्यालय|कार्यालयको\s*नाम)\s*[:：\-]?/
    );
    const rawDesignation = matchVal(sorted, /(?:अन्तिम\s*पद|पद|दर्जा)\s*[:：\-]?/);
    const rawRetirementDate = matchVal(sorted, /(?:अवकाश\s*मिति|सेवा\s*निवृत्त\s*मिति|मिति)\s*[:：\-]?/);
    const rawMonthly = matchVal(
      sorted,
      /(?:मासिक\s*निवृत्तिभरण|मासिक\s*पेन्सन|मासिक\s*रकम|कुल\s*मासिक\s*रकम)\s*(?:रु\.?)?\s*[:：\-]?/
    );
    const rawBankName = matchVal(sorted, /(?:बैंकको\s*नाम|बैंक|भुक्तानी\s*बैंक)\s*[:：\-]?/);
    const rawAccountNo = matchVal(sorted, /(?:बैंक\s*खाता\s*नं?\.?|खाता\s*नं?\.?)\s*[:：\-]?/);
    const rawDist = matchVal(sorted, /जिल्ला\s*[:：\-]?/) || extractDistrictFromLines(sorted);
    const rawIssuingOffice =
      sorted.find((l) => /निवृत्तिभरण\s*व्यवस्थापन\s*कार्यालय|राष्ट्रिय\s*किताबखाना/.test(l.text))?.text.trim() ||
      "";

    const nameSnap = snapPersonName(rawPensioner);
    const distSnap = snapDistrict(rawDist);
    const retAd = bsToAd(rawRetirementDate);
    const words = nprToWords(rawMonthly);
    const issuingEn = /निवृत्तिभरण\s*व्यवस्थापन/.test(rawIssuingOffice)
      ? "Pension Management Office, Tripureshwor, Kathmandu"
      : /राष्ट्रिय\s*किताबखाना/.test(rawIssuingOffice)
      ? "Department of National Personnel Records (Kitabkhana)"
      : rawIssuingOffice
      ? toCleanEnglishText(rawIssuingOffice)
      : "Pension Management Office";

    const fields: ExtractedField[] = [
      { key: "pattaNo", label: "Pension Patta No.", labelNe: "निवृत्तिभरण पट्टा नं.", nepali: rawPatta, english: neDigitsToAscii(rawPatta), normalizer: "numeric_code", group: "identity" },
      { key: "pensionerName", label: "Pensioner Full Name", labelNe: "निवृत्तिभरण पाउनेको नाम", nepali: nameSnap.nepali || rawPensioner, english: nameSnap.english || toCleanEnglishText(rawPensioner), normalizer: "person_name", snapped: nameSnap.snapped, rawOcr: rawPensioner, group: "identity" },
      { key: "designation", label: "Last Held Post / Rank", labelNe: "अन्तिम पद", nepali: rawDesignation, english: toCleanEnglishText(rawDesignation), normalizer: "text", group: "identity" },
      { key: "retiredOffice", label: "Retired Office / Service", labelNe: "अवकाश प्राप्त कार्यालय", nepali: rawRetiredOffice, english: toCleanEnglishText(rawRetiredOffice), normalizer: "text", group: "office" },
      { key: "retirementDate", label: "Retirement Date", labelNe: "अवकाश मिति", nepali: rawRetirementDate, english: retAd ? `${neDigitsToAscii(rawRetirementDate)} B.S. (${retAd})` : neDigitsToAscii(rawRetirementDate), normalizer: "bs_date", badge: retAd ? "B.S. → A.D." : undefined, group: "office" },
      { key: "monthlyAmount", label: "Monthly Pension (NPR)", labelNe: "मासिक निवृत्तिभरण रु.", nepali: rawMonthly, english: rawMonthly ? `NPR ${neDigitsToAscii(rawMonthly)}` : "", normalizer: "npr_amount", derivedWordsKey: "amountWords", group: "financial" },
      { key: "amountWords", label: "Amount in Words", labelNe: "अक्षरेपी", nepali: "", english: words, normalizer: "text", readOnlyNepali: true, badge: words ? "Auto-Words" : undefined, group: "financial" },
      { key: "bankName", label: "Disbursing Bank Name", labelNe: "बैंकको नाम", nepali: rawBankName, english: toCleanEnglishText(rawBankName), normalizer: "text", group: "financial" },
      { key: "bankAccountNo", label: "Bank Account Number", labelNe: "खाता नं.", nepali: rawAccountNo, english: neDigitsToAscii(rawAccountNo), normalizer: "numeric_code", group: "financial" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, normalizer: "district", snapped: distSnap.snapped, rawOcr: rawDist, badge: distSnap.meta, group: "address" },
      { key: "issuingOffice", label: "Issuing Authority", labelNe: "जारी गर्ने कार्यालय", nepali: rawIssuingOffice, english: issuingEn, normalizer: "text", group: "office" },
    ];

    const structuredTables = extractPensionTable(sorted, tables, rawMonthly);
    return { fields, tables: structuredTables };
  },
  certificateLayout: {
    mode: "declarative",
    headerTop: "GOVERNMENT OF NEPAL",
    headerSub: "PENSION MANAGEMENT OFFICE",
    headerSubFieldKey: "issuingOffice",
    statutoryNote: "(Issued pursuant to the Civil Service Act & Pension Rules)",
    certTitle: "PENSION AUTHORIZATION CERTIFICATE (PENSION PATTA)",
    metaRow: {
      left: [{ label: "Pension Patta No.", key: "pattaNo" }],
      right: [{ label: "Retirement Date", key: "retirementDate" }],
    },
    sections: [
      {
        type: "summary_grid",
        title: "Pensioner & Service Particulars",
        boxed: true,
        items: [
          { label: "Pensioner Name", key: "pensionerName" },
          { label: "Last Held Post", key: "designation" },
          { label: "Retired Office", key: "retiredOffice" },
          { label: "District", key: "district" },
        ],
      },
      {
        type: "table",
        tableId: "pension_benefits",
        title: "Pension & Allowance Schedule",
      },
      {
        type: "kv_table",
        title: "Disbursement & Bank Details",
        keys: ["monthlyAmount", "amountWords", "bankName", "bankAccountNo"],
      },
      {
        type: "clause",
        text: "Certified that the retired official named above is entitled to receive the authorized monthly pension through the designated bank account.",
      },
    ],
    authorityBlock: {
      sealLabel: "Office Seal",
      officerHeading: "Authorizing Officer",
      officerTitle: "Pension Management Officer",
      signatureText: "Signature: Sd.",
    },
  },
  demoSample: {
    lines: [
      "नेपाल सरकार · निवृत्तिभरण व्यवस्थापन कार्यालय",
      "निवृत्तिभरण अधिकार पत्र",
      "पट्टा नं.: ०७९-४४८२१",
      "निवृत्तिभरण पाउनेको नाम: गोपाल बहादुर कार्कि",
      "अन्तिम पद: शाखा अधिकृत",
      "अवकाश प्राप्त कार्यालय: शिक्षा विकास तथा समन्वय एकाइ, कास्की",
      "अवकाश मिति: २०७९-०८-२९",
      "आधारभूत निवृत्तिभरण: ३२,५००.००",
      "महंगी भत्ता: २,०००.००",
      "मासिक निवृत्तिभरण रु.: ३४५००",
      "बैंकको नाम: राष्ट्रिय वाणिज्य बैंक, पोखरा",
      "खाता नं.: ३०२०१०००४८२९१०१०",
      "जिल्ला: कास्की",
    ],
  },
};

// ---------------------------------------------------------------------------
// Module 7: Legal Agreement / Contract
// ---------------------------------------------------------------------------

function extractAgreementTable(
  sorted: LineResult[],
  tables: TableResult[],
  firstParty: string,
  secondParty: string
): StructuredTable[] {
  const columns: StructuredTableColumn[] = [
    { key: "role", label: "Role / Clause", align: "left" },
    { key: "details", label: "Name / Particulars", align: "left" },
    { key: "reference", label: "Address / Signature", align: "left" },
  ];
  const rows: Record<string, string>[] = [];

  // 1. OCR TableResult grids
  for (const tbl of tables) {
    if (!tbl.grid.length) continue;
    const hdr = tbl.grid[0];
    const hasHeader = hdr.some((c) => /पक्ष|साक्षी|नाम|विवरण|शर्त|role|name|witness|clause/i.test(c));
    const startRow = hasHeader ? 1 : 0;
    for (let r = startRow; r < tbl.grid.length; r++) {
      const row = tbl.grid[r];
      const c0 = toCleanEnglishText(row[0] ?? "").trim();
      const c1 = toCleanEnglishText(row[1] ?? "").trim();
      const c2 = toCleanEnglishText(row[2] ?? "").trim();
      if (c0 || c1 || c2) {
        rows.push({ role: c0 || `Item ${r}`, details: c1 || "—", reference: c2 || "Sd." });
      }
    }
  }

  // 2. Row-grouped OCR lines for witnesses (साक्षी) or numbered clauses
  if (!rows.length) {
    for (const l of sorted) {
      const witMatch = l.text.match(/(?:साक्षी\s*(?:नं\.?)?\s*[०-९0-9]*|रोहवर)\s*[:：\-]\s*(.+)/);
      if (witMatch) {
        const raw = cleanVal(witMatch[1]);
        const [namePart, addrPart] = raw.split(/[,–\-]/).map((s) => s.trim());
        const nSnap = snapPersonName(namePart || raw);
        rows.push({
          role: "Witness",
          details: nSnap.english || toCleanEnglishText(namePart || raw),
          reference: addrPart ? toCleanEnglishText(addrPart) : "Sd.",
        });
      }
    }
    if (!rows.length) {
      for (const l of sorted) {
        const clauseMatch = l.text.match(/^([०-९0-9]+)[.)]\s*(.+)/);
        if (clauseMatch) {
          rows.push({
            role: `Clause ${neDigitsToAscii(clauseMatch[1])}`,
            details: toCleanEnglishText(clauseMatch[2]),
            reference: "Agreed",
          });
        }
      }
    }
  }

  // 3. Always include executing parties if we have signatories or fallback
  if (!rows.length && (firstParty || secondParty)) {
    if (firstParty) rows.push({ role: "First Party", details: firstParty, reference: "Sd." });
    if (secondParty) rows.push({ role: "Second Party", details: secondParty, reference: "Sd." });
  }

  return rows.length ? [{ id: "agreement_schedule", title: "Signatories, Witnesses & Key Clauses", columns, rows }] : [];
}

const agreementModule: DocModule = {
  id: "agreement",
  category: "pension_agreements",
  meta: {
    id: "agreement",
    title: "Legal Agreement / Contract",
    titleNe: "करार / सम्झौता पत्र",
    short: "Legal Agreement",
    subtitle: "Executing parties, subject summary, consideration & witness/clause schedule",
    headerTop: "LEGAL INSTRUMENT",
    headerSub: "DEED OF AGREEMENT / CONTRACT",
    certTitle: "AGREEMENT",
  },
  classifierRules: [
    { pattern: /करार\s*नामा|सम्झौता\s*पत्र|लिखत\s*पत्र|बहाल\s*सम्झौता|अंशबण्डा/i, weight: 6 },
    { pattern: /सम्झौता|करार|agreement|contract|memorandum\s*of\s*understanding/i, weight: 4.5 },
    { pattern: /प्रथम\s*पक्ष|पहिलो\s*पक्ष|first\s*party/i, weight: 4 },
    { pattern: /द्वितीय\s*पक्ष|दोस्रो\s*पक्ष|second\s*party/i, weight: 4 },
    { pattern: /साक्षी|रोहवर|शर्तहरू|तपसिल/i, weight: 2.5 },
  ],
  parse(sorted, tables) {
    const titleLine =
      sorted.find((l) => /सम्झौता\s*पत्र|करार\s*नामा|बहाल\s*सम्झौता|agreement|contract/i.test(l.text))?.text.trim() ||
      matchVal(sorted, /(?:शीर्षक|विषय|Title)\s*[:：\-]?/i);
    const rawDate = matchVal(sorted, /(?:सम्झौता\s*मिति|मिति|Execution\s*Date|Date)\s*[:：\-]?/i);
    const rawFirst = matchVal(sorted, /(?:प्रथम\s*पक्ष|पहिलो\s*पक्ष|First\s*Party)\s*[:：\-]?/i);
    const rawSecond = matchVal(sorted, /(?:द्वितीय\s*पक्ष|दोस्रो\s*पक्ष|Second\s*Party)\s*[:：\-]?/i);
    const rawSubject = matchVal(sorted, /(?:विषय|सम्झौताको\s*विषय|Subject|Purpose)\s*[:：\-]?/i);
    const rawAmount = matchVal(sorted, /(?:रकम\s*रु\.?|करार\s*रकम|मासिक\s*भाडा\s*रु\.?|बहाल\s*रकम|Consideration|Amount)\s*[:：\-]?/i);
    const rawDist = matchVal(sorted, /जिल्ला\s*[:：\-]?/) || extractDistrictFromLines(sorted);
    const rawMun = matchVal(sorted, /(?:नगरपालिका|महानगरपालिका|गाउँपालिका|स्थान|न\.?\s*पा\.?)\s*[:：\-]?/);

    const firstSnap = snapPersonName(rawFirst);
    const secondSnap = snapPersonName(rawSecond);
    const distSnap = snapDistrict(rawDist);
    const munSnap = snapMunicipality(rawMun);
    const dateAd = bsToAd(rawDate);

    const titleEn = /घर\s*बहाल\s*सम्झौता|बहाल\s*सम्झौता/.test(titleLine)
      ? "House Lease / Rental Agreement"
      : /सेवा\s*सम्झौता/.test(titleLine)
      ? "Service Agreement"
      : /बिक्री\s*करार/.test(titleLine)
      ? "Sale Agreement"
      : titleLine
      ? toCleanEnglishText(titleLine)
      : "Legal Agreement";

    const fields: ExtractedField[] = [
      { key: "agreementTitle", label: "Agreement Title", labelNe: "सम्झौताको शीर्षक", nepali: titleLine, english: titleEn, normalizer: "text", group: "identity" },
      { key: "executionDate", label: "Execution Date", labelNe: "मिति", nepali: rawDate, english: dateAd ? `${neDigitsToAscii(rawDate)} B.S. (${dateAd})` : neDigitsToAscii(rawDate), normalizer: "bs_date", badge: dateAd ? "B.S. → A.D." : undefined, group: "office" },
      { key: "firstParty", label: "First Party", labelNe: "प्रथम पक्ष", nepali: firstSnap.nepali || rawFirst, english: firstSnap.english || toCleanEnglishText(rawFirst), normalizer: "person_name", snapped: firstSnap.snapped, rawOcr: rawFirst, group: "identity" },
      { key: "secondParty", label: "Second Party", labelNe: "द्वितीय पक्ष", nepali: secondSnap.nepali || rawSecond, english: secondSnap.english || toCleanEnglishText(rawSecond), normalizer: "person_name", snapped: secondSnap.snapped, rawOcr: rawSecond, group: "identity" },
      { key: "subjectSummary", label: "Subject / Purpose", labelNe: "विषय", nepali: rawSubject, english: toCleanEnglishText(rawSubject), normalizer: "text", group: "property" },
      { key: "considerationAmount", label: "Contract Value / Amount (NPR)", labelNe: "रकम रु.", nepali: rawAmount, english: rawAmount ? `NPR ${neDigitsToAscii(rawAmount)}` : "", normalizer: "npr_amount", group: "financial" },
      { key: "municipality", label: "Execution Place / Municipality", labelNe: "स्थान / न.पा.", nepali: munSnap.nepali || rawMun, english: munSnap.english || toCleanEnglishText(rawMun), normalizer: "municipality", snapped: munSnap.snapped, rawOcr: rawMun, group: "address" },
      { key: "district", label: "District", labelNe: "जिल्ला", nepali: distSnap.nepali, english: distSnap.english, normalizer: "district", snapped: distSnap.snapped, rawOcr: rawDist, badge: distSnap.meta, group: "address" },
    ];

    const structuredTables = extractAgreementTable(
      sorted,
      tables,
      firstSnap.english || toCleanEnglishText(rawFirst),
      secondSnap.english || toCleanEnglishText(rawSecond)
    );
    return { fields, tables: structuredTables };
  },
  certificateLayout: {
    mode: "declarative",
    headerTop: "LEGAL INSTRUMENT",
    headerSub: "DEED OF AGREEMENT / CONTRACT",
    certTitle: "AGREEMENT",
    certTitleFieldKey: "agreementTitle",
    metaRow: {
      left: [{ label: "Place", key: "municipality" }],
      right: [{ label: "Execution Date", key: "executionDate" }],
    },
    sections: [
      {
        type: "summary_grid",
        title: "Executing Parties",
        boxed: true,
        items: [
          { label: "First Party", key: "firstParty" },
          { label: "Second Party", key: "secondParty" },
          { label: "District", key: "district" },
          { label: "Contract Amount", key: "considerationAmount" },
        ],
      },
      {
        type: "kv_table",
        title: "Subject & Summary",
        keys: ["agreementTitle", "subjectSummary", "considerationAmount"],
      },
      {
        type: "table",
        tableId: "agreement_schedule",
        title: "Signatories, Witnesses & Key Clauses",
      },
      {
        type: "clause",
        text: "IN WITNESS WHEREOF, both parties have read, understood, and signed this agreement of their own free will in the presence of the witnesses listed above.",
      },
    ],
    authorityBlock: {
      sealLabel: "Thumb / Seal",
      officerHeading: "Executed & Attested",
      officerTitle: "First Party / Second Party",
      signatureText: "Signatures: Sd.",
    },
  },
  demoSample: {
    lines: [
      "घर बहाल सम्झौता पत्र",
      "मिति: २०८१-११-०५",
      "प्रथम पक्ष: नारायण प्रसाद पौडेल",
      "द्वितीय पक्ष: अनिता गुरुङ",
      "विषय: आवासीय घर बहालमा लिने दिने सम्झौता",
      "मासिक भाडा रु.: ४५०००",
      "नगरपालिका: काठमाडौं महानगरपालिका",
      "जिल्ला: काठमान्डौ",
      "साक्षी १: बिकास थापा, काठमाडौं",
      "साक्षी २: सरिता अधिकारी, ललितपुर",
    ],
  },
};

// ---------------------------------------------------------------------------
// Module 8: Generic Document Fallback
// ---------------------------------------------------------------------------

const genericModule: DocModule = {
  id: "generic",
  category: "fallback",
  meta: {
    id: "generic",
    title: "Generic Document",
    titleNe: "सामान्य कागजात",
    short: "Generic Document",
    subtitle: "Fallback key-value & table extractor for unrecognized or custom documents",
    headerTop: "TRANSLATED DOCUMENT",
    headerSub: "GENERAL KEY-VALUE & TABLE EXTRACTION",
    certTitle: "DOCUMENT TRANSLATION",
  },
  classifierRules: [],
  parse(sorted, tables) {
    const fields: ExtractedField[] = [];
    const usedKeys = new Set<string>();

    for (let i = 0; i < sorted.length; i++) {
      const text = sorted[i].text.trim();
      if (!text) continue;
      const kv = text.match(/^([^:：\-–]{2,40})\s*[:：\-–]\s*(.+)$/);
      if (kv) {
        const rawLabel = kv[1].trim();
        const rawVal = cleanVal(kv[2]);
        const baseKey =
          toCleanEnglishText(rawLabel)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_|_$/g, "") || `field_${i + 1}`;
        let key = baseKey;
        let suffix = 2;
        while (usedKeys.has(key)) {
          key = `${baseKey}_${suffix++}`;
        }
        usedKeys.add(key);

        const isDate = /मिति|date/i.test(rawLabel);
        const isAmount = /रकम|रु\.?|amount|total/i.test(rawLabel);
        const isCode = /नं\.?|नम्बर|संख्या|no\.?|id/i.test(rawLabel);
        const normalizer: NormalizerKind = isDate
          ? "bs_date"
          : isAmount
          ? "npr_amount"
          : isCode
          ? "numeric_code"
          : "text";

        const normalized = normalizeFieldValue({ normalizer }, rawVal);
        fields.push({
          key,
          label: toCleanEnglishText(rawLabel),
          labelNe: rawLabel,
          nepali: rawVal,
          english: normalized.patch.english ?? toCleanEnglishText(rawVal),
          normalizer,
          badge: normalized.patch.badge,
          group: isAmount ? "financial" : isDate ? "office" : "identity",
        });
      } else if (i === 0 && !usedKeys.has("documentTitle")) {
        usedKeys.add("documentTitle");
        fields.push({
          key: "documentTitle",
          label: "Document Title",
          labelNe: "शीर्षक",
          nepali: text,
          english: toCleanEnglishText(text),
          normalizer: "text",
          group: "identity",
        });
      }
    }

    if (!fields.length) {
      fields.push(
        { key: "documentTitle", label: "Document Title", labelNe: "शीर्षक", nepali: "", english: "", normalizer: "text", group: "identity" },
        { key: "referenceNo", label: "Reference No.", labelNe: "सन्दर्भ नं.", nepali: "", english: "", normalizer: "numeric_code", group: "office" },
        { key: "date", label: "Date", labelNe: "मिति", nepali: "", english: "", normalizer: "bs_date", group: "office" },
        { key: "summary", label: "Summary / Notes", labelNe: "विवरण", nepali: sorted.map((l) => l.text).join(" "), english: toCleanEnglishText(sorted.map((l) => l.text).join(" ")), normalizer: "text", group: "identity" }
      );
    }

    const structuredTables: StructuredTable[] = tables
      .filter((t) => t.grid.length > 0)
      .map((t, idx) => {
        const headerRow = t.grid[0];
        const cols: StructuredTableColumn[] = headerRow.map((h, cIdx) => ({
          key: `col_${cIdx}`,
          label: toCleanEnglishText(h) || `Column ${cIdx + 1}`,
          align: "left",
        }));
        const bodyRows = t.grid.slice(1).map((r) => {
          const obj: Record<string, string> = {};
          cols.forEach((col, cIdx) => {
            obj[col.key] = toCleanEnglishText(r[cIdx] ?? "") || "—";
          });
          return obj;
        });
        return {
          id: `generic_table_${idx + 1}`,
          title: tables.length > 1 ? `Extracted Table ${idx + 1}` : "Extracted Table",
          columns: cols,
          rows: bodyRows,
        };
      });

    return { fields, tables: structuredTables.length ? structuredTables : undefined };
  },
  certificateLayout: {
    mode: "declarative",
    headerTop: "TRANSLATED DOCUMENT",
    headerSub: "GENERAL KEY-VALUE & TABLE EXTRACTION",
    certTitle: "DOCUMENT TRANSLATION",
    certTitleFieldKey: "documentTitle",
    sections: [
      {
        type: "kv_table",
        title: "Extracted Fields",
      },
      {
        type: "table",
        title: "Extracted Table Data",
      },
    ],
  },
  demoSample: {
    lines: [
      "सदस्यता प्रमाणपत्र",
      "सदस्यता नं.: ०८१-२२१०",
      "सदस्यको नाम: कविता महर्जन",
      "मिति: २०८१-१०-१२",
      "विवरण: वार्षिक साधारण सदस्यता नवीकरण",
    ],
  },
};

// ---------------------------------------------------------------------------
// Registry Map & Public Helpers
// ---------------------------------------------------------------------------

export const DOC_REGISTRY: Record<DocType, DocModule> = {
  citizenship: citizenshipModule,
  lalpurja: lalpurjaModule,
  tax_receipt: taxReceiptModule,
  tax_clearance: taxClearanceModule,
  pan_certificate: panCertificateModule,
  pension: pensionModule,
  agreement: agreementModule,
  generic: genericModule,
};

export const REGISTERED_DOC_TYPES: DocType[] = Object.keys(DOC_REGISTRY) as DocType[];

export const DOC_META: Record<DocType, DocMeta> = Object.fromEntries(
  REGISTERED_DOC_TYPES.map((id) => [id, DOC_REGISTRY[id].meta])
) as Record<DocType, DocMeta>;

export function getDocModule(docType: DocType): DocModule {
  return DOC_REGISTRY[docType] ?? DOC_REGISTRY.generic;
}

export const MIN_CLASSIFY_SCORE = 3.5;

export interface ClassificationResult {
  docType: DocType;
  score: number;
  scores: Record<DocType, number>;
}

/** Weighted scoring classifier across all registered commercial document types.
 *  Falls back to "generic" when no commercial type meets MIN_CLASSIFY_SCORE. */
export function classifyDocument(lines: LineResult[]): ClassificationResult {
  const joined = lines.map((l) => l.text).join("\n");
  const scores = Object.fromEntries(REGISTERED_DOC_TYPES.map((t) => [t, 0])) as Record<DocType, number>;

  if (!joined.trim()) {
    return { docType: "generic", score: 0, scores };
  }

  let bestType: DocType = "generic";
  let bestScore = 0;

  for (const docType of REGISTERED_DOC_TYPES) {
    if (docType === "generic") continue;
    const mod = DOC_REGISTRY[docType];
    let total = 0;
    for (const rule of mod.classifierRules) {
      if (rule.pattern.test(joined)) {
        total += rule.weight;
      }
    }
    scores[docType] = total;
    if (total > bestScore) {
      bestScore = total;
      bestType = docType;
    }
  }

  if (bestScore < MIN_CLASSIFY_SCORE) {
    return { docType: "generic", score: bestScore, scores };
  }

  return { docType: bestType, score: bestScore, scores };
}

export function detectDocType(lines: LineResult[]): DocType {
  return classifyDocument(lines).docType;
}
