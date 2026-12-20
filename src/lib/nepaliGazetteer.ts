/* Nepali Administrative & Legal Gazetteer + Auto-Correction Engine
   Covers all 77 Districts, all 753 Local Levels (Palikas), 150+ Castes/Surnames,
   Common First/Middle Names, Phonetic Devanagari->English Transliteration,
   Bikram Sambat (B.S.) -> Gregorian (A.D.) Date Conversion, NPR -> Words,
   and Nepal Land Area Conversions (Ropani, Bigha & Square Meter systems). */

import rawPalikas from "./data/nepalPalikas.json";

import {
  HISTORICAL_VDC_ALIASES,
  LOCAL_LEVEL_TYPE_LABELS,
  NEPAL_LOCAL_LEVELS,
  type HistoricalVdcAlias,
  type LocalLevelEntry,
  type LocalLevelType,
} from "./nepalLocalLevels";

export {
  HISTORICAL_VDC_ALIASES,
  LOCAL_LEVEL_TYPE_LABELS,
  NEPAL_LOCAL_LEVELS,
  type HistoricalVdcAlias,
  type LocalLevelEntry,
  type LocalLevelType,
};

export interface SnapResult {
  original: string;
  nepali: string;
  english: string;
  snapped: boolean;
  meta?: string;
}

export type NepalRegion = "hill" | "terai";

export interface DistrictEntry {
  ne: string;
  en: string;
  province: string;
  region: NepalRegion;
  aliases?: string[];
}

export type PalikaTier = "MC" | "SMC" | "M" | "RM";

export interface PalikaEntry {
  ne: string;
  en: string;
  tier: PalikaTier;
  district: string;
  aliases?: string[];
}

export const PALIKA_TIER_SUFFIX: Record<PalikaTier, { ne: string; en: string }> = {
  MC: { ne: " महानगरपालिका", en: " Metropolitan City" },
  SMC: { ne: " उपमहानगरपालिका", en: " Sub-Metropolitan City" },
  M: { ne: " नगरपालिका", en: " Municipality" },
  RM: { ne: " गाउँपालिका", en: " Rural Municipality" },
};

export const NEPAL_DISTRICTS: DistrictEntry[] = [
  // Koshi Province
  { ne: "ताप्लेजुङ", en: "Taplejung", province: "Koshi", region: "hill", aliases: ["ताप्लेजुङ्ग"] },
  { ne: "पाँचथर", en: "Panchthar", province: "Koshi", region: "hill" },
  { ne: "इलाम", en: "Ilam", province: "Koshi", region: "hill", aliases: ["ईलाम"] },
  { ne: "झापा", en: "Jhapa", province: "Koshi", region: "terai" },
  { ne: "मोरङ", en: "Morang", province: "Koshi", region: "terai", aliases: ["मोरङ्ग"] },
  { ne: "सुनसरी", en: "Sunsari", province: "Koshi", region: "terai" },
  { ne: "धनकुटा", en: "Dhankuta", province: "Koshi", region: "hill" },
  { ne: "तेह्रथुम", en: "Terhathum", province: "Koshi", region: "hill", aliases: ["तेह्रथुम्"] },
  { ne: "संखुवासभा", en: "Sankhuwasabha", province: "Koshi", region: "hill", aliases: ["सङ्खुवासभा"] },
  { ne: "भोजपुर", en: "Bhojpur", province: "Koshi", region: "hill" },
  { ne: "सोलुखुम्बु", en: "Solukhumbu", province: "Koshi", region: "hill" },
  { ne: "ओखलढुङ्गा", en: "Okhaldhunga", province: "Koshi", region: "hill", aliases: ["ओखलढुंगा"] },
  { ne: "खोटाङ", en: "Khotang", province: "Koshi", region: "hill", aliases: ["खोटाङ्ग"] },
  { ne: "उदयपुर", en: "Udayapur", province: "Koshi", region: "hill" },
  // Madhesh Province
  { ne: "सप्तरी", en: "Saptari", province: "Madhesh", region: "terai" },
  { ne: "सिराहा", en: "Siraha", province: "Madhesh", region: "terai", aliases: ["सिरहा"] },
  { ne: "धनुषा", en: "Dhanusha", province: "Madhesh", region: "terai", aliases: ["धनुसा"] },
  { ne: "महोत्तरी", en: "Mahottari", province: "Madhesh", region: "terai" },
  { ne: "सर्लाही", en: "Sarlahi", province: "Madhesh", region: "terai" },
  { ne: "रौतहट", en: "Rautahat", province: "Madhesh", region: "terai" },
  { ne: "बारा", en: "Bara", province: "Madhesh", region: "terai" },
  { ne: "पर्सा", en: "Parsa", province: "Madhesh", region: "terai" },
  // Bagmati Province
  { ne: "दोलखा", en: "Dolakha", province: "Bagmati", region: "hill" },
  { ne: "सिन्धुपाल्चोक", en: "Sindhupalchok", province: "Bagmati", region: "hill", aliases: ["सिन्धुपाल्चौक"] },
  { ne: "रसुवा", en: "Rasuwa", province: "Bagmati", region: "hill" },
  { ne: "धादिङ", en: "Dhading", province: "Bagmati", region: "hill", aliases: ["धादिङ्ग"] },
  { ne: "नुवाकोट", en: "Nuwakot", province: "Bagmati", region: "hill" },
  { ne: "काठमाडौं", en: "Kathmandu", province: "Bagmati", region: "hill", aliases: ["काठमाण्डौ", "काठमाण्डौं", "काठमाडौ", "काठमान्डौ"] },
  { ne: "भक्तपुर", en: "Bhaktapur", province: "Bagmati", region: "hill" },
  { ne: "ललितपुर", en: "Lalitpur", province: "Bagmati", region: "hill" },
  { ne: "काभ्रेपलाञ्चोक", en: "Kavrepalanchok", province: "Bagmati", region: "hill", aliases: ["काभ्रे", "काभ्रेपलांचोक"] },
  { ne: "रामेछाप", en: "Ramechhap", province: "Bagmati", region: "hill" },
  { ne: "सिन्धुली", en: "Sindhuli", province: "Bagmati", region: "hill" },
  { ne: "मकवानपुर", en: "Makwanpur", province: "Bagmati", region: "hill" },
  { ne: "चितवन", en: "Chitwan", province: "Bagmati", region: "terai", aliases: ["चितौन"] },
  // Gandaki Province
  { ne: "गोरखा", en: "Gorkha", province: "Gandaki", region: "hill" },
  { ne: "मनाङ", en: "Manang", province: "Gandaki", region: "hill" },
  { ne: "मुस्ताङ", en: "Mustang", province: "Gandaki", region: "hill" },
  { ne: "म्याग्दी", en: "Myagdi", province: "Gandaki", region: "hill" },
  { ne: "कास्की", en: "Kaski", province: "Gandaki", region: "hill" },
  { ne: "लमजुङ", en: "Lamjung", province: "Gandaki", region: "hill", aliases: ["लमजुङ्ग"] },
  { ne: "तनहुँ", en: "Tanahun", province: "Gandaki", region: "hill", aliases: ["तनहु"] },
  { ne: "नवलपुर", en: "Nawalpur", province: "Gandaki", region: "terai", aliases: ["नवलपरासी पूर्व"] },
  { ne: "स्याङ्जा", en: "Syangja", province: "Gandaki", region: "hill", aliases: ["स्यांजा"] },
  { ne: "पर्वत", en: "Parbat", province: "Gandaki", region: "hill" },
  { ne: "बागलुङ", en: "Baglung", province: "Gandaki", region: "hill", aliases: ["वागलुङ", "बाग्लुङ"] },
  // Lumbini Province
  { ne: "रुकुम पूर्व", en: "Eastern Rukum", province: "Lumbini", region: "hill", aliases: ["रुकुम", "पूर्वी रुकुम", "पूर्वी रूकुम", "रूकुम पूर्व"] },
  { ne: "रोल्पा", en: "Rolpa", province: "Lumbini", region: "hill" },
  { ne: "प्यूठान", en: "Pyuthan", province: "Lumbini", region: "hill", aliases: ["प्युठान"] },
  { ne: "गुल्मी", en: "Gulmi", province: "Lumbini", region: "hill" },
  { ne: "अर्घाखाँची", en: "Arghakhanchi", province: "Lumbini", region: "hill" },
  { ne: "पाल्पा", en: "Palpa", province: "Lumbini", region: "hill" },
  { ne: "नवलपरासी", en: "Nawalparasi", province: "Lumbini", region: "terai", aliases: ["नवलपरासी पश्चिम", "परासी"] },
  { ne: "रूपन्देही", en: "Rupandehi", province: "Lumbini", region: "terai", aliases: ["रुपन्देही"] },
  { ne: "कपिलवस्तु", en: "Kapilvastu", province: "Lumbini", region: "terai" },
  { ne: "दाङ", en: "Dang", province: "Lumbini", region: "terai", aliases: ["दाङ्ग"] },
  { ne: "बाँके", en: "Banke", province: "Lumbini", region: "terai", aliases: ["बांके"] },
  { ne: "बर्दिया", en: "Bardiya", province: "Lumbini", region: "terai" },
  // Karnali Province
  { ne: "डोल्पा", en: "Dolpa", province: "Karnali", region: "hill" },
  { ne: "मुगु", en: "Mugu", province: "Karnali", region: "hill" },
  { ne: "हुम्ला", en: "Humla", province: "Karnali", region: "hill" },
  { ne: "जुम्ला", en: "Jumla", province: "Karnali", region: "hill" },
  { ne: "कालिकोट", en: "Kalikot", province: "Karnali", region: "hill" },
  { ne: "दैलेख", en: "Dailekh", province: "Karnali", region: "hill" },
  { ne: "जाजरकोट", en: "Jajarkot", province: "Karnali", region: "hill" },
  { ne: "रुकुम पश्चिम", en: "Western Rukum", province: "Karnali", region: "hill", aliases: ["पश्चिम रुकुम", "पश्चिमी रुकुम", "रूकुम पश्चिम"] },
  { ne: "सल्यान", en: "Salyan", province: "Karnali", region: "hill" },
  { ne: "सुर्खेत", en: "Surkhet", province: "Karnali", region: "hill" },
  // Sudurpashchim Province
  { ne: "बाजुरा", en: "Bajura", province: "Sudurpashchim", region: "hill" },
  { ne: "बझाङ", en: "Bajhang", province: "Sudurpashchim", region: "hill" },
  { ne: "दार्चुला", en: "Darchula", province: "Sudurpashchim", region: "hill" },
  { ne: "बैतडी", en: "Baitadi", province: "Sudurpashchim", region: "hill" },
  { ne: "डडेल्धुरा", en: "Dadeldhura", province: "Sudurpashchim", region: "hill" },
  { ne: "डोटी", en: "Doti", province: "Sudurpashchim", region: "hill" },
  { ne: "अछाम", en: "Achham", province: "Sudurpashchim", region: "hill" },
  { ne: "कैलाली", en: "Kailali", province: "Sudurpashchim", region: "terai" },
  { ne: "कञ्चनपुर", en: "Kanchanpur", province: "Sudurpashchim", region: "terai", aliases: ["कंचनपुर"] },
];

