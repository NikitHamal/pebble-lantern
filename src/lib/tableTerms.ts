/* Whole-cell translation for table headers, row labels and status words.
   A cell is translated only when every word in it is known, so names, places and prose
   still go through the general glossary and transliteration. */

import { neDigitsToAscii } from "./nepaliGazetteer";
import { NEPALI_LEGAL_GLOSSARY } from "./nepaliLegalGlossary";

/** Keys may contain several words. Spacing, dots and common spelling variants are folded on lookup. */
export const TABLE_TERMS: Readonly<Record<string, string>> = {
  // Numbering and general columns
  "सि.नं.": "S.N.", "क्र.सं.": "S.N.", "क्र.नं.": "S.N.", "क्रम संख्या": "S.N.", "सिरियल नं.": "S.N.",
  "नं.": "No.", "नम्बर": "No.", "संख्या": "Number", "कोड": "Code",
  "विवरण": "Particulars", "जग्गाको विवरण": "Land Details", "करको विवरण": "Tax Details",
  "भुक्तानी विवरण": "Payment Details", "शीर्षक": "Heading", "राजस्व शीर्षक": "Revenue Heading",
  "कैफियत": "Remarks", "कै.": "Remarks", "किसिम": "Type", "प्रकार": "Type", "इकाई": "Unit", "एकाइ": "Unit",
  "परिमाण": "Quantity", "दर": "Rate", "प्रतिशत": "Percent", "नाम": "Name", "थर": "Surname",
  "ठेगाना": "Address", "उमेर": "Age", "नाता": "Relationship", "पेशा": "Occupation", "फोन": "Phone",
  "मोबाइल": "Mobile", "स्थान": "Place", "अवस्था": "Status", "स्थिति": "Status", "उद्देश्य": "Purpose",
  "हाल": "Current", "साविक": "Former", "वडा": "Ward", "जिल्ला": "District",

  // Dates and periods
  "साल": "Year", "वर्ष": "Year", "महिना": "Month", "गते": "Day", "दिन": "Day", "अवधि": "Period",
  "म्याद": "Validity", "देखि": "From", "सम्म": "To", "भुक्तानी मिति": "Payment Date",
  "चुक्ता मिति": "Payment Date", "दाखिला मिति": "Deposit Date", "दर्ता मिति": "Registration Date",
  "दर्ता नं.": "Registration No.", "आय वर्ष": "Income Year",

  // Money
  "रकम": "Amount", "मूल्य": "Value", "जम्मा": "Total", "कुल": "Total", "कुल जम्मा": "Grand Total",
  "जम्मा जम्मी": "Grand Total", "जम्माजम्मी": "Grand Total", "उप जम्मा": "Subtotal", "खुद": "Net",
  "कर": "Tax", "कर रकम": "Tax Amount", "कर योग्य रकम": "Taxable Amount", "करयोग्य रकम": "Taxable Amount",
  "मू.अ.कर": "VAT", "मु.अ.क.": "VAT", "शुल्क": "Fee", "दस्तुर": "Fee", "सेवा शुल्क": "Service Fee",
  "जरिवाना": "Fine", "जरीवाना": "Fine", "विलम्ब शुल्क": "Late Fee", "विलम्ब दस्तुर": "Late Fee",
  "थप दस्तुर": "Additional Fee", "ब्याज": "Interest", "छुट": "Discount", "मिनाहा": "Waived",
  "बाँकी": "Pending", "बाँकी रकम": "Balance Due", "बक्यौता": "Arrears", "बक्यौता रकम": "Arrears Amount",
  "अग्रिम": "Advance", "अग्रिम कर": "Advance Tax", "मौज्दात": "Balance", "आय": "Income",
  "वार्षिक": "Annual", "आम्दानी": "Income", "खर्च": "Expense", "नाफा": "Profit", "नोक्सान": "Loss",
  "कारोबार": "Turnover", "कारोबार रकम": "Turnover Amount", "भुक्तानी": "Payment", "दाखिला": "Deposited",
  "दाखिला रकम": "Deposited Amount", "तिर्नुपर्ने रकम": "Amount Payable", "तिरेको रकम": "Amount Paid",
  "बुझाएको रकम": "Amount Paid", "कर कट्टी": "Tax Deducted", "नगद": "Cash", "चेक": "Cheque",
  "बैंक": "Bank", "खाता नं.": "Account No.", "भौचर नं.": "Voucher No.", "बिल नं.": "Bill No.",
  "अक्षरमा": "In Words", "अङ्कमा": "In Figures", "अक्षरेपी रु.": "In Words (NPR)",
  "मूल्याङ्कन": "Valuation", "मूल्याङ्कन रकम": "Assessed Value", "करयोग्य मूल्य": "Taxable Value",
  "प्रथम किस्ता": "First Installment", "पहिलो किस्ता": "First Installment",
  "दोस्रो किस्ता": "Second Installment", "द्वितीय किस्ता": "Second Installment",
  "तेस्रो किस्ता": "Third Installment", "तृतीय किस्ता": "Third Installment",
  "अन्तिम किस्ता": "Final Installment", "किस्ता": "Installment",
  "सामाजिक सुरक्षा कर": "Social Security Tax", "पारिश्रमिक कर": "Remuneration Tax",
  "भाडा कर": "Rent Tax", "बहाल कर": "Rent Tax", "घर बहाल कर": "House Rent Tax",
  "घर जग्गा कर": "House and Land Tax", "एकीकृत सम्पत्ति कर": "Integrated Property Tax",
  "व्यवसाय कर": "Business Tax", "सवारी कर": "Vehicle Tax", "सरसफाइ शुल्क": "Sanitation Fee",

  // Status
  "चुक्ता": "Paid", "चुक्ता रकम": "Amount Paid", "कर चुक्ता": "Tax Cleared", "चुक्ता भएको": "Paid",
  "कर चुक्ता भएको": "Tax Cleared", "तिरेको": "Paid", "तिर्न बाँकी": "Unpaid", "नतिरेको": "Unpaid",
  "स्वीकृत": "Approved", "अस्वीकृत": "Rejected", "प्रमाणित": "Certified", "रुजु": "Verified",
  "सदर": "Approved", "बदर": "Cancelled", "रद्द": "Cancelled", "पेश": "Submitted", "छ": "Yes",
  "छैन": "No", "भएको": "Yes", "नभएको": "No", "अन्य": "Other", "ऐ": "Ditto", "ऐ.ऐ.": "Ditto",

  // Land records
  "जग्गा": "Land", "घर": "House", "घर जग्गा": "House and Land", "कि.नं.": "Plot (Kitta) No.",
  "कित्ता": "Plot (Kitta)", "सिट नं.": "Sheet No.", "न.नं.": "Map No.", "नक्सा नं.": "Map No.",
  "मोठ नं.": "Moth (Register) No.", "श्रेस्ता नं.": "Record No.", "पाना नं.": "Page No.",
  "जग्गाको क्षेत्रफल": "Land Area", "जग्गाको प्रकार": "Land Type", "जग्गाधनीको नाम थर": "Landowner Name",
  "मोहीको नाम": "Tenant (Mohi) Name", "मोहीको नाम थर": "Tenant (Mohi) Name", "बाटो": "Road",
  "पूर्व": "East", "पश्चिम": "West", "उत्तर": "North", "दक्षिण": "South", "चार किल्ला": "Boundaries",
  "धानखेत": "Paddy Field", "खेत": "Irrigated Land (Khet)", "पाखो": "Unirrigated Land (Pakho)",
  "आवासीय": "Residential", "व्यावसायिक": "Commercial", "कृषि": "Agricultural",
  "औद्योगिक": "Industrial", "भवन": "Building", "तला": "Storey", "व.मि.": "sq. m", "वर्ग मिटर": "sq. m",
  "वर्ग फिट": "sq. ft", "हस्तान्तरण": "Transfer", "राजीनामा": "Sale Deed", "अंशवण्डा": "Partition",
  "लिखतको किसिम": "Deed Type",

  // People and signatures
  "बाबु": "Father", "आमा": "Mother", "पति": "Husband", "पत्नी": "Wife", "छोरा": "Son", "छोरी": "Daughter",
  "दाजु": "Elder Brother", "भाइ": "Younger Brother", "दिदी": "Elder Sister", "बहिनी": "Younger Sister",
  "बाजे": "Grandfather", "बाजेको नाम": "Grandfather's Name", "सम्पत्ति": "Property", "राजस्व": "Revenue",
  "तथा": "and", "र": "and", "वा": "or",
};

