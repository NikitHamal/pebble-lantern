/* Deterministic Nepali-to-English Legal, Tax, and Administrative Phrase Glossary.
   Applies longest-match phrase replacement with Devanagari word boundaries
   before falling back to phonetic transliteration for unknown proper nouns.
   100% offline, compact, zero network calls. */

import { neDigitsToAscii, transliterateDeva } from "./nepaliGazetteer";

export interface GlossaryMatchResult {
  english: string;
  matchedCount: number;
  hasUntranslatedDevanagari: boolean;
}

/** Flexible regex rules for common Nepali administrative abbreviations (tolerates OCR dot/space/ब-व noise). */
const ABBREVIATION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![\u0900-\u0963\u0966-\u097F])उ\.?\s*म\.?\s*न\.?\s*पा\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Sub-Metropolitan City"],
  [/(?<![\u0900-\u0963\u0966-\u097F])म\.?\s*न\.?\s*पा\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Metropolitan City"],
  [/(?<![\u0900-\u0963\u0966-\u097F])न\.?\s*पा\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Municipality"],
  [/(?<![\u0900-\u0963\u0966-\u097F])गा\.?\s*[बव]ि\.?\s*स\.?(?![\u0900-\u0963\u0966-\u097F])/g, "V.D.C."],
  [/(?<![\u0900-\u0963\u0966-\u097F])गा\.?\s*पा\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Rural Municipality"],
  [/(?<![\u0900-\u0963\u0966-\u097F])[बव]डा\s*नं?\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Ward No."],
  [/(?<![\u0900-\u0963\u0966-\u097F])ना\.?\s*प्र\.?\s*नं\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Citizenship Certificate No."],
  [/(?<![\u0900-\u0963\u0966-\u097F])ना\.?\s*कि\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Citizenship Type"],
  [/(?<![\u0900-\u0963\u0966-\u097F])आ\.?\s*[बव]\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Fiscal Year"],
  [/(?<![\u0900-\u0963\u0966-\u097F])प\.?\s*सं\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Dispatch No."],
  [/(?<![\u0900-\u0963\u0966-\u097F])च\.?\s*नं\.?(?![\u0900-\u0963\u0966-\u097F])/g, "Ref. No."],
  [/(?<![\u0900-\u0963\u0966-\u097F])(?:सि\.?\s*नं|क्र\.?\s*सं)\.?(?![\u0900-\u0963\u0966-\u097F])/g, "S.N."],
];

/** Comprehensive deterministic Nepali -> English legal, tax, land, and administrative glossary. */
export const NEPALI_LEGAL_GLOSSARY: Readonly<Record<string, string>> = {
  // === Statutory & Legal Clauses ===
  "नेपाल नागरिकता ऐन, २०६३ बमोजिम": "pursuant to the Nepal Citizenship Act, 2063 (2006)",
  "आयकर नियमावली, २०५९ को नियम २६ सँग सम्बन्धित": "Related to Rule 26 of the Income Tax Rules, 2059 (2002)",
  "आयकर ऐन, २०५८ बमोजिम": "pursuant to the Income Tax Act, 2058 (2002)",
  "भूमि व्यवस्था, सहकारी तथा गरिबी निवारण मन्त्रालय": "Ministry of Land Management, Cooperatives and Poverty Alleviation",
  "संघीय मामिला तथा सामान्य प्रशासन मन्त्रालय": "Ministry of Federal Affairs and General Administration",
  "भूमि व्यवस्थापन तथा अभिलेख विभाग": "Department of Land Management and Archive",
  "यो प्रमाणपत्र जारी गरिएको छ": "this certificate has been issued",
  "यो सम्झौता लागू हुनेछ": "this agreement shall take effect",
  "दुवै पक्षको सहमतिमा": "by mutual consent of both parties",
  "प्रमाणित गरिन्छ": "is hereby certified",
  "जारी गरिएको छ": "has been issued",
  "निवृत्तिभरण अधिकारपत्र": "Pension Authorization Letter",
  "बक्यौता नरहेको": "No Outstanding Arrears",
  "बक्यौता छैन": "No Outstanding Arrears",
  "कर चुक्ता गरेको": "Tax Cleared",

  // === Government Headers, Ministries, Departments & Offices ===
  "नेपाल सरकार": "Government of Nepal",
  "प्रदेश सरकार": "Provincial Government",
  "स्थानीय सरकार": "Local Government",
  "गृह मन्त्रालय": "Ministry of Home Affairs",
  "अर्थ मन्त्रालय": "Ministry of Finance",
  "परराष्ट्र मन्त्रालय": "Ministry of Foreign Affairs",
  "आन्तरिक राजस्व विभाग": "Inland Revenue Department",
  "नापी विभाग": "Department of Survey",
  "अध्यागमन विभाग": "Department of Immigration",
  "जिल्ला प्रशासन कार्यालय": "District Administration Office",
  "इलाका प्रशासन कार्यालय": "Area Administration Office",
  "आन्तरिक राजस्व कार्यालय": "Inland Revenue Office",
  "करदाता सेवा कार्यालय": "Taxpayer Service Office",
  "मालपोत कार्यालय": "Land Revenue Office",
  "नापी कार्यालय": "Survey Office",
  "नगर कार्यपालिकाको कार्यालय": "Office of the Municipal Executive",
  "गाउँ कार्यपालिकाको कार्यालय": "Office of the Rural Municipal Executive",
  "वडा समितिको कार्यालय": "Ward Committee Office",
  "वडा कार्यालय": "Ward Office",
  "कार्यालय": "Office",
  "राजस्व शाखा": "Revenue Section",
  "कार्यालयको छाप": "Office Seal",

  // === Document Titles ===
  "नेपाली नागरिकताको प्रमाणपत्र": "Nepali Citizenship Certificate",
  "नागरिकताको प्रमाणपत्र": "Citizenship Certificate",
  "जग्गाधनी दर्ता प्रमाण पुर्जा": "Land Ownership Registration Certificate",
  "जग्गाधनी प्रमाण पुर्जा": "Land Ownership Certificate",
  "कर चुक्ता प्रमाणपत्र": "Tax Clearance Certificate",
  "सम्पत्ति तथा भूमिकर रसिद": "Property and Land Revenue Tax Receipt",
  "सम्पत्ति कर रसिद": "Property Tax Receipt",
  "मालपोत रसिद": "Land Revenue Receipt",
  "जन्म दर्ता प्रमाणपत्र": "Birth Registration Certificate",
  "विवाह दर्ता प्रमाणपत्र": "Marriage Registration Certificate",
  "मृत्यु दर्ता प्रमाणपत्र": "Death Registration Certificate",
  "बसाइँसराइ दर्ता प्रमाणपत्र": "Migration Registration Certificate",
  "नाता प्रमाणित प्रमाणपत्र": "Relationship Verification Certificate",
  "स्थायी लेखा नम्बर": "Permanent Account Number (PAN)",
  "स्थायी लेखा नं.": "Permanent Account Number (PAN)",
  "स्थायी लेखा नं": "Permanent Account Number (PAN)",
  "करार सम्झौता": "Contract Agreement",
  "सम्झौता पत्र": "Agreement",
  "पेन्सन पट्टा": "Pension Book",
  "निवृत्तिभरण": "Pension",

  // === Official Designations & Roles ===
  "सहायक प्रमुख जिल्ला अधिकारी": "Assistant Chief District Officer",
  "प्रमुख जिल्ला अधिकारी": "Chief District Officer",
  "प्रमुख प्रशासकीय अधिकृत": "Chief Administrative Officer",
  "प्रशासकीय अधिकृत": "Administrative Officer",
  "प्रमुख कर अधिकृत": "Chief Tax Officer",
  "शाखा अधिकृत": "Section Officer",
  "मालपोत अधिकृत": "Land Revenue Officer",
  "लेखा अधिकृत": "Accounts Officer",
  "कर अधिकृत": "Tax Officer",
  "गाउँपालिका अध्यक्ष": "Rural Municipality Chairperson",
  "वडा अध्यक्ष": "Ward Chairperson",
  "वडा सचिव": "Ward Secretary",
  "नगर प्रमुख": "Mayor",
  "उपप्रमुख": "Deputy Mayor",
  "नायब सुब्बा": "Non-Gazetted First Class Officer",
  "खरिदार": "Non-Gazetted Second Class Officer",
  "जारी गर्ने अधिकारी": "Issuing Officer",
  "प्रमाणित गर्ने अधिकारी": "Certifying Officer",
  "प्रथम पक्ष": "First Party",
  "द्वितीय पक्ष": "Second Party",
  "अधिकृत": "Officer",

  // === Administrative Units & Address Labels ===
  "उपमहानगरपालिका": "Sub-Metropolitan City",
  "महानगरपालिका": "Metropolitan City",
  "नगरपालिका": "Municipality",
  "गाउँपालिका": "Rural Municipality",
  "गाउँ विकास समिति": "V.D.C.",
  "स्थायी बासस्थान": "Permanent Address",
  "स्थायी ठेगाना": "Permanent Address",
  "अस्थायी ठेगाना": "Temporary Address",
  "जन्म स्थान": "Birth Place",
  "ठेगाना": "Address",
  "वडा नम्बर": "Ward No.",
  "जिल्ला": "District",
  "प्रदेश": "Province",
  "अञ्चल": "Zone",
  "टोल": "Tole",

  // === Land Grades & Property Terms ===
  "जग्गाको किसिम": "Land Grade",
  "जग्गाधनीको नाम": "Landowner Name",
  "नक्सा सिट नं.": "Map Sheet No.",
  "नक्सा सिट नं": "Map Sheet No.",
  "कित्ता नं.": "Plot (Kitta) No.",
  "कित्ता नं": "Plot (Kitta) No.",
  "जग्गाधनी": "Landowner",
  "क्षेत्रफल": "Area",
  "अब्बल": "Abal (Grade A)",
  "दोयम": "Doyam (Grade B)",
  "सिम": "Sim (Grade C)",
  "चाहर": "Chahar (Grade D)",
  "रैकर": "Raikar (Freehold)",
  "गुठी": "Guthi (Trust Land)",
  "मोही": "Tenant (Mohi)",
  "रोपनी": "Ropani",
  "आना": "Aana",
  "पैसा": "Paisa",
  "दाम": "Dam",
  "बिघा": "Bigha",
  "कट्ठा": "Kattha",
  "धुर": "Dhur",

  // === Tax, Financial & Document Fields ===
  "प्रमाण पत्र तयार मिति": "Certificate Issue Date",
  "मूल्य अभिवृद्धि कर": "Value Added Tax (VAT)",
  "दाखिला भएको आयकर": "Income Tax Paid",
  "दाखिला आयकर": "Income Tax Paid",
  "पारिश्रमिक आय": "Remuneration Income",
  "करयोग्य आय": "Taxable Income",
  "आर्थिक वर्ष": "Fiscal Year",
  "आर्थिक बर्ष": "Fiscal Year",
  "सम्पत्ति कर": "Property Tax",
  "जम्मा रकम": "Total Amount",
  "कुल रकम": "Total Amount",
  "पत्र संख्या": "Dispatch No.",
  "चलानी नं.": "Ref. No.",
  "चलानी नं": "Ref. No.",
  "रसिद नं.": "Receipt No.",
  "रसिद नं": "Receipt No.",
  "करदाताको नाम": "Taxpayer Name",
  "करदाता": "Taxpayer",
  "भूमिकर": "Land Tax",
  "मालपोत": "Land Revenue",
  "आयकर": "Income Tax",
  "अक्षरेपी": "In Words",
  "जारी मिति": "Issue Date",
  "जन्म मिति": "Date of Birth",
  "प्रिन्ट मिति": "Print Date",
  "दर्ता मिति": "Registration Date",
  "भुक्तानी मिति": "Payment Date",
  "कैफियत": "Remarks",
  "जरिवाना": "Fine",
  "बक्यौता": "Arrears",
  "मिति": "Date",
  "औंठाको छाप": "Thumb Impression",
  "दस्तखत": "Signature",
  "हस्ताक्षर": "Signature",

  // === Personal / Citizenship Attributes ===
  "नागरिकताको किसिम": "Citizenship Type",
  "बाबुको नाम": "Father's Name",
  "आमाको नाम": "Mother's Name",
  "पतिको नाम": "Husband's Name",
  "पत्नीको नाम": "Wife's Name",
  "बाबुको नाम थर": "Father's Full Name",
  "आमाको नाम थर": "Mother's Full Name",
  "पति/पत्नीको नाम थर": "Spouse's Full Name",
  "नाम थर": "Full Name",
  "लिङ्ग": "Sex",
  "वंशज": "Descent",
  "बंशज": "Descent",
  "अंगीकृत": "Naturalized",
  "जन्मसिद्ध": "By Birth",
  "सम्मानार्थ": "Honorary",
  "पुरुष": "Male",
  "पुरूष": "Male",
  "महिला": "Female",

  // === Common Inland Revenue / Tax Office Branches ===
  "नयाँबानेश्वर": "New Baneshwor",
  "नयाबानेश्वर": "New Baneshwor",
  "बानेश्वर": "Baneshwor",
  "बालाजु": "Balaju",
  "चाबहिल": "Chabahil",
  "कलंकी": "Kalanki",
  "पुतलीसडक": "Putalisadak",
  "त्रिपुरेश्वर": "Tripureshwor",
  "महाराजगञ्ज": "Maharajgunj",
  "महाराजगंज": "Maharajgunj",
  "ठमेल": "Thamel",
  "टंगाल": "Tangal",
  "बबरमहल": "Babarmahal",
  "डिल्लीबजार": "Dillibazar",
  "कलंकीस्थान": "Kalankisthan",
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface GlossaryMatcher {
  normalizedGlossary: Record<string, string>;
  glossaryRegex: RegExp;
}

let glossaryMatcherCache: GlossaryMatcher | null = null;

function getGlossaryMatcher(): GlossaryMatcher {
  if (glossaryMatcherCache) return glossaryMatcherCache;
  const normalizedGlossary: Record<string, string> = {};
  for (const [k, v] of Object.entries(NEPALI_LEGAL_GLOSSARY)) {
    normalizedGlossary[neDigitsToAscii(k)] = v;
  }
  const nepaliPostpositions = ["द्वारा", "सम्म", "बाट", "लाई", "को", "का", "की", "मा", "ले"] as const;
  const postpositionPattern = nepaliPostpositions.map(escapeRegExp).join("|");
  const sortedGlossaryKeys = Object.keys(normalizedGlossary).sort((a, b) => b.length - a.length);
  const glossaryRegex = new RegExp(
    `(?<![\\u0900-\\u0963\\u0966-\\u097F])(${sortedGlossaryKeys.map(escapeRegExp).join("|")})(?:(${postpositionPattern}))?(?![\\u0900-\\u0963\\u0966-\\u097F])`,
    "g"
  );
  glossaryMatcherCache = { normalizedGlossary, glossaryRegex };
  return glossaryMatcherCache;
}

/**
 * Applies deterministic longest-match legal & administrative glossary replacement
 * and abbreviation expansion, without transliterating remaining unknown Devanagari words.
 */
export function applyLegalGlossaryOnly(input: string): GlossaryMatchResult {
  if (!input || !input.trim()) {
    return { english: "", matchedCount: 0, hasUntranslatedDevanagari: false };
  }

  const { normalizedGlossary, glossaryRegex } = getGlossaryMatcher();
  let matchedCount = 0;
  let text = neDigitsToAscii(input);

  // 1. Longest-match exact glossary phrases first (so "जिल्ला प्रशासन कार्यालय" matches before "जिल्ला"),
  //    tolerating common attached Nepali case postpositions (e.g. जिल्लाको, करदाताले, कार्यालयबाट).
  text = text.replace(glossaryRegex, (match, key: string) => {
    const replacement = normalizedGlossary[key];
    if (replacement) {
      matchedCount++;
      return replacement;
    }
    return match;
  });

  // 2. Flexible abbreviation rules (e.g. गा.वि.स., न.पा., गा.पा., वडा नं., आ.व.).
  for (const [pattern, replacement] of ABBREVIATION_RULES) {
    text = text.replace(pattern, () => {
      matchedCount++;
      return replacement;
    });
  }

  // Normalize Devanagari danda (।) to period when surrounded by English text.
  if (matchedCount > 0) {
    text = text.replace(/।/g, ".");
  }

  const hasUntranslatedDevanagari = /[\u0900-\u097F]/.test(text);
  return {
    english: text.replace(/\s+/g, " ").replace(/\s+([,.:;])/g, "$1").trim(),
    matchedCount,
    hasUntranslatedDevanagari,
  };
}

/**
 * Translates a Nepali legal, tax, or administrative phrase using longest-match
 * glossary replacement first, then falls back to `transliterateDeva` only for
 * remaining unknown Devanagari tokens (such as unseen proper nouns).
 */
export function translateLegalPhrase(input: string): string {
  const { english, hasUntranslatedDevanagari } = applyLegalGlossaryOnly(input);
  if (!english) return "";
  if (!hasUntranslatedDevanagari) return english;

  // Only transliterate contiguous Devanagari spans so already-translated English phrases stay verbatim.
  return english
    .replace(/[\u0900-\u097F]+(?:\s+[\u0900-\u097F]+)*/g, (devaSpan, offset: number, fullStr: string) => {
      const before = fullStr.slice(0, offset).trimEnd();
      const isSentenceStart = before.length === 0 || /[.!?।॥\n]$/.test(before);
      return transliterateDeva(devaSpan, isSentenceStart ? undefined : { titleCase: false });
    })
    .replace(/\s+/g, " ")
    .replace(/\s+([,.:;])/g, "$1")
    .trim();
}