export const NEPAL_PALIKAS: readonly PalikaEntry[] = rawPalikas as PalikaEntry[];

/** Complete map of all 753 official Nepali local levels + spelling variants + historical VDC aliases. */
export const NEPAL_MUNICIPALITIES: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const p of NEPAL_PALIKAS) {
    if (!map[p.ne]) map[p.ne] = p.en;
    if (p.aliases) {
      for (const a of p.aliases) {
        if (!map[a]) map[a] = p.en;
      }
    }
  }
  for (const vdc of HISTORICAL_VDC_ALIASES) {
    if (!map[vdc.ne]) map[vdc.ne] = vdc.en;
    if (vdc.aliases) {
      for (const a of vdc.aliases) {
        if (!map[a]) map[a] = vdc.en;
      }
    }
  }
  return map;
})();

const DISTRICT_BY_EN = new Map<string, DistrictEntry>(
  NEPAL_DISTRICTS.map((d) => [d.en.toLowerCase(), d])
);

function normDevaKey(s: string): string {
  return s
    .normalize("NFC")
    .replace(/व/g, "ब")
    .replace(/[शष]/g, "स")
    .replace(/ण/g, "न")
    .replace(/ी/g, "ि")
    .replace(/ू/g, "ु")
    .replace(/ई/g, "इ")
    .replace(/ऊ/g, "उ")
    .replace(/[ँं]/g, "ं")
    .replace(/[\s.:：,।\-–—]+/g, "")
    .toLowerCase();
}

function normEnKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const PALIKA_BY_NORM_NE = new Map<string, PalikaEntry[]>();
const PALIKA_BY_NORM_EN = new Map<string, PalikaEntry[]>();
const PALIKAS_BY_DISTRICT = new Map<string, PalikaEntry[]>();
const VDC_BY_NORM_NE = new Map<string, HistoricalVdcAlias[]>();
const VDC_BY_NORM_EN = new Map<string, HistoricalVdcAlias[]>();
const VDCS_BY_DISTRICT = new Map<string, HistoricalVdcAlias[]>();

for (const p of NEPAL_PALIKAS) {
  const addNe = (key: string) => {
    const k = normDevaKey(key);
    let arr = PALIKA_BY_NORM_NE.get(k);
    if (!arr) {
      arr = [];
      PALIKA_BY_NORM_NE.set(k, arr);
    }
    if (!arr.includes(p)) arr.push(p);
  };
  addNe(p.ne);
  if (p.aliases) {
    for (const a of p.aliases) addNe(a);
  }

  const enK = normEnKey(p.en);
  let enArr = PALIKA_BY_NORM_EN.get(enK);
  if (!enArr) {
    enArr = [];
    PALIKA_BY_NORM_EN.set(enK, enArr);
  }
  if (!enArr.includes(p)) enArr.push(p);

  const distK = p.district.toLowerCase();
  let distArr = PALIKAS_BY_DISTRICT.get(distK);
  if (!distArr) {
    distArr = [];
    PALIKAS_BY_DISTRICT.set(distK, distArr);
  }
  distArr.push(p);
}

for (const vdc of HISTORICAL_VDC_ALIASES) {
  const addVdcNe = (key: string) => {
    const k = normDevaKey(key);
    let arr = VDC_BY_NORM_NE.get(k);
    if (!arr) {
      arr = [];
      VDC_BY_NORM_NE.set(k, arr);
    }
    if (!arr.includes(vdc)) arr.push(vdc);
  };
  addVdcNe(vdc.ne);
  if (vdc.aliases) {
    for (const a of vdc.aliases) addVdcNe(a);
  }

  const enK = normEnKey(vdc.en);
  let enArr = VDC_BY_NORM_EN.get(enK);
  if (!enArr) {
    enArr = [];
    VDC_BY_NORM_EN.set(enK, enArr);
  }
  if (!enArr.includes(vdc)) enArr.push(vdc);

  const distK = vdc.district.toLowerCase();
  let distArr = VDCS_BY_DISTRICT.get(distK);
  if (!distArr) {
    distArr = [];
    VDCS_BY_DISTRICT.set(distK, distArr);
  }
  distArr.push(vdc);
}