const MAX_TERM_WORDS = 6;

/** Folds spelling and OCR variants that do not change the word: ब/व, short/long vowels, nasal forms. */
function foldTerm(text: string): string {
  return neDigitsToAscii(text)
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF\u093C.,\s]/g, "")
    .replace(/ब/g, "व")
    .replace(/ी/g, "ि")
    .replace(/ू/g, "ु")
    .replace(/ई/g, "इ")
    .replace(/[ङञणनम]्(?=[क-ह])/g, "ं")
    .replace(/ँ/g, "ं");
}

let termsCache: Map<string, string> | null = null;

function getTerms(): Map<string, string> {
  if (termsCache) return termsCache;
  termsCache = new Map();
  for (const [ne, en] of [...Object.entries(NEPALI_LEGAL_GLOSSARY), ...Object.entries(TABLE_TERMS)]) {
    termsCache.set(foldTerm(ne), en);
  }
  return termsCache;
}

const RUPEE_RE = /^(?:रु|रू|रुपैयाँ|रुपैया)\.?$/;
const NUMBER_RE = /^[0-9][0-9,./-]*%?$/;
const TOKEN_RE = /[0-9][0-9,./-]*%?|[\u0900-\u0963\u0970-\u097F\u200C\u200D.]+|[^\s]/g;

