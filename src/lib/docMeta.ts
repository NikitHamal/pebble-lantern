/* Lightweight document metadata, types, and empty field templates.
   Kept free of gazetteer, parser, and normalizer imports so the initial entry chunk
   can render document labels and empty field forms without loading heavy datasets. */

import type { Box } from "./detect";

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
  sourceLineText?: string;
  sourcePrefixStripped?: boolean;
  sourceSuffixStripped?: boolean;
  userEdited?: boolean;
  englishUserEdited?: boolean;
  /** The person chose this page's reading, or agreed that the field is blank. */
  confirmed?: boolean;
  badge?: string;
  group: "identity" | "address" | "family" | "property" | "financial" | "office";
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
    subtitle: "77-District, 753-Palika & Caste auto-snap + B.S. → A.D. DOB (incl. handwritten months)",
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

type FieldDef = [
  key: string,
  label: string,
  labelNe: string,
  group: ExtractedField["group"],
  extra?: Partial<Pick<ExtractedField, "nepali" | "english" | "snapped" | "rawOcr">>
];

const EMPTY_FIELD_DEFS: Record<DocType, readonly FieldDef[]> = {
  citizenship: [
    ["citizenshipNo", "Citizenship Certificate No.", "ना.प्र.नं.", "identity"],
    ["fullName", "Full Name", "नाम थर", "identity", { snapped: false, rawOcr: "" }],
    ["sex", "Sex", "लिङ्ग", "identity"],
    ["dateOfBirth", "Date of Birth", "जन्म मिति", "identity"],
    ["citizenshipType", "Citizenship Type", "नागरिकताको किसिम", "identity", { nepali: "वंशज", english: "Descent" }],
    ["birthDistrict", "Birth Place (District)", "जन्म स्थान (जिल्ला)", "address", { snapped: false, rawOcr: "" }],
    ["birthMunicipality", "Birth Place (VDC / Municipality)", "जन्म स्थान (गा.वि.स. / न.पा.)", "address", { snapped: false, rawOcr: "" }],
    ["birthWardNo", "Birth Ward No.", "जन्म वडा नं.", "address"],
    ["district", "Permanent District", "स्थायी जिल्ला", "address", { snapped: false, rawOcr: "" }],
    ["municipality", "Permanent Municipality / VDC", "स्थायी न.पा. / गा.वि.स.", "address", { snapped: false, rawOcr: "" }],
    ["wardNo", "Permanent Ward No.", "स्थायी वडा नं.", "address"],
    ["fatherName", "Father's Full Name", "बाबुको नाम थर", "family", { snapped: false, rawOcr: "" }],
    ["fatherCitizenshipNo", "Father's C.C. No.", "बाबुको ना.प्र.नं.", "family"],
    ["motherName", "Mother's Full Name", "आमाको नाम थर", "family", { snapped: false, rawOcr: "" }],
    ["spouseName", "Spouse's Name", "पति / पत्नीको नाम", "family", { snapped: false, rawOcr: "" }],
    ["issuingOffice", "Issuing Authority", "जारी गर्ने कार्यालय", "office", { english: "District Administration Office", snapped: false }],
    ["issuingOfficer", "Issuing Officer", "जारी गर्ने अधिकारी", "office", { snapped: false, rawOcr: "" }],
    ["issuingDesignation", "Officer Designation", "दर्जा", "office"],
    ["issueDate", "Issued Date", "जारी मिति", "office"],
  ],
  lalpurja: [
    ["ownerName", "Landowner Full Name", "जग्गाधनीको नाम थर", "identity", { snapped: false, rawOcr: "" }],
    ["fatherName", "Father / Husband's Name", "बाबु / पतिको नाम", "family", { snapped: false, rawOcr: "" }],
    ["district", "District", "जिल्ला", "address", { snapped: false, rawOcr: "" }],
    ["municipality", "Municipality / VDC", "न.पा. / गा.वि.स.", "address", { snapped: false, rawOcr: "" }],
    ["wardNo", "Ward No.", "वडा नं.", "address"],
    ["sheetNo", "Map Sheet No.", "नक्सा सिट नं.", "property"],
    ["kittaNo", "Plot / Parcel (Kitta) No.", "कित्ता नं.", "property"],
    ["area", "Land Area", "क्षेत्रफल", "property"],
    ["landType", "Land Grade / Category", "जग्गाको किसिम", "property"],
    ["office", "Land Revenue Office", "मालपोत कार्यालय", "office", { english: "Land Revenue Office" }],
  ],
  tax_receipt: [
    ["receiptNo", "Receipt Number", "रसिद नं.", "office"],
    ["fiscalYear", "Fiscal Year", "आर्थिक वर्ष", "financial"],
    ["paymentDate", "Payment Date", "मिति", "office"],
    ["taxpayerName", "Taxpayer Full Name", "करदाताको नाम", "identity", { snapped: false, rawOcr: "" }],
    ["municipality", "Issuing Municipality / Ward", "नगरपालिका / वडा", "address", { snapped: false, rawOcr: "" }],
    ["district", "District", "जिल्ला", "address", { snapped: false, rawOcr: "" }],
    ["kittaNo", "Parcel / Kitta No.", "कित्ता नं.", "property"],
    ["totalPaid", "Total Tax Paid (NPR)", "जम्मा बुझाएको रकम", "financial"],
    ["amountWords", "Amount in Words", "अक्षरेपी", "financial"],
  ],
  tax_clearance: [
    ["refNo", "Reference / Cert. No.", "च.नं. / नं.", "office"],
    ["dispatchNo", "Dispatch / Patra Sankhya", "प.सं.", "office"],
    ["issueDate", "Certificate Date", "मिति", "office"],
    ["applicantName", "Applicant / Entity Name", "निवेदक / करदाताको नाम", "identity", { snapped: false, rawOcr: "" }],
    ["panNo", "PAN Number", "स्थायी लेखा नं.", "financial"],
    ["fiscalYear", "Cleared Fiscal Year(s)", "आर्थिक वर्ष", "financial"],
    ["taxableIncome", "Remuneration / Income (NPR)", "पारिश्रमिक आय रु.", "financial"],
    ["taxPaid", "Income Tax Paid (NPR)", "दाखिला आयकर रु.", "financial"],
    ["municipality", "Issuing Office", "कार्यालय / न.पा.", "address", { snapped: false, rawOcr: "" }],
    ["district", "District", "जिल्ला", "address", { snapped: false, rawOcr: "" }],
  ],
};