export const NEPAL_CASTES: Record<string, string> = {
  "श्रेष्ठ": "Shrestha",
  "अधिकारी": "Adhikari",
  "थापा": "Thapa",
  "गुरुङ": "Gurung",
  "तामाङ": "Tamang",
  "राई": "Rai",
  "लिम्बु": "Limbu",
  "मगर": "Magar",
  "खड्का": "Khadka",
  "पौडेल": "Poudel",
  "पौड्याल": "Paudyal",
  "आचार्य": "Acharya",
  "उप्रेती": "Upreti",
  "न्यौपाने": "Neupane",
  "शर्मा": "Sharma",
  "बस्नेत": "Basnet",
  "बस्न्यात": "Basnyat",
  "हमाल": "Hamal",
  "कार्की": "Karki",
  "भट्टराई": "Bhattarai",
  "दाहाल": "Dahal",
  "कोइराला": "Koirala",
  "नेपाल": "Nepal",
  "खत्री": "Khatri",
  "के.सी.": "K.C.",
  "केसी": "K.C.",
  "महत": "Mahat",
  "चन्द": "Chand",
  "शाही": "Shahi",
  "राणा": "Rana",
  "मल्ल": "Malla",
  "प्रजापति": "Prajapati",
  "महर्जन": "Maharjan",
  "शाक्य": "Shakya",
  "बज्राचार्य": "Bajracharya",
  "तुलाधर": "Tuladhar",
  "मानन्धर": "Manandhar",
  "राजभण्डारी": "Rajbhandari",
  "प्रधानाङ्ग": "Pradhananga",
  "प्रधान": "Pradhan",
  "जोशी": "Joshi",
  "अमात्य": "Amatya",
  "ताम्राकार": "Tamrakar",
  "कंसाकार": "Kansakar",
  "यादव": "Yadav",
  "झा": "Jha",
  "मिश्र": "Mishra",
  "थारु": "Tharu",
  "चौधरी": "Chaudhary",
  "साह": "Sah",
  "शाह": "Shah",
  "गुप्ता": "Gupta",
  "अग्रवाल": "Agrawal",
  "बिश्वकर्मा": "Bishwakarma",
  "विश्वकर्मा": "Bishwakarma",
  "परियार": "Pariyar",
  "नेपाली": "Nepali",
  "सार्की": "Sarki",
  "गौतम": "Gautam",
  "तिवारी": "Tiwari",
  "सुवेदी": "Subedi",
  "ढकाल": "Dhakal",
  "रिजाल": "Rijal",
  "पोखरेल": "Pokhrel",
  "पोख्रेल": "Pokhrel",
  "खनाल": "Khanal",
  "भण्डारी": "Bhandari",
  "लामा": "Lama",
  "शेर्पा": "Sherpa",
  "घिमिरे": "Ghimire",
  "पाण्डे": "Pandey",
  "पाण्डेय": "Pandey",
  "अर्याल": "Aryal",
  "सापकोटा": "Sapkota",
  "रेग्मी": "Regmi",
  "देवकोटा": "Devkota",
  "बराल": "Baral",
  "बिष्ट": "Bista",
  "विष्ट": "Bista",
  "बोहरा": "Bohara",
  "रोकाया": "Rokaya",
  "रोका": "Roka",
  "पन्त": "Pant",
  "भट्ट": "Bhatta",
  "ओझा": "Ojha",
  "रावल": "Rawal",
  "खतिवडा": "Khatiwada",
  "दुबे": "Dubey",
  "चटौत": "Chataut",
  "बोगटी": "Bogati",
  "साउद": "Saud",
  "बडाल": "Badal",
  "कुँवर": "Kunwar",
  "राउत": "Raut",
  "सिंह": "Singh",
  "गिरि": "Giri",
  "पुरी": "Puri",
  "भारती": "Bharati",
  "सन्यासी": "Sanyasi",
  "खरेल": "Kharel",
  "तिमिल्सिना": "Timilsina",
  "तिम्सिना": "Timsina",
  "सिग्देल": "Sigdel",
  "लुइटेल": "Luitel",
  "चापागाईं": "Chapagain",
  "हुमागाईं": "Humagain",
  "बजगाईं": "Bajagain",
  "गुरगाईं": "Guragain",
  "ढुङ्गाना": "Dhungana",
  "ढुङ्गेल": "Dhungel",
  "सिटौला": "Sitaula",
  "निरौला": "Niraula",
  "अछामी": "Achhami",
  "बञ्जारा": "Banjara",
  "खड्गी": "Khadgi",
  "डङ्गोल": "Dangol",
  "सुवाल": "Suwal",
  "मास्के": "Maskey",
  "वैद्य": "Baidya",
  "रञ्जितकार": "Ranjitkar",
  "कायस्थ": "Kayastha",
  "ठाकुर": "Thakur",
  "मण्डल": "Mandal",
  "महतो": "Mahato",
  "पासवान": "Paswan",
  "कुशवाहा": "Kushwaha",
  "तेली": "Teli",
  "कलवार": "Kalwar",
};

const COMMON_FIRST_NAMES: Record<string, string> = {
  "राम": "Ram", "सीता": "Sita", "हरि": "Hari", "गीता": "Gita", "कृष्ण": "Krishna",
  "राधा": "Radha", "बहादुर": "Bahadur", "प्रसाद": "Prasad", "कुमार": "Kumar", "कुमारी": "Kumari",
  "माया": "Maya", "देवी": "Devi", "राज": "Raj", "लाल": "Lal", "मान": "Man",
  "नवराज": "Nawaraj", "सुमन": "Suman", "प्रिया": "Priya", "ममता": "Mamata", "रमेश": "Ramesh",
  "लक्ष्मण": "Laxman", "भेषराज": "Bhesraj", "सक्सेस": "Success", "अभिहाश": "Abihash",
  "आभास": "Aavash", "निकित": "Nikit", "प्रशान्त": "Prashant", "सन्तोष": "Santosh",
  "दीपक": "Deepak", "कविता": "Kavita", "सुनिता": "Sunita", "कमल": "Kamal", "विष्णु": "Bishnu",
  "श्याम": "Shyam", "गोपाल": "Gopal", "सरिता": "Sarita", "अनिता": "Anita", "प्रकाश": "Prakash",
  "सुरेश": "Suresh", "महेश": "Mahesh", "दिनेश": "Dinesh", "गणेश": "Ganesh", "उमेश": "Umesh",
  "राजेश": "Rajesh", "रवि": "Rabi", "अर्जुन": "Arjun", "भीम": "Bhim", "शिव": "Shiva",
  "लक्ष्मी": "Laxmi", "सरस्वती": "Saraswati", "पार्वती": "Parbati", "दुर्गा": "Durga",
  "बिन्दु": "Bindu", "मीना": "Mina", "रीता": "Rita", "निर्मला": "Nirmala", "शान्ति": "Shanti",
  "तारा": "Tara", "चन्द्र": "Chandra", "सूर्य": "Surya", "प्रेम": "Prem", "नारायण": "Narayan",
  "देव": "Dev", "इन्द्र": "Indra", "मोहन": "Mohan", "भक्त": "Bhakta", "तेज": "Tej",
  "दिल": "Dil", "धन": "Dhan", "खड्ग": "Khadga", "पदम": "Padam", "रत्न": "Ratna",
  "पुष्प": "Pushpa", "बिमल": "Bimal", "बिनोद": "Binod", "बिकास": "Bikash", "बिजय": "Bijay",
  "विवेक": "Bibek", "सञ्जय": "Sanjay", "अनिल": "Anil", "सुनील": "Sunil", "मनोज": "Manoj",
  "सरोज": "Saroj", "प्रमोद": "Pramod", "अशोक": "Ashok", "सुदीप": "Sudeep", "सन्दीप": "Sandeep",
};

/** Normalize Devanagari digits (०-९) to standard ASCII digits (0-9). */
export function neDigitsToAscii(s: string): string {
  return s.replace(/[०-९]/g, (ch) => String(ch.charCodeAt(0) - 0x0966));
}

/** Confusion-aware Devanagari normalization (collapses ब/व, श/ष/स, ण/न, ि/ी, ु/ू, ँ/ं). */
function normalizeDeva(s: string): string {
  return s
    .normalize("NFC")
    .replace(/व/g, "ब")
    .replace(/[शष]/g, "स")
    .replace(/ण/g, "न")
    .replace(/ी/g, "ि")
    .replace(/ू/g, "ु")
    .replace(/[ँं]/g, "ं");
}

interface IndexedDistrictCandidate {
  raw: string;
  norm: string;
}

interface IndexedDistrict {
  entry: DistrictEntry;
  enLower: string;
  candidates: IndexedDistrictCandidate[];
}

interface IndexedNameEntry {
  ne: string;
  en: string;
  norm: string;
}

const INDEXED_DISTRICTS: IndexedDistrict[] = NEPAL_DISTRICTS.map((entry) => ({
  entry,
  enLower: entry.en.toLowerCase(),
  candidates: [entry.ne, ...(entry.aliases || [])].map((raw) => ({
    raw,
    norm: normalizeDeva(raw),
  })),
}));