function lookup(terms: Map<string, string>, words: string[]): string | undefined {
  const key = foldTerm(words.join(""));
  return terms.get(key) ?? (/(?:को|का|कि)$/.test(key) ? terms.get(key.slice(0, -2)) : undefined);
}

/** Returns the English for a table cell made up only of known terms, or null if any word is unknown. */
export function translateTableTerm(cell: string): string | null {
  const text = neDigitsToAscii(cell).trim();
  if (!/[\u0900-\u0963\u0970-\u097F]/.test(text)) return null;
  const tokens = text.match(TOKEN_RE) ?? [];
  const terms = getTerms();
  const out: string[] = [];

  for (let i = 0; i < tokens.length; ) {
    let used = 0;
    for (let n = Math.min(MAX_TERM_WORDS, tokens.length - i); n > 0 && !used; n--) {
      const span = tokens.slice(i, i + n);
      if (!span.every((t) => /[\u0900-\u0963\u0970-\u097F]/.test(t))) continue;
      const english = lookup(terms, span);
      if (english) {
        out.push(english);
        used = n;
      }
    }
    if (used) {
      i += used;
      continue;
    }
    const token = tokens[i];
    if (RUPEE_RE.test(token)) {
      const inParens = tokens[i - 1] === "(" || tokens.length === 1;
      out.push(inParens || NUMBER_RE.test(tokens[i + 1] ?? "") ? "NPR" : "(NPR)");
    } else if (/[\u0900-\u0963\u0970-\u097F]/.test(token)) {
      return null;
    } else {
      out.push(token === "।" ? "." : token);
    }
    i++;
  }

  return out
    .join(" ")
    .replace(/\s+([,.:;)\]%])/g, "$1")
    .replace(/([([])\s+/g, "$1")
    .replace(/\s*\/\s*(?=\D|$)/g, "/")
    .trim();
}