/** Returns fresh empty field templates for the given document type without loading parser/gazetteer modules. */
export function createEmptyFields(docType: DocType): ExtractedField[] {
  return EMPTY_FIELD_DEFS[docType].map(([key, label, labelNe, group, extra]) => ({
    key,
    label,
    labelNe,
    nepali: extra?.nepali ?? "",
    english: extra?.english ?? "",
    ...(extra?.snapped !== undefined ? { snapped: extra.snapped } : {}),
    ...(extra?.rawOcr !== undefined ? { rawOcr: extra.rawOcr } : {}),
    group,
  }));
}

/** Resolves a person-card document name, preferring confirmed fullName, then user-edited, then back-side English. */
export function resolvePersonDocName(
  fallbackName: string,
  fileName: string,
  pages: readonly { fields: readonly ExtractedField[] }[]
): string {
  // The back prints the name in English, so later pages come first.
  const names = [...pages]
    .reverse()
    .flatMap((pg) => pg.fields.filter((f) => f.key === "fullName" && f.english.trim()));
  const best =
    names.find((f) => f.confirmed) ??
    names.find((f) => f.userEdited || f.englishUserEdited) ??
    names[0];
  return best ? best.english.trim() + (fileName.match(/\.[^.]+$/)?.[0] ?? "") : fallbackName;
}