const INDEXED_CASTES: IndexedNameEntry[] = Object.entries(NEPAL_CASTES).map(
  ([ne, en]) => ({ ne, en, norm: normalizeDeva(ne) }),
);

const PALIKA_LENGTH_BUCKETS = new Map<number, Array<{ norm: string; entry: PalikaEntry }>>();
for (const p of NEPAL_PALIKAS) {
  const names = p.aliases ? [p.ne, ...p.aliases] : [p.ne];
  for (const name of names) {
    const norm = normalizeDeva(name);
    let bucket = PALIKA_LENGTH_BUCKETS.get(norm.length);
    if (!bucket) {
      bucket = [];
      PALIKA_LENGTH_BUCKETS.set(norm.length, bucket);
    }
    bucket.push({ norm, entry: p });
  }
}

let dpBuf = new Int32Array(64);

/** Bounded edit distance on pre-normalized Devanagari strings with length pruning and reusable DP buffer. */
function devaDistance(s1: string, s2: string, maxDist: number): number {
  if (maxDist < 0) return maxDist + 1;
  if (s1 === s2) return 0;
  const m = s1.length;
  const n = s2.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;
  if (n + 1 > dpBuf.length) {
    let nextLen = dpBuf.length;
    while (nextLen < n + 1) nextLen *= 2;
    dpBuf = new Int32Array(nextLen);
  }
  const dp = dpBuf;
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    const c1 = s1.charCodeAt(i - 1);
    let prev = dp[0];
    dp[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      const cost = c1 === s2.charCodeAt(j - 1) ? 0 : 1;
      const ins = dp[j] + 1;
      const del = dp[j - 1] + 1;
      const sub = prev + cost;
      const val = ins < del ? (ins < sub ? ins : sub) : (del < sub ? del : sub);
      dp[j] = val;
      if (val < rowMin) rowMin = val;
      prev = tmp;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[n];
}

const PRECOMPOSED_NUKTA_MAP: Record<string, string> = {
  "क़": "क",
  "ख़": "ख",
  "ग़": "ग",
  "ज़": "ज",
  "ड़": "ड",
  "ढ़": "ढ",
  "फ़": "फ",
  "य़": "य",
  "\u0958": "क",
  "\u0959": "ख",
  "\u095A": "ग",
  "\u095B": "ज",
  "\u095C": "ड",
  "\u095D": "ढ",
  "\u095E": "फ",
  "\u095F": "य",
};

function stripDevaNukta(s: string): string {
  return s
    .replace(/[\u0958-\u095F]/g, (ch) => PRECOMPOSED_NUKTA_MAP[ch] ?? ch)
    .replace(/\u093C/g, "");
}

/** Phonetic Devanagari -> Romanized English transliterator for unseen names/places. */
export function transliterateDeva(input: string, options?: { titleCase?: boolean }): string {
  const cons: Record<string, string> = {
    क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "ng",
    च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "ny",
    ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
    त: "t", थ: "th", द: "d", ध: "dh", न: "n",
    प: "p", फ: "ph", ब: "b", भ: "bh", म: "m",
    य: "y", र: "r", ल: "l", व: "w", श: "sh",
    ष: "sh", स: "s", ह: "h",
  };
  const indep: Record<string, string> = {
    अ: "a", आ: "aa", इ: "i", ई: "i", उ: "u", ऊ: "u",
    ऋ: "ri", ए: "e", ऐ: "ai", ओ: "o", औ: "au",
  };
  const matra: Record<string, string> = {
    "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u",
    "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
    "ं": "n", "ँ": "n", "ः": "h",
  };

  const trimmed = input.trim();
  if (!trimmed) return "";

  const words = neDigitsToAscii(trimmed).split(/\s+/);
  let atSentenceStart = true;

  return words
    .map((w) => {
      const sentenceStart = atSentenceStart;
      atSentenceStart = /[.!?।॥]$/.test(w);

      if (!/[\u0900-\u097F]/.test(w)) return w;
      if (COMMON_FIRST_NAMES[w]) return COMMON_FIRST_NAMES[w];
      if (NEPAL_CASTES[w]) return NEPAL_CASTES[w];

      // Peel leading and trailing punctuation before dictionary lookup and phonetic conversion.
      const punctMatch = w.match(
        /^([^A-Za-z0-9\u0900-\u0963\u0966-\u097F]*)(.*?)([^A-Za-z0-9\u0900-\u0963\u0966-\u097F]*)$/
      );
      const prefix = punctMatch ? punctMatch[1] : "";
      const core = punctMatch ? punctMatch[2] : w;
      const suffix = punctMatch ? punctMatch[3] : "";

      if (!core) return w;
      if (!/[\u0900-\u097F]/.test(core)) return `${prefix}${core}${suffix}`;
      if (COMMON_FIRST_NAMES[core]) return `${prefix}${COMMON_FIRST_NAMES[core]}${suffix}`;
      if (NEPAL_CASTES[core]) return `${prefix}${NEPAL_CASTES[core]}${suffix}`;

      const cleanCore = stripDevaNukta(core);
      if (COMMON_FIRST_NAMES[cleanCore]) return `${prefix}${COMMON_FIRST_NAMES[cleanCore]}${suffix}`;
      if (NEPAL_CASTES[cleanCore]) return `${prefix}${NEPAL_CASTES[cleanCore]}${suffix}`;

      let out = "";
      const chars = [...cleanCore];
      for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        const next = chars[i + 1];
        const next2 = chars[i + 2];

        // Handle common Devanagari conjuncts: ज्ञ (gy), क्ष (ksh), त्र (tr).
        let conjunct: string | null = null;
        if (next === "्" && next2) {
          if (c === "ज" && next2 === "ञ") conjunct = "gy";
          else if (c === "क" && next2 === "ष") conjunct = "ksh";
          else if (c === "त" && next2 === "र") conjunct = "tr";
        }

        if (conjunct) {
          out += conjunct;
          const afterConjunct = chars[i + 3];
          if (afterConjunct === "्") {
            i += 3;
          } else if (afterConjunct && matra[afterConjunct]) {
            out += matra[afterConjunct];
            i += 3;
          } else if (i + 2 < chars.length - 1) {
            out += "a";
            i += 2;
          } else {
            i += 2;
          }
          continue;
        }

        if (cons[c]) {
          out += cons[c];
          if (next === "्") {
            i++;
          } else if (next && matra[next]) {
            out += matra[next];
            i++;
          } else if (i < chars.length - 1) {
            out += "a";
          }
        } else if (indep[c]) {
          out += indep[c];
        } else if (matra[c]) {
          out += matra[c];
        } else {
          out += c;
        }
      }

      const shouldCapitalize =
        options?.titleCase === true || (options?.titleCase !== false && sentenceStart);
      const formatted = out ? (shouldCapitalize ? out[0].toUpperCase() + out.slice(1) : out) : "";
      return `${prefix}${formatted}${suffix}`;
    })
    .join(" ");
}

/** Snap a raw OCR district string against all 77 Districts of Nepal. */
export function snapDistrict(raw: string): SnapResult {
  const clean = raw.replace(/जिल्ला|[:：,.\s]+/g, " ").trim();
  if (!clean) return { original: raw, nepali: "", english: "", snapped: false };
  const cleanLower = clean.toLowerCase();

  // Pass 1: Exact match across all 77 districts (Nepali canonical, aliases, or English)
  for (const d of INDEXED_DISTRICTS) {
    if (clean === d.entry.ne) {
      return {
        original: raw,
        nepali: d.entry.ne,
        english: d.entry.en,
        snapped: false,
        meta: `${d.entry.province} Province`,
      };
    }
    if (d.entry.aliases?.some((a) => clean === a)) {
      return {
        original: raw,
        nepali: d.entry.ne,
        english: d.entry.en,
        snapped: true,
        meta: `${d.entry.province} Province`,
      };
    }
    if (cleanLower === d.enLower) {
      return {
        original: raw,
        nepali: d.entry.ne,
        english: d.entry.en,
        snapped: false,
        meta: `${d.entry.province} Province`,
      };
    }
  }

  // Pass 2: Longest substring match across all 77 districts
  let bestSub: DistrictEntry | null = null;
  let bestSubLen = 0;
  for (const d of INDEXED_DISTRICTS) {
    for (const c of d.candidates) {
      if (clean.includes(c.raw) && c.raw.length > bestSubLen) {
        bestSub = d.entry;
        bestSubLen = c.raw.length;
      }
    }
    if (cleanLower.includes(d.enLower) && d.entry.en.length > bestSubLen) {
      bestSub = d.entry;
      bestSubLen = d.entry.en.length;
    }
  }
  if (bestSub) {
    return {
      original: raw,
      nepali: bestSub.ne,
      english: bestSub.en,
      snapped: clean !== bestSub.ne,
      meta: `${bestSub.province} Province`,
    };
  }

  // Pass 3: Bounded edit-distance fallback across all 77 pre-normalized districts
  const cleanNorm = normalizeDeva(clean);
  const threshold = clean.length <= 4 ? 1 : 2;
  let best: DistrictEntry | null = null;
  let bestD = threshold + 1;
  for (const d of INDEXED_DISTRICTS) {
    for (const c of d.candidates) {
      if (bestD > 0) {
        const dist = devaDistance(cleanNorm, c.norm, bestD - 1);
        if (dist < bestD) {
          bestD = dist;
          best = d.entry;
        }
      }
    }
  }
  if (best && bestD <= threshold) {
    return {
      original: raw,
      nepali: best.ne,
      english: best.en,
      snapped: true,
      meta: `${best.province} Province`,
    };
  }
  return { original: raw, nepali: clean, english: transliterateDeva(clean, { titleCase: true }), snapped: false };
}

/**
 * Snap a raw OCR Municipality / Rural Municipality / Historical VDC name against all
 * 753 official Nepali Palikas + historical VDC aliases.
 * Supports optional `districtHint` (Nepali or English) to disambiguate identically named
 * local levels and pre-filters fuzzy candidates by district or token length before running `devaDistance`.
 */
export function snapMunicipality(raw: string, districtHint?: string): SnapResult {
  const clean = raw.trim();
  if (!clean) return { original: raw, nepali: "", english: "", snapped: false };

  let explicitTier: PalikaTier | undefined;
  let isVdc = false;
  let fallbackSuffixEn = "";
  let fallbackSuffixNe = "";

  // IMPORTANT: Check Sub-Metropolitan BEFORE Metropolitan, and Rural Municipality BEFORE Municipality.
  // Abbreviated forms (न.पा., गा.पा., etc.) require word/whitespace boundaries or dots so they never match inside names like धनपालथान.
  const SMC_RE = /(?:उपमहानगरपालिका|(?:^|\s)उ\.?\s*म\.?\s*न\.?\s*पा\.?(?=$|\s|[:：,.])|उ\.\s*म\.\s*न\.\s*पा\.?|\bsub-?metropolitan(?:\s*city)?\b)/i;
  const MC_RE = /(?:महानगरपालिका|(?:^|\s)म\.?\s*न\.?\s*पा\.?(?=$|\s|[:：,.])|म\.\s*न\.\s*पा\.?|\bmetropolitan(?:\s*city)?\b)/i;
  const RM_RE = /(?:गाउँपालिका|(?:^|\s)गा\.?\s*पा\.?(?=$|\s|[:：,.])|गा\.\s*पा\.?|\brural\s*municipality\b)/i;
  const VDC_RE = /(?:गाउँ\s*विकास\s*समिति|(?:^|\s)गा\.?\s*[बव]ि\.?\s*स\.?(?=$|\s|[:：,.])|गा\.\s*[बव]ि\.\s*स\.?|\bv\.?\s*d\.?\s*c\.?\b)/i;
  const M_RE = /(?:नगरपालिका|(?:^|\s)न\.?\s*पा\.?(?=$|\s|[:：,.])|न\.\s*पा\.?|\bmunicipality\b)/i;

  if (SMC_RE.test(clean)) {
    explicitTier = "SMC";
    fallbackSuffixEn = PALIKA_TIER_SUFFIX.SMC.en;
    fallbackSuffixNe = PALIKA_TIER_SUFFIX.SMC.ne;
  } else if (MC_RE.test(clean)) {
    explicitTier = "MC";
    fallbackSuffixEn = PALIKA_TIER_SUFFIX.MC.en;
    fallbackSuffixNe = PALIKA_TIER_SUFFIX.MC.ne;
  } else if (RM_RE.test(clean)) {
    explicitTier = "RM";
    fallbackSuffixEn = PALIKA_TIER_SUFFIX.RM.en;
    fallbackSuffixNe = PALIKA_TIER_SUFFIX.RM.ne;
  } else if (VDC_RE.test(clean)) {
    isVdc = true;
    fallbackSuffixEn = " VDC";
    fallbackSuffixNe = " गा.वि.स.";
  } else if (M_RE.test(clean)) {
    explicitTier = "M";
    fallbackSuffixEn = PALIKA_TIER_SUFFIX.M.en;
    fallbackSuffixNe = PALIKA_TIER_SUFFIX.M.ne;
  }

  const base = clean
    .replace(
      /(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका|गाउँ\s*विकास\s*समिति|(?:^|\s)(?:उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*[बव]ि\.?\s*स\.?|गा\.?\s*पा\.?)(?=$|\s|[:：,.])|उ\.\s*म\.\s*न\.\s*पा\.?|म\.\s*न\.\s*पा\.?|न\.\s*पा\.?|गा\.\s*[बव]ि\.\s*स\.?|गा\.\s*पा\.?|\bsub-?metropolitan(?:\s*city)?\b|\bmetropolitan(?:\s*city)?\b|\brural\s*municipality\b|\bmunicipality\b|\bv\.?\s*d\.?\s*c\.?\b)/gi,
      " "
    )
    .replace(/[:：,.\s]+/g, " ")
    .trim();

  if (!base) return { original: raw, nepali: clean, english: fallbackSuffixEn.trim(), snapped: false };

  // Resolve optional district hint to canonical English district name
  let districtEn = "";
  if (districtHint && districtHint.trim()) {
    const snappedDist = snapDistrict(districtHint);
    if (snappedDist.meta) {
      districtEn = snappedDist.english;
    }
  }

  const pickBest = (cands: PalikaEntry[]): PalikaEntry => {
    let pool = cands;
    if (districtEn) {
      const inDist = pool.filter((p) => p.district === districtEn);
      if (inDist.length > 0) pool = inDist;
    }
    if (pool.length > 1 && explicitTier) {
      const sameTier = pool.filter((p) => p.tier === explicitTier);
      if (sameTier.length > 0) pool = sameTier;
    }
    return pool[0];
  };

  const pickBestVdc = (cands: HistoricalVdcAlias[]): HistoricalVdcAlias => {
    if (districtEn) {
      const inDist = cands.filter((v) => v.district.toLowerCase() === districtEn.toLowerCase());
      if (inDist.length > 0) return inDist[0];
    }
    return cands[0];
  };

  const formatEntry = (entry: PalikaEntry, wasSnapped: boolean): SnapResult => {
    const suffixNe = isVdc ? " गा.वि.स." : PALIKA_TIER_SUFFIX[entry.tier].ne;
    const suffixEn = isVdc ? " VDC" : PALIKA_TIER_SUFFIX[entry.tier].en;
    return {
      original: raw,
      nepali: entry.ne + suffixNe,
      english: entry.en + suffixEn,
      snapped: wasSnapped,
      meta: entry.district,
    };
  };

  const formatVdc = (vdc: HistoricalVdcAlias, wasSnapped: boolean): SnapResult => ({
    original: raw,
    nepali: vdc.ne + fallbackSuffixNe,
    english: vdc.en + fallbackSuffixEn,
    snapped: wasSnapped,
    meta: vdc.district,
  });

  // Step 1: O(1) normalized hash-map lookup (Nepali & English) across official 753 Palikas
  const normNe = normDevaKey(base);
  const exactNe = PALIKA_BY_NORM_NE.get(normNe);
  if (exactNe && exactNe.length > 0) {
    const hasInDist = districtEn && exactNe.some((p) => p.district === districtEn);
    if (!hasInDist && districtEn) {
      const distPool = PALIKAS_BY_DISTRICT.get(districtEn.toLowerCase());
      if (distPool && distPool.length > 0) {
        const baseNormQuick = normalizeDeva(base);
        let bestInDist: PalikaEntry | null = null;
        let bestInDistD = 2;
        for (const p of distPool) {
          const names = p.aliases ? [p.ne, ...p.aliases] : [p.ne];
          for (const name of names) {
            const d = devaDistance(baseNormQuick, normalizeDeva(name), 1);
            if (d < bestInDistD) {
              bestInDistD = d;
              bestInDist = p;
            }
          }
        }
        if (bestInDist && bestInDistD <= 1) {
          const tierMismatch = !isVdc && explicitTier !== undefined && explicitTier !== bestInDist.tier;
          return formatEntry(bestInDist, base !== bestInDist.ne || tierMismatch);
        }
      }
    }
    const chosen = pickBest(exactNe);
    const tierMismatch = !isVdc && explicitTier !== undefined && explicitTier !== chosen.tier;
    return formatEntry(chosen, base !== chosen.ne || tierMismatch);
  }

  // Historical VDC exact Nepali lookup
  const exactVdcNe = VDC_BY_NORM_NE.get(normNe);
  if (exactVdcNe && exactVdcNe.length > 0) {
    const chosen = pickBestVdc(exactVdcNe);
    return formatVdc(chosen, base !== chosen.ne);
  }

  if (/^[A-Za-z0-9\s\-'.]+$/.test(base)) {
    const enK = normEnKey(base);
    const exactEn = PALIKA_BY_NORM_EN.get(enK);
    if (exactEn && exactEn.length > 0) {
      const chosen = pickBest(exactEn);
      const tierMismatch = !isVdc && explicitTier !== undefined && explicitTier !== chosen.tier;
      return formatEntry(chosen, base.toLowerCase() !== chosen.en.toLowerCase() || tierMismatch);
    }
    const exactVdcEn = VDC_BY_NORM_EN.get(enK);
    if (exactVdcEn && exactVdcEn.length > 0) {
      const chosen = pickBestVdc(exactVdcEn);
      return formatVdc(chosen, base.toLowerCase() !== chosen.en.toLowerCase());
    }
  }

  // Step 2: Bounded edit-distance fallback (district-scoped first, then length-bucketed global search)
  const baseNorm = normalizeDeva(base);
  const threshold = base.length <= 4 ? 1 : 2;
  const searchPool = (pool: readonly PalikaEntry[]): { entry: PalikaEntry | null; dist: number } => {
    let bestEntry: PalikaEntry | null = null;
    let bestD = threshold + 1;
    for (const p of pool) {
      const names = p.aliases ? [p.ne, ...p.aliases] : [p.ne];
      for (const name of names) {
        const maxDist = Math.min(bestD, threshold);
        const d = devaDistance(baseNorm, normalizeDeva(name), maxDist);
        if (d < bestD || (d === bestD && bestEntry && explicitTier && p.tier === explicitTier && bestEntry.tier !== explicitTier)) {
          bestD = d;
          bestEntry = p;
          if (bestD === 0) return { entry: bestEntry, dist: 0 };
        }
      }
    }
    return { entry: bestEntry, dist: bestD };
  };

  if (districtEn) {
    const distPool = PALIKAS_BY_DISTRICT.get(districtEn.toLowerCase());
    if (distPool && distPool.length > 0) {
      const localRes = searchPool(distPool);
      if (localRes.entry && localRes.dist <= threshold) {
        return formatEntry(localRes.entry, true);
      }
    }
  }

  let bestGlobal: PalikaEntry | null = null;
  let bestGlobalD = threshold + 1;
  const minLen = Math.max(1, baseNorm.length - threshold);
  const maxLen = baseNorm.length + threshold;
  for (let len = minLen; len <= maxLen; len++) {
    const bucket = PALIKA_LENGTH_BUCKETS.get(len);
    if (!bucket) continue;
    for (const { norm, entry } of bucket) {
      const maxDist = Math.min(bestGlobalD, threshold);
      const d = devaDistance(baseNorm, norm, maxDist);
      if (
        d < bestGlobalD ||
        (d === bestGlobalD && bestGlobal && explicitTier && entry.tier === explicitTier && bestGlobal.tier !== explicitTier)
      ) {
        bestGlobalD = d;
        bestGlobal = entry;
        if (bestGlobalD === 0) break;
      }
    }
    if (bestGlobalD === 0) break;
  }
  if (bestGlobal && bestGlobalD <= threshold) {
    return formatEntry(bestGlobal, true);
  }

  return {
    original: raw,
    nepali: base + fallbackSuffixNe,
    english: transliterateDeva(base, { titleCase: true }) + fallbackSuffixEn,
    snapped: false,
  };
}

/** Snap a Nepali full name (snaps surnames against 150+ Nepali castes + common first/middle names). */
export function snapPersonName(raw: string): SnapResult {
  const clean = raw.replace(/[:：,।]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return { original: raw, nepali: "", english: "", snapped: false };
  const parts = clean.split(" ");
  let snapped = false;
  const neOut: string[] = [];
  const enOut: string[] = [];

  parts.forEach((part, idx) => {
    const isLast = idx === parts.length - 1 && parts.length >= 2;
    if (NEPAL_CASTES[part]) {
      neOut.push(part);
      enOut.push(NEPAL_CASTES[part]);
      return;
    }
    if (COMMON_FIRST_NAMES[part]) {
      neOut.push(part);
      enOut.push(COMMON_FIRST_NAMES[part]);
      return;
    }
    if (isLast && part.length >= 3) {
      const partNorm = normalizeDeva(part);
      const threshold = part.length <= 4 ? 1 : 2;
      let bestNe = "";
      let bestEn = "";
      let bestD = threshold + 1;
      for (const c of INDEXED_CASTES) {
        const d = devaDistance(partNorm, c.norm, bestD - 1);
        if (d < bestD) {
          bestD = d;
          bestNe = c.ne;
          bestEn = c.en;
          if (bestD === 0) break;
        }
      }
      if (bestNe && bestD <= threshold) {
        snapped = true;
        neOut.push(bestNe);
        enOut.push(bestEn);
        return;
      }
    }
    neOut.push(part);
    enOut.push(transliterateDeva(part));
  });

  return {
    original: raw,
    nepali: neOut.join(" "),
    english: enOut.join(" "),
    snapped,
  };
}

/** Exact Nepali Panchanga Bikram Sambat (B.S.) month lengths for 1970 BS – 2100 BS.
 *  Anchored to verified reference date: 2000-01-01 BS = 1943-04-14 AD
 *  (also matches 1970-01-01 = 1913-04-13, 2080-01-01 = 2023-04-14,
 *   2081-01-01 = 2024-04-13, 2082-01-01 = 2025-04-14). */
export const BS_MONTH_DAYS: Record<number, readonly [number, number, number, number, number, number, number, number, number, number, number, number]> = {
  1970: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1971: [31, 31, 32, 31, 32, 30, 30, 29, 30, 29, 30, 30],
  1972: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  1973: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  1974: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1975: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  1976: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  1977: [30, 32, 31, 32, 31, 31, 29, 30, 29, 30, 29, 31],
  1978: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1979: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  1980: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  1981: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
  1982: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1983: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  1984: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  1985: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
  1986: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1987: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  1988: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  1989: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  1990: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1991: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
  1992: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  1993: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  1994: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1995: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
  1996: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  1997: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1998: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  1999: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2000: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2001: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2002: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2003: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2004: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2005: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2006: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2007: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2008: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 29, 31],
  2009: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2010: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2011: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2012: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
  2013: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2014: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2015: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2016: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
  2017: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2018: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2019: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2020: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  2021: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2022: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
  2023: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2024: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  2025: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2026: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2027: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2028: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2029: [31, 31, 32, 31, 32, 30, 30, 29, 30, 29, 30, 30],
  2030: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2031: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2032: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2033: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2034: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2035: [30, 32, 31, 32, 31, 31, 29, 30, 30, 29, 29, 31],
  2036: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2037: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2038: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2039: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
  2040: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2041: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2042: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2043: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
  2044: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2045: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2046: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2047: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  2048: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2049: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
  2050: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2051: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  2052: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2053: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
  2054: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2055: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2056: [31, 31, 32, 31, 32, 30, 30, 29, 30, 29, 30, 30],
  2057: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2058: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2059: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2060: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2061: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2062: [30, 32, 31, 32, 31, 31, 29, 30, 29, 30, 29, 31],
  2063: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2064: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2065: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2066: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 29, 31],
  2067: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2068: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2069: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2070: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
  2071: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2072: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2073: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2074: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  2075: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2076: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
  2077: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2078: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
  2079: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2080: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
  2081: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2082: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2083: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2084: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2085: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2086: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2087: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2088: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2089: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
  2090: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2091: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2092: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2093: [30, 32, 31, 32, 31, 31, 29, 30, 29, 30, 29, 31],
  2094: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2095: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2096: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
  2097: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 29, 31],
  2098: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2099: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
  2100: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
};

const BS_MIN_YEAR = 1970;
const BS_MAX_YEAR = 2100;
const BS_ANCHOR_YEAR = 2000;
// 2000-01-01 BS === 1943-04-14 AD (UTC)
const BS_ANCHOR_AD_UTC = Date.UTC(1943, 3, 14);

export const BS_MONTH_NAMES = [
  "Baisakh",
  "Jestha",
  "Ashadh",
  "Shrawan",
  "Bhadra",
  "Ashwin",
  "Kartik",
  "Mangsir",
  "Poush",
  "Magh",
  "Falgun",
  "Chaitra",
] as const;

const AD_MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const AD_MONTH_LOOKUP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const NE_MONTH_MAP: Record<string, number> = {
  "बैशाख": 1, "वैशाख": 1, "बशाख": 1, "baisakh": 1, "baishakh": 1,
  "जेठ": 2, "जेष्ठ": 2, "ज्येष्ठ": 2, "jestha": 2, "jeth": 2,
  "असार": 3, "अषाढ": 3, "आषाढ": 3, "ashadh": 3, "asar": 3,
  "साउन": 4, "श्रावण": 4, "सावन": 4, "shrawan": 4, "saun": 4,
  "भदौ": 5, "भाद्र": 5, "भद्र": 5, "bhadra": 5, "bhadau": 5,
  "असोज": 6, "आश्विन": 6, "अश्विन": 6, "ashwin": 6, "asoj": 6,
  "कार्तिक": 7, "कात्तिक": 7, "kartik": 7,
  "मंसिर": 8, "मङ्सिर": 8, "मार्ग": 8, "मार्गशीर्ष": 8, "mangsir": 8,
  "पुष": 9, "पुस": 9, "पौष": 9, "poush": 9, "push": 9,
  "माघ": 10, "magh": 10,
  "फागुन": 11, "फाल्गुन": 11, "falgun": 11, "fagun": 11,
  "चैत": 12, "चैत्र": 12, "chaitra": 12, "chait": 12,
};

export interface ParsedBsDate {
  year: number;
  month: number;
  monthName: string;
  day: number;
  iso: string;
  formatted: string;
}

export interface ParsedAdDate {
  year: number;
  month: number;
  day: number;
}

const BS_UNAMBIGUOUS_YEAR_MIN = 2036;
const EXPLICIT_AD_MARKER = /(?<![A-Za-z])(?:A\.?\s*D\.?|C\.?\s*E\.?)(?![A-Za-z])|ई\.?\s*सं\.?/i;
const EXPLICIT_BS_MARKER =
  /(?<![A-Za-z])B\.?\s*S\.?(?![A-Za-z])|वि\.?\s*सं\.?|बि\.?\s*सं\.?|साल|महिना|गते|बैशाख|वैशाख|जेठ|जेष्ठ|असार|आषाढ|साउन|श्रावण|भदौ|भाद्र|असोज|आश्विन|कार्तिक|कात्तिक|मंसिर|मङ्सिर|पुष|पुस|पौष|माघ|फागुन|फाल्गुन|चैत|चैत्र|\b(?:baisakh|baishakh|jestha|jeth|ashadh|asar|shrawan|saun|bhadra|bhadau|ashwin|asoj|kartik|mangsir|poush|push|magh|falgun|fagun|chaitra|chait)\b/i;

/**
 * Determines whether a date expression should be treated as Bikram Sambat (B.S.)
 * rather than Gregorian (A.D.) during automatic conversion.
 * - Preserves dates with explicit A.D./C.E. markers.
 * - Converts dates using Devanagari digits, explicit B.S. markers, or years >= 2036.
 * - Preserves bare ASCII Gregorian years (e.g. 1999-08-27, 2024-05-15) without B.S. context.
 */
export function isLikelyBsDate(dateText: string, surroundingContext = ""): boolean {
  const combined = surroundingContext ? `${surroundingContext} ${dateText}` : dateText;
  if (EXPLICIT_AD_MARKER.test(dateText) || (surroundingContext && EXPLICIT_AD_MARKER.test(surroundingContext))) {
    return false;
  }
  if (/[०-९]/.test(dateText)) {
    return true;
  }
  if (EXPLICIT_BS_MARKER.test(combined)) {
    return true;
  }
  const yearMatch = neDigitsToAscii(dateText).match(/\b(19\d{2}|20\d{2}|2100)\b/);
  if (yearMatch) {
    const year = parseInt(yearMatch[1], 10);
    if (year >= BS_UNAMBIGUOUS_YEAR_MIN) return true;
  }
  return false;
}

/** Parse a Nepali Bikram Sambat (B.S.) date (numeric or handwritten साल/महिना/गते) into validated structured parts. */
export function parseBsDate(bsInput: string): ParsedBsDate | null {
  const asciiRaw = neDigitsToAscii(bsInput);
  let by = 0, bm = 0, bd = 0;

  // Pattern 1: Numeric YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
  const m = asciiRaw.match(/(19\d{2}|20\d{2}|2100)\s*[/\-.,:]\s*(\d{1,2})\s*[/\-.,:]\s*(\d{1,2})/);
  if (m) {
    by = parseInt(m[1], 10);
    bm = parseInt(m[2], 10);
    bd = parseInt(m[3], 10);
  } else {
    // Pattern 2: Handwritten Nepali format ("साल २०५६ महिना साउन गते ०५", "साल २०५६ महिना ०४ गते ०५", or "२०५६ साउन ०५")
    const ym = asciiRaw.match(/(19\d{2}|20\d{2}|2100)/);
    if (ym) {
      by = parseInt(ym[1], 10);
      let rest = asciiRaw.replace(ym[1], " ");
      const low = asciiRaw.toLowerCase();

      // Try named Nepali/English month first
      for (const [k, v] of Object.entries(NE_MONTH_MAP)) {
        if (low.includes(k)) {
          bm = v;
          break;
        }
      }

      // Try labeled numeric month ("महिना ०४" / "महिना: 4")
      if (!bm) {
        const mm = rest.match(/महिना\s*[:：\-]?\s*(0?[1-9]|1[0-2])\b/);
        if (mm) {
          bm = parseInt(mm[1], 10);
          rest = rest.replace(mm[0], " ");
        }
      }

      // Try labeled day ("गते ०५" / "गते: 5")
      const gateMatch = rest.match(/गते\s*[:：\-]?\s*(0?[1-9]|[12]\d|3[0-2])\b/);
      if (gateMatch) {
        bd = parseInt(gateMatch[1], 10);
      } else if (bm) {
        // Remaining standalone day token (supports zero-padded 01-09 through 32)
        const dm = rest.match(/\b(0?[1-9]|[12]\d|3[0-2])\b/);
        if (dm) bd = parseInt(dm[1], 10);
      } else {
        // Space-separated numeric "YYYY MM DD" fallback
        const spaceYmd = asciiRaw.match(/(19\d{2}|20\d{2}|2100)\s+(0?[1-9]|1[0-2])\s+(0?[1-9]|[12]\d|3[0-2])\b/);
        if (spaceYmd) {
          bm = parseInt(spaceYmd[2], 10);
          bd = parseInt(spaceYmd[3], 10);
        }
      }
    }
  }

  if (!by || !bm || !bd) return null;
  if (by < BS_MIN_YEAR || by > BS_MAX_YEAR || bm < 1 || bm > 12) return null;

  const yearMonths = BS_MONTH_DAYS[by];
  if (!yearMonths || bd < 1 || bd > yearMonths[bm - 1]) return null;

  const iso = `${by}-${String(bm).padStart(2, "0")}-${String(bd).padStart(2, "0")}`;
  return {
    year: by,
    month: bm,
    monthName: BS_MONTH_NAMES[bm - 1],
    day: bd,
    iso,
    formatted: `${iso} B.S.`,
  };
}

/** Parse a Gregorian (A.D.) date string ("January 29, 2001 A.D.", "2001-JAN-29 A.D.", "2001-01-29") into canonical parts. */
export function parseAdDate(adInput: string): ParsedAdDate | null {
  const s = neDigitsToAscii(adInput).trim();
  if (!s) return null;

  const iso = s.match(/(\d{4})[-/.](\d{1,2}|[A-Za-z]{3,})[-/.](\d{1,2})/);
  if (iso) {
    const year = parseInt(iso[1], 10);
    const month = /^\d+$/.test(iso[2])
      ? parseInt(iso[2], 10)
      : AD_MONTH_LOOKUP[iso[2].toLowerCase()] ?? 0;
    const day = parseInt(iso[3], 10);
    if (year && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  const named = s.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (named) {
    const month = AD_MONTH_LOOKUP[named[1].toLowerCase()] ?? 0;
    const day = parseInt(named[2], 10);
    const year = parseInt(named[3], 10);
    if (year && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  return null;
}

export function bsToAd(bsInput: string): string {
  const parsed = parseBsDate(bsInput);
  if (!parsed) return "";

  const { year: by, month: bm, day: bd } = parsed;
  const yearMonths = BS_MONTH_DAYS[by];

  let dayOffset = 0;
  if (by >= BS_ANCHOR_YEAR) {
    for (let y = BS_ANCHOR_YEAR; y < by; y++) {
      const ym = BS_MONTH_DAYS[y];
      for (let i = 0; i < 12; i++) dayOffset += ym[i];
    }
  } else {
    for (let y = by; y < BS_ANCHOR_YEAR; y++) {
      const ym = BS_MONTH_DAYS[y];
      for (let i = 0; i < 12; i++) dayOffset -= ym[i];
    }
  }
  for (let i = 0; i < bm - 1; i++) dayOffset += yearMonths[i];
  dayOffset += bd - 1;

  const dt = new Date(BS_ANCHOR_AD_UTC);
  dt.setUTCDate(dt.getUTCDate() + dayOffset);

  return `${AD_MONTH_NAMES[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${dt.getUTCFullYear()} A.D.`;
}

/** Format a B.S. date input alongside its Gregorian A.D. date (or override A.D. date) in clean English. */
export function formatBsDateWithAd(bsInput: string, adOverride?: string): string {
  const parsed = parseBsDate(bsInput);
  const ad = (adOverride || "").trim() || (parsed ? bsToAd(bsInput) : "");
  if (parsed && ad) return `${parsed.formatted} (${ad})`;
  if (parsed) return parsed.formatted;
  if (ad) return ad;
  const ascii = neDigitsToAscii(bsInput).trim();
  return /[\u0900-\u097F]/.test(ascii) ? transliterateDeva(ascii) : ascii;
}

/** Convert NPR numeric amount to official English legal words. */
export function nprToWords(amountStr: string): string {
  const stripped = neDigitsToAscii(amountStr)
    .replace(/(?:रुपैयाँ|रुपैया|रु\.?|NRs\.?|Rs\.?|NPR\.?)/gi, "")
    .replace(/\/-.*$/, "")
    .replace(/,/g, "")
    .trim();
  const cleaned = stripped.replace(/[^\d.]/g, "").replace(/^\.+/, "");
  const num = Math.floor(parseFloat(cleaned));
  if (!Number.isFinite(num) || num <= 0) return "";
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const under1000 = (n: number): string => {
    if (n === 0) return "";
    if (n < 20) return ones[n];
    if (n < 100) return `${tens[Math.floor(n / 10)]}${n % 10 ? " " + ones[n % 10] : ""}`;
    return `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? " " + under1000(n % 100) : ""}`;
  };

  let n = num;
  const parts: string[] = [];
  if (n >= 10000000) {
    parts.push(`${under1000(Math.floor(n / 10000000))} Crore`);
    n %= 10000000;
  }
  if (n >= 100000) {
    parts.push(`${under1000(Math.floor(n / 100000))} Lakh`);
    n %= 100000;
  }
  if (n >= 1000) {
    parts.push(`${under1000(Math.floor(n / 1000))} Thousand`);
    n %= 1000;
  }
  if (n > 0) parts.push(under1000(n));
  return `Nepalese Rupees ${parts.join(" ")} Only`;
}

export type NepalAreaContext =
  | string
  | {
      district?: string;
      region?: NepalRegion;
    };

function isTeraiAreaContext(context?: NepalAreaContext): boolean {
  if (!context) return false;
  if (typeof context === "string") {
    const low = context.trim().toLowerCase();
    if (low === "terai") return true;
    if (low === "hill") return false;
    const dist = snapDistrict(context);
    if (!dist.meta) return false;
    return DISTRICT_BY_EN.get(dist.english.toLowerCase())?.region === "terai";
  }
  if (context.region) return context.region === "terai";
  if (context.district) {
    const dist = snapDistrict(context.district);
    if (!dist.meta) return false;
    return DISTRICT_BY_EN.get(dist.english.toLowerCase())?.region === "terai";
  }
  return false;
}

/** Convert Nepal Ropani-Aana-Paisa-Dam, Bigha-Kattha-Dhur, OR Square Meter inputs into Sq. Meters & Sq. Feet. */
export function convertNepalArea(areaStr: string, context?: NepalAreaContext): string {
  const s = neDigitsToAscii(areaStr);
  const nums = s.match(/\d+(\.\d+)?/g)?.map(Number) || [];
  if (!nums.length) return "";

  // Explicit square-meter inputs (वर्ग मिटर, व.मि., sq.m, m², m2)
  if (/वर्ग\s*मि(?:टर|\.)?|व\.?\s*मि\.?|sq\.?\s*m(?:eters?|etres?)?\b|m²|m2\b/i.test(areaStr)) {
    const sqm = nums[0];
    if (!Number.isFinite(sqm) || sqm < 0) return "";
    const sqft = sqm * 10.7639;
    return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
  }

  // Explicit Bigha-Kattha-Dhur unit keywords
  if (/बिघा|विघा|कट्ठा|कठ्ठा|धुर|bigha|kattha|katha|dhur/i.test(areaStr)) {
    const [b = 0, k = 0, d = 0] = nums;
    const sqm = b * 6772.63 + k * 338.63 + d * 16.93;
    const sqft = sqm * 10.7639;
    return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
  }

  // Explicit Ropani-Aana-Paisa-Dam unit keywords
  if (/रोपनी|आना|पैसा|दाम|ropani|aana|ana|paisa|dam/i.test(areaStr)) {
    const [r = 0, a = 0, p = 0, dm = 0] = nums;
    const sqm = r * 508.72 + a * 31.8 + p * 7.95 + dm * 1.99;
    const sqft = sqm * 10.7639;
    return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
  }

  // Bare 3-part Terai tuples -> Bigha-Kattha-Dhur
  if (nums.length === 3 && isTeraiAreaContext(context)) {
    const [b = 0, k = 0, d = 0] = nums;
    const sqm = b * 6772.63 + k * 338.63 + d * 16.93;
    const sqft = sqm * 10.7639;
    return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
  }

  // Default Ropani-Aana-Paisa-Dam (4-part tuples or non-Terai tuples)
  if (nums.length >= 2) {
    const [r = 0, a = 0, p = 0, dm = 0] = nums;
    const sqm = r * 508.72 + a * 31.8 + p * 7.95 + dm * 1.99;
    const sqft = sqm * 10.7639;
    return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
  }
  return "";
}
