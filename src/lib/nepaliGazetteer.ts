/* Nepali Administrative & Legal Gazetteer + Auto-Correction Engine
   Covers all 77 Districts, all 753 Local Levels (Palikas), 150+ Castes/Surnames,
   Common First/Middle Names, Phonetic Devanagari->English Transliteration,
   Bikram Sambat (B.S.) -> Gregorian (A.D.) Date Conversion, NPR -> Words,
   and Nepal Land Area Conversions (Ropani, Bigha & Square Meter systems). */

import rawPalikas from "./data/nepalPalikas.json";
import rawVdcs from "./data/nepalVdcs.json";

import {
  HISTORICAL_VDC_ALIASES,
  LOCAL_LEVEL_TYPE_LABELS,
  NEPAL_LOCAL_LEVELS,
  type HistoricalVdcAlias,
  type LocalLevelEntry,
  type LocalLevelType,
} from "./nepalLocalLevels";

import {
  NEPAL_DISTRICTS,
  type DistrictEntry,
  type NepalRegion,
} from "./nepalDistricts";

export {
  HISTORICAL_VDC_ALIASES,
  LOCAL_LEVEL_TYPE_LABELS,
  NEPAL_DISTRICTS,
  NEPAL_LOCAL_LEVELS,
  type DistrictEntry,
  type HistoricalVdcAlias,
  type LocalLevelEntry,
  type LocalLevelType,
  type NepalRegion,
};

export interface SnapResult {
  original: string;
  nepali: string;
  english: string;
  snapped: boolean;
  meta?: string;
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

export const NEPAL_PALIKAS: readonly PalikaEntry[] = rawPalikas as PalikaEntry[];

let nepalMunicipalitiesCache: Record<string, string> | null = null;

function getNepalMunicipalities(): Record<string, string> {
  if (nepalMunicipalitiesCache) return nepalMunicipalitiesCache;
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
  nepalMunicipalitiesCache = map;
  return map;
}

/** Complete map of all 753 official Nepali local levels + spelling variants + historical VDC aliases (lazily built on first access). */
export const NEPAL_MUNICIPALITIES: Record<string, string> = new Proxy({} as Record<string, string>, {
  get(_target, prop, receiver) {
    return Reflect.get(getNepalMunicipalities(), prop, receiver);
  },
  has(_target, prop) {
    return Reflect.has(getNepalMunicipalities(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(getNepalMunicipalities());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getNepalMunicipalities(), prop);
  },
});

let districtByEnCache: Map<string, DistrictEntry> | null = null;

function getDistrictByEn(): Map<string, DistrictEntry> {
  if (!districtByEnCache) {
    districtByEnCache = new Map<string, DistrictEntry>(
      NEPAL_DISTRICTS.map((d) => [d.en.toLowerCase(), d])
    );
  }
  return districtByEnCache;
}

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

const withoutJoiners = (s: string) => s.replace(/्/g, "");

function normEnKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

interface PalikaLookupIndexes {
  palikaByNormNe: Map<string, PalikaEntry[]>;
  palikaByNormEn: Map<string, PalikaEntry[]>;
  palikasByDistrict: Map<string, PalikaEntry[]>;
  vdcByNormNe: Map<string, HistoricalVdcAlias[]>;
  vdcByNormEn: Map<string, HistoricalVdcAlias[]>;
  vdcsByDistrict: Map<string, HistoricalVdcAlias[]>;
}

interface FormerVdc {
  ne: string;
  en: string;
  key: string;
}

/** Districts split since the V.D.C. list was drawn up, and the name they had in it. */
const FORMER_DISTRICT: Record<string, string> = {
  Nawalpur: "Nawalparasi",
  "Eastern Rukum": "Rukum",
  "Western Rukum": "Rukum",
};

/** Without joiners, so a reph or half letter lost in a poor scan counts as one wrong letter, not two. */
const formerVdcKey = (name: string) => withoutJoiners(normDevaKey(name));

const formerVdcCache = new Map<string, FormerVdc[]>();

/** The V.D.C.s and towns a district had before 2017, which older cards and land papers still name. */
function formerVdcsOf(districtEn: string): FormerVdc[] {
  const cached = formerVdcCache.get(districtEn);
  if (cached) return cached;
  const listed = (rawVdcs as Record<string, Record<string, string>>)[FORMER_DISTRICT[districtEn] ?? districtEn] ?? {};
  const known = HISTORICAL_VDC_ALIASES.filter((v) => v.district === districtEn).flatMap((v) =>
    [v.ne, ...(v.aliases ?? [])].map((ne) => [ne, v.en])
  );
  const byKey = new Map<string, FormerVdc>();
  for (const [ne, en] of [...known, ...Object.entries(listed)]) {
    const key = formerVdcKey(ne);
    if (!byKey.has(key)) byKey.set(key, { ne, en, key });
  }
  const list = [...byKey.values()];
  formerVdcCache.set(districtEn, list);
  return list;
}

/** The one former V.D.C. closest to a reading. Two that are equally close are no answer. */
function nearestFormerVdc(base: string, districtEn: string): { vdc: FormerVdc; dist: number } | null {
  const key = formerVdcKey(base);
  const limit = key.length <= 4 ? 1 : key.length >= 9 ? 3 : 2;
  let best: FormerVdc | null = null;
  let bestD = limit + 1;
  let tied = false;
  for (const vdc of formerVdcsOf(districtEn)) {
    const dist = devaDistance(key, vdc.key, Math.min(bestD, limit));
    if (dist > limit || dist > bestD) continue;
    tied = dist === bestD;
    if (!tied) {
      best = vdc;
      bestD = dist;
    }
  }
  return best && !tied ? { vdc: best, dist: bestD } : null;
}

let palikaIndexesCache: PalikaLookupIndexes | null = null;

function getPalikaIndexes(): PalikaLookupIndexes {
  if (palikaIndexesCache) return palikaIndexesCache;

  const palikaByNormNe = new Map<string, PalikaEntry[]>();
  const palikaByNormEn = new Map<string, PalikaEntry[]>();
  const palikasByDistrict = new Map<string, PalikaEntry[]>();
  const vdcByNormNe = new Map<string, HistoricalVdcAlias[]>();
  const vdcByNormEn = new Map<string, HistoricalVdcAlias[]>();
  const vdcsByDistrict = new Map<string, HistoricalVdcAlias[]>();

  for (const p of NEPAL_PALIKAS) {
    const addNe = (key: string) => {
      const k = normDevaKey(key);
      let arr = palikaByNormNe.get(k);
      if (!arr) {
        arr = [];
        palikaByNormNe.set(k, arr);
      }
      if (!arr.includes(p)) arr.push(p);
    };
    addNe(p.ne);
    if (p.aliases) {
      for (const a of p.aliases) addNe(a);
    }

    const enK = normEnKey(p.en);
    let enArr = palikaByNormEn.get(enK);
    if (!enArr) {
      enArr = [];
      palikaByNormEn.set(enK, enArr);
    }
    if (!enArr.includes(p)) enArr.push(p);

    const distK = p.district.toLowerCase();
    let distArr = palikasByDistrict.get(distK);
    if (!distArr) {
      distArr = [];
      palikasByDistrict.set(distK, distArr);
    }
    distArr.push(p);
  }

  for (const vdc of HISTORICAL_VDC_ALIASES) {
    const addVdcNe = (key: string) => {
      const k = normDevaKey(key);
      let arr = vdcByNormNe.get(k);
      if (!arr) {
        arr = [];
        vdcByNormNe.set(k, arr);
      }
      if (!arr.includes(vdc)) arr.push(vdc);
    };
    addVdcNe(vdc.ne);
    if (vdc.aliases) {
      for (const a of vdc.aliases) addVdcNe(a);
    }

    const enK = normEnKey(vdc.en);
    let enArr = vdcByNormEn.get(enK);
    if (!enArr) {
      enArr = [];
      vdcByNormEn.set(enK, enArr);
    }
    if (!enArr.includes(vdc)) enArr.push(vdc);

    const distK = vdc.district.toLowerCase();
    let distArr = vdcsByDistrict.get(distK);
    if (!distArr) {
      distArr = [];
      vdcsByDistrict.set(distK, distArr);
    }
    distArr.push(vdc);
  }

  palikaIndexesCache = {
    palikaByNormNe,
    palikaByNormEn,
    palikasByDistrict,
    vdcByNormNe,
    vdcByNormEn,
    vdcsByDistrict,
  };
  return palikaIndexesCache;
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
  "लम्साल": "Lamsal",
  "जयसवाल": "Jaiswal",
  "अवाल": "Awal",
  "कटुवाल": "Katuwal",
  "चौलागाई": "Chaulagain",
  "सिलवाल": "Silwal",
  "फुयाल": "Phuyal",
  "प्याकुरेल": "Pyakurel",
  "मैनाली": "Mainali",
  "बस्याल": "Basyal",
  "रसाइली": "Rasaili",
  "कडेल": "Kadel",
  "भुजेल": "Bhujel",
  "कट्टेल": "Kattel",
  "लामिछाने": "Lamichhane",
  "पराजुली": "Parajuli",
  "वस्ती": "Wasti",
  "ओली": "Oli",
  "सेढाई": "Sedhai",
  "गजुरेल": "Gajurel",
  "दुलाल": "Dulal",
  "पुडासैनी": "Pudasaini",
  "लुइँटेल": "Luintel",
  "मरासिनी": "Marasini",
  "भुसाल": "Bhusal",
  "पन्थी": "Panthi",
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
export function normalizeDeva(s: string): string {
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

let indexedDistrictsCache: IndexedDistrict[] | null = null;
function getIndexedDistricts(): IndexedDistrict[] {
  if (!indexedDistrictsCache) {
    indexedDistrictsCache = NEPAL_DISTRICTS.map((entry) => ({
      entry,
      enLower: entry.en.toLowerCase(),
      candidates: [entry.ne, ...(entry.aliases || [])].map((raw) => ({
        raw,
        norm: normalizeDeva(raw),
      })),
    }));
  }
  return indexedDistrictsCache;
}

let indexedCastesCache: IndexedNameEntry[] | null = null;
function getIndexedCastes(): IndexedNameEntry[] {
  if (!indexedCastesCache) {
    indexedCastesCache = Object.entries(NEPAL_CASTES).map(([ne, en]) => ({
      ne,
      en,
      norm: normalizeDeva(ne),
    }));
  }
  return indexedCastesCache;
}

let palikaLengthBucketsCache: Map<number, Array<{ norm: string; entry: PalikaEntry }>> | null = null;
function getPalikaLengthBuckets(): Map<number, Array<{ norm: string; entry: PalikaEntry }>> {
  if (!palikaLengthBucketsCache) {
    const buckets = new Map<number, Array<{ norm: string; entry: PalikaEntry }>>();
    for (const p of NEPAL_PALIKAS) {
      const names = p.aliases ? [p.ne, ...p.aliases] : [p.ne];
      for (const name of names) {
        const norm = normalizeDeva(name);
        let bucket = buckets.get(norm.length);
        if (!bucket) {
          bucket = [];
          buckets.set(norm.length, bucket);
        }
        bucket.push({ norm, entry: p });
      }
    }
    palikaLengthBucketsCache = buckets;
  }
  return palikaLengthBucketsCache;
}

let dpBuf = new Int32Array(64);

/** Bounded edit distance on pre-normalized Devanagari strings with length pruning and reusable DP buffer. */
export function devaDistance(s1: string, s2: string, maxDist: number): number {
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

/** These follow a consonant's own "a" and do not replace it: मंगल is "Mangal". */
const NASAL_OR_BREATH = /[ंँः]/;
const LABIALS = /[पफबभम]/;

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
          } else if (afterConjunct && matra[afterConjunct] && !NASAL_OR_BREATH.test(afterConjunct)) {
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
          } else if (next && matra[next] && !NASAL_OR_BREATH.test(next)) {
            out += matra[next];
            i++;
          } else if (i < chars.length - 1) {
            out += "a";
          }
        } else if (c === "ं" && next && LABIALS.test(next)) {
          out += "m";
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

export interface SnapDistrictOptions {
  /** When true, only Pass 1 exact matches (canonical Nepali, official aliases, or English) are accepted. */
  exactOnly?: boolean;
}

/** Snap a raw OCR district string against all 77 Districts of Nepal. */
export function snapDistrict(raw: string, options?: SnapDistrictOptions): SnapResult {
  const clean = raw.replace(/जिल्ला|[:：,.'"’‘|\s]+/g, " ").trim();
  if (!clean) return { original: raw, nepali: "", english: "", snapped: false };
  const cleanLower = clean.toLowerCase();

  const indexedDistricts = getIndexedDistricts();

  // Pass 1: Exact match across all 77 districts (Nepali canonical, aliases, or English)
  for (const d of indexedDistricts) {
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

  if (options?.exactOnly) {
    return { original: raw, nepali: clean, english: transliterateDeva(clean, { titleCase: true }), snapped: false };
  }

  // Pass 2: Longest substring match across all 77 districts
  let bestSub: DistrictEntry | null = null;
  let bestSubLen = 0;
  for (const d of indexedDistricts) {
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

  // Printed in English, as on the back of a card. Only a single nearest name counts.
  const latin = cleanLower.replace(/[^a-z]/g, "");
  if (latin.length >= 6 && /^[\x00-\x7f]+$/.test(clean)) {
    const near = indexedDistricts
      .map((d) => ({ entry: d.entry, dist: devaDistance(latin, d.enLower, 2) }))
      .filter((d) => d.dist <= 2)
      .sort((x, y) => x.dist - y.dist);
    if (near.length && near[0].dist !== near[1]?.dist) {
      const { ne, en, province } = near[0].entry;
      return { original: raw, nepali: ne, english: en, snapped: true, meta: `${province} Province` };
    }
  }

  // Pass 3: Bounded edit-distance fallback across all 77 pre-normalized districts
  const cleanNorm = normalizeDeva(clean);
  // Long names such as काभ्रेपलाञ्चोक lose several joiners in a poor scan and still have no near neighbour.
  const threshold = clean.length <= 4 ? 1 : clean.length >= 10 ? 3 : 2;
  let best: DistrictEntry | null = null;
  let bestD = threshold + 1;
  for (const d of indexedDistricts) {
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
  const {
    palikaByNormNe,
    palikaByNormEn,
    palikasByDistrict,
    vdcByNormNe,
    vdcByNormEn,
  } = getPalikaIndexes();
  const normNe = normDevaKey(base);
  const exactNe = palikaByNormNe.get(normNe);

  // A name printed as a V.D.C., or with no level at all, can be one that no longer exists. In a known
  // district it wins over today's names unless one of those fits at least as well.
  const former = districtEn && !explicitTier ? nearestFormerVdc(base, districtEn) : null;
  if (former && !exactNe?.some((p) => p.district === districtEn)) {
    const today = (palikasByDistrict.get(districtEn.toLowerCase()) ?? []).some((p) =>
      [p.ne, ...(p.aliases ?? [])].some(
        (name) => devaDistance(normNe, normDevaKey(name), former.dist) <= former.dist
      )
    );
    if (isVdc || former.dist === 0 || !today) {
      return {
        original: raw,
        nepali: (former.dist === 0 ? base : former.vdc.ne) + fallbackSuffixNe,
        english: former.vdc.en + fallbackSuffixEn,
        snapped: former.dist > 0,
        meta: districtEn,
      };
    }
  }
  if (exactNe && exactNe.length > 0) {
    const hasInDist = districtEn && exactNe.some((p) => p.district === districtEn);
    if (!hasInDist && districtEn) {
      const distPool = palikasByDistrict.get(districtEn.toLowerCase());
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
  const exactVdcNe = vdcByNormNe.get(normNe);
  if (exactVdcNe && exactVdcNe.length > 0) {
    const chosen = pickBestVdc(exactVdcNe);
    return formatVdc(chosen, base !== chosen.ne);
  }

  if (/^[A-Za-z0-9\s\-'.]+$/.test(base)) {
    const enK = normEnKey(base);
    const exactEn = palikaByNormEn.get(enK);
    if (exactEn && exactEn.length > 0) {
      const chosen = pickBest(exactEn);
      const tierMismatch = !isVdc && explicitTier !== undefined && explicitTier !== chosen.tier;
      return formatEntry(chosen, base.toLowerCase() !== chosen.en.toLowerCase() || tierMismatch);
    }
    const exactVdcEn = vdcByNormEn.get(enK);
    if (exactVdcEn && exactVdcEn.length > 0) {
      const chosen = pickBestVdc(exactVdcEn);
      return formatVdc(chosen, base.toLowerCase() !== chosen.en.toLowerCase());
    }
  }

  // Without a district, a former V.D.C. read letter for letter is kept rather than turned into the nearest name.
  if (isVdc && !districtEn) {
    const key = formerVdcKey(base);
    const spellings = new Set(
      Object.keys(rawVdcs).flatMap((d) => formerVdcsOf(d).filter((v) => v.key === key).map((v) => v.en))
    );
    if (spellings.size === 1) {
      return { original: raw, nepali: base + fallbackSuffixNe, english: [...spellings][0] + fallbackSuffixEn, snapped: false };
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
    const localRes = searchPool(palikasByDistrict.get(districtEn.toLowerCase()) ?? []);
    if (localRes.entry && localRes.dist <= threshold) {
      return formatEntry(localRes.entry, true);
    }
    // The nearest name in some other district is not what a paper from this one says.
    return {
      original: raw,
      nepali: base + fallbackSuffixNe,
      english: transliterateDeva(base, { titleCase: true }) + fallbackSuffixEn,
      snapped: false,
    };
  }

  let bestGlobal: PalikaEntry | null = null;
  let bestGlobalD = threshold + 1;
  const minLen = Math.max(1, baseNorm.length - threshold);
  const maxLen = baseNorm.length + threshold;
  const palikaLengthBuckets = getPalikaLengthBuckets();
  for (let len = minLen; len <= maxLen; len++) {
    const bucket = palikaLengthBuckets.get(len);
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
    // By far the commonest middle name; nothing else is one letter away from it.
    if (idx > 0 && !isLast && part.length >= 5 && devaDistance(normalizeDeva(part), normalizeDeva("बहादुर"), 1) <= 1) {
      snapped = true;
      neOut.push("बहादुर");
      enOut.push(COMMON_FIRST_NAMES["बहादुर"] ?? "Bahadur");
      return;
    }
    if (isLast && part.length >= 3) {
      // Joiners are left out: a half letter lost in a poor scan is one mistake. A wrong surname is worse than
      // a misspelt one, so two different surnames that are equally close leave the reading as it is.
      const partKey = withoutJoiners(normalizeDeva(part));
      const threshold = partKey.length < 7 ? 1 : 2;
      let bestNe = "";
      let bestEn = "";
      let bestD = threshold + 1;
      let tied = false;
      for (const c of getIndexedCastes()) {
        const d = devaDistance(partKey, withoutJoiners(c.norm), Math.min(bestD, threshold));
        if (d < bestD) {
          bestD = d;
          bestNe = c.ne;
          bestEn = c.en;
          tied = false;
        } else if (d === bestD && c.en !== bestEn) {
          tied = true;
        }
      }
      if (bestNe && bestD <= threshold && !tied) {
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

export const BS_UNAMBIGUOUS_YEAR_MIN = 2036;
const EXPLICIT_AD_MARKER = /(?<![A-Za-z])(?:A\.?\s*D\.?|C\.?\s*E\.?)(?![A-Za-z])|ई\.?\s*सं\.?/i;
const EXPLICIT_BS_MARKER =
  /(?<![A-Za-z])B\.?\s*S\.?(?![A-Za-z])|वि\.?\s*सं\.?|बि\.?\s*सं\.?|साल|महिना|गते|बैशाख|वैशाख|जेठ|जेष्ठ|असार|आषाढ|साउन|श्रावण|भदौ|भाद्र|असोज|आश्विन|कार्तिक|कात्तिक|मंसिर|मङ्सिर|पुष|पुस|पौष|माघ|फागुन|फाल्गुन|चैत|चैत्र|\b(?:baisakh|baishakh|jestha|jeth|ashadh|asar|shrawan|saun|bhadra|bhadau|ashwin|asoj|kartik|mangsir|poush|push|magh|falgun|fagun|chaitra|chait)\b/i;

/**
 * Determines whether a date expression should be treated as Bikram Sambat (B.S.)
 * rather than Gregorian (A.D.) during automatic conversion.
 * - Preserves dates with explicit A.D./C.E. markers (and non-dual A.D.-only context).
 * - For dual-calendar context (containing both B.S. and A.D. markers), falls through to dateText signals.
 * - Converts dates using Devanagari digits, explicit B.S. markers, or years >= 2036.
 * - Preserves bare ASCII Gregorian years (e.g. 1999-08-27, 2024-05-15) without B.S. context.
 */
export function isLikelyBsDate(dateText: string, surroundingContext = ""): boolean {
  if (EXPLICIT_AD_MARKER.test(dateText)) {
    return false;
  }
  const hasContextAdMarker = Boolean(surroundingContext && EXPLICIT_AD_MARKER.test(surroundingContext));
  const hasContextBsMarker = Boolean(surroundingContext && EXPLICIT_BS_MARKER.test(surroundingContext));
  const isDualCalendarContext = hasContextAdMarker && hasContextBsMarker;

  if (hasContextAdMarker && !isDualCalendarContext) {
    return false;
  }
  if (/[०-९]/.test(dateText)) {
    return true;
  }
  if (EXPLICIT_BS_MARKER.test(dateText) || (hasContextBsMarker && !isDualCalendarContext)) {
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
    // Pattern 1b: Bounded numeric DD-MM-YYYY / DD/MM/YYYY / DD.MM.YYYY
    const dmy = asciiRaw.match(
      /(?<!\d)(?<!\d\s*[/\-]\s*)(?<!\d\.)(\d{1,2})\s*[/\-.,:]\s*(\d{1,2})\s*[/\-.,:]\s*(19\d{2}|20\d{2}|2100)(?!\d)(?!\s*[/\-]\s*\d)(?!\.\d)/
    );
    if (dmy) {
      bd = parseInt(dmy[1], 10);
      bm = parseInt(dmy[2], 10);
      by = parseInt(dmy[3], 10);
    } else {
      // Pattern 2: Handwritten Nepali format ("साल २०५६ महिना साउन गते ०५", "साल २०५६ महिना ०४ गते ०५", or "२०५६ साउन ०५")
      const ym = asciiRaw.match(/(19\d{2}|20\d{2}|2100)/);
      if (ym) {
        by = parseInt(ym[1], 10);
        const yearStart = ym.index ?? 0;
        const yearEnd = yearStart + ym[0].length;
        let rest =
          asciiRaw.slice(0, yearStart) +
          " ".repeat(ym[0].length) +
          asciiRaw.slice(yearEnd);
        let daySearchStart = yearEnd;
        const low = asciiRaw.toLowerCase();

        // Try named Nepali/English month first
        for (const [k, v] of Object.entries(NE_MONTH_MAP)) {
          let monthIdx = low.indexOf(k, yearEnd);
          if (monthIdx === -1) monthIdx = low.indexOf(k);
          if (monthIdx !== -1) {
            bm = v;
            daySearchStart = monthIdx + k.length;
            break;
          }
        }

        // Try labeled numeric month ("महिना ०४" / "महिना: 4")
        if (!bm) {
          const mm = rest.match(/महिना\s*[:：\-]?\s*(0?[1-9]|1[0-2])\b/);
          if (mm) {
            bm = parseInt(mm[1], 10);
            const mmStart = mm.index ?? 0;
            const mmEnd = mmStart + mm[0].length;
            daySearchStart = mmEnd;
            rest = rest.slice(0, mmStart) + " ".repeat(mm[0].length) + rest.slice(mmEnd);
          }
        }

        // Try labeled day ("गते ०५" / "गते: 5" or "१५ गते")
        const gateMatch =
          rest.match(/गते\s*[:：\-]?\s*(0?[1-9]|[12]\d|3[0-2])\b/) ??
          rest.match(/\b(0?[1-9]|[12]\d|3[0-2])\s*गते/);
        if (gateMatch) {
          bd = parseInt(gateMatch[1], 10);
        } else if (bm) {
          // Remaining standalone day token after the matched month/year (supports zero-padded 01-09 through 32)
          const dm = rest.slice(daySearchStart).match(/\b(0?[1-9]|[12]\d|3[0-2])\b/);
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

const NPR_PREFIX_RE = /(?:रुपैयाँ|रुपैया|रु\.?|रू\.?|NRs\.?|Rs\.?|NPR\.?)/gi;

/** Format an NPR amount string into canonical "NPR <amount>" without duplicate prefixes or trailing "/-". */
export function formatNprAmount(amountStr: string): string {
  const cleaned = neDigitsToAscii(amountStr)
    .replace(NPR_PREFIX_RE, "")
    .replace(/\/-.*$/, "")
    .replace(/^[\s:]+/, "")
    .trim();
  if (!cleaned || !/\d/.test(cleaned)) return "";
  return `NPR ${cleaned}`;
}

/** Convert NPR numeric amount to official English legal words. */
export function nprToWords(amountStr: string): string {
  const stripped = neDigitsToAscii(amountStr)
    .replace(NPR_PREFIX_RE, "")
    .replace(/\/-.*$/, "")
    .replace(/,/g, "")
    .trim();
  const cleaned = stripped.replace(/[^\d.]/g, "").replace(/^\.+/, "");
  if (!cleaned) return "";

  const [intPart = "", fracPart = ""] = cleaned.split(".");
  let rupees = intPart ? Number(intPart) : 0;
  let paisa = fracPart ? Math.round(Number(`0.${fracPart}`) * 100) : 0;
  if (!Number.isSafeInteger(rupees) || !Number.isFinite(paisa) || rupees < 0 || paisa < 0) {
    return "";
  }
  if (paisa >= 100) {
    rupees += Math.floor(paisa / 100);
    paisa %= 100;
    if (!Number.isSafeInteger(rupees)) return "";
  }
  if (rupees === 0 && paisa === 0) return "";

  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const under1000 = (n: number): string => {
    if (n === 0) return "";
    if (n < 20) return ones[n];
    if (n < 100) return `${tens[Math.floor(n / 10)]}${n % 10 ? " " + ones[n % 10] : ""}`;
    return `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? " " + under1000(n % 100) : ""}`;
  };

  const toSouthAsianWords = (n: number): string => {
    const parts: string[] = [];
    if (n >= 10000000) {
      parts.push(`${toSouthAsianWords(Math.floor(n / 10000000))} Crore`);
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
    return parts.join(" ");
  };

  const segments: string[] = [];
  if (rupees > 0) segments.push(toSouthAsianWords(rupees));
  if (paisa > 0) {
    const paisaWords = `${under1000(paisa)} Paisa`;
    segments.push(rupees > 0 ? `and ${paisaWords}` : paisaWords);
  }
  return `Nepalese Rupees ${segments.join(" ")} Only`;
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
    return getDistrictByEn().get(dist.english.toLowerCase())?.region === "terai";
  }
  if (context.region) return context.region === "terai";
  if (context.district) {
    const dist = snapDistrict(context.district);
    if (!dist.meta) return false;
    return getDistrictByEn().get(dist.english.toLowerCase())?.region === "terai";
  }
  return false;
}

const SQM_AREA_RE = /वर्ग\s*मि(?:टर|\.)?|व\.?\s*मि\.?|sq\.?\s*m(?:eters?|etres?)?\b|m²|m2\b/i;
const BIGHA_UNIT_PATTERN = "बिघा|विघा|कट्ठा|कठ्ठा|धुर|(?<![A-Za-z])(?:bigha|kattha|katha|dhur)\\b";
const ROPANI_UNIT_PATTERN = "रोपनी|आना|पैसा|दाम|(?<![A-Za-z])(?:ropani|aana|ana|paisa|dam)\\b";
const BIGHA_SYSTEM_RE = new RegExp(BIGHA_UNIT_PATTERN, "i");
const ROPANI_SYSTEM_RE = new RegExp(ROPANI_UNIT_PATTERN, "i");

const PRINTED_SQM_RE = /^\s*(\d+(?:-\d+){2,3})\s+([\d,]+\.\d+)\s*$/;

function formatSqmOutput(sqm: number): string {
  const sqft = sqm * 10.7639;
  return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
}

const THOUSANDS_GROUPED_NUM_RE = /(?<!\d)(?:\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:,\d{3})+)(?!\d)/g;

/** Strip thousands-separator commas inside international (3-digit) and South Asian (2-digit) grouped numbers. */
function normalizeAreaThousandsCommas(asciiStr: string): string {
  return asciiStr.replace(THOUSANDS_GROUPED_NUM_RE, (match) => match.replace(/,/g, ""));
}

function parseAreaUnitPairs<T extends string>(
  asciiStr: string,
  unitPattern: string,
  classifyUnit: (rawUnit: string) => T | null,
  createInitial: () => Record<T, number>
): { values: Record<T, number>; count: number } {
  const normalized = normalizeAreaThousandsCommas(asciiStr);
  // Match "<number> <unit>" while skipping numbers that are part of a preceding hyphen/slash/dot tuple.
  const numBeforeRe = new RegExp(
    `(?<!\\d\\s*[-/.]\\s*)(\\d+(?:\\.\\d+)?)\\s*[-]?\\s*(${unitPattern})`,
    "gi"
  );
  // Match "<unit> <number>" while skipping numbers that start a hyphen/slash/dot tuple (e.g. "रोपनी 0-4-2-0").
  const unitBeforeRe = new RegExp(
    `(${unitPattern})\\s*[:\\-]?\\s*(\\d+(?:\\.\\d+)?)(?!\\s*[-/.]\\s*\\d)`,
    "gi"
  );

  const numBeforeValues = createInitial();
  let numBeforeCount = 0;
  for (const m of normalized.matchAll(numBeforeRe)) {
    const num = Number(m[1]);
    const key = classifyUnit(m[2]);
    if (key && Number.isFinite(num)) {
      numBeforeValues[key] += num;
      numBeforeCount++;
    }
  }

  const unitBeforeValues = createInitial();
  let unitBeforeCount = 0;
  for (const m of normalized.matchAll(unitBeforeRe)) {
    const key = classifyUnit(m[1]);
    const num = Number(m[2]);
    if (key && Number.isFinite(num)) {
      unitBeforeValues[key] += num;
      unitBeforeCount++;
    }
  }

  if (numBeforeCount === 0 && unitBeforeCount === 0) {
    return { values: createInitial(), count: 0 };
  }
  return numBeforeCount >= unitBeforeCount
    ? { values: numBeforeValues, count: numBeforeCount }
    : { values: unitBeforeValues, count: unitBeforeCount };
}

/** Convert Nepal Ropani-Aana-Paisa-Dam, Bigha-Kattha-Dhur, OR Square Meter inputs into Sq. Meters & Sq. Feet. */
export function convertNepalArea(areaStr: string, context?: NepalAreaContext): string {
  const s = normalizeAreaThousandsCommas(neDigitsToAscii(areaStr));
  const nums = s.match(/\d+(\.\d+)?/g)?.map(Number) || [];
  if (!nums.length) return "";

  // Explicit square-meter inputs (वर्ग मिटर, व.मि., sq.m, m², m2)
  if (SQM_AREA_RE.test(areaStr)) {
    const sqm = nums[0];
    if (!Number.isFinite(sqm) || sqm < 0) return "";
    return formatSqmOutput(sqm);
  }

  // Land papers print the square metres after the tuple. That is exact in either system of units.
  const printed = s.match(PRINTED_SQM_RE);
  if (printed) return formatSqmOutput(Number(printed[2].replace(/,/g, "")));

  const hasBighaKeyword = BIGHA_SYSTEM_RE.test(areaStr);
  const hasRopaniKeyword = ROPANI_SYSTEM_RE.test(areaStr);

  // Explicit Bigha-Kattha-Dhur unit keywords (unit-matched)
  if (hasBighaKeyword) {
    const parsed = parseAreaUnitPairs<"b" | "k" | "d">(
      s,
      BIGHA_UNIT_PATTERN,
      (rawUnit) => {
        const low = rawUnit.toLowerCase();
        if (low === "बिघा" || low === "विघा" || low === "bigha") return "b";
        if (low === "कट्ठा" || low === "कठ्ठा" || low === "kattha" || low === "katha") return "k";
        if (low === "धुर" || low === "dhur") return "d";
        return null;
      },
      () => ({ b: 0, k: 0, d: 0 })
    );
    if (parsed.count > 0) {
      const { b, k, d } = parsed.values;
      return formatSqmOutput(b * 6772.63 + k * 338.63 + d * 16.93);
    }
  }

  // Explicit Ropani-Aana-Paisa-Dam unit keywords (unit-matched)
  if (hasRopaniKeyword) {
    const parsed = parseAreaUnitPairs<"r" | "a" | "p" | "dm">(
      s,
      ROPANI_UNIT_PATTERN,
      (rawUnit) => {
        const low = rawUnit.toLowerCase();
        if (low === "रोपनी" || low === "ropani") return "r";
        if (low === "आना" || low === "aana" || low === "ana") return "a";
        if (low === "पैसा" || low === "paisa") return "p";
        if (low === "दाम" || low === "dam") return "dm";
        return null;
      },
      () => ({ r: 0, a: 0, p: 0, dm: 0 })
    );
    if (parsed.count > 0) {
      const { r, a, p, dm } = parsed.values;
      return formatSqmOutput(r * 508.72 + a * 31.8 + p * 7.95 + dm * 1.99);
    }
  }

  // Bare 3-part Terai tuples (or Bigha-labeled 3-part tuples) -> Bigha-Kattha-Dhur
  if (nums.length === 3 && (hasBighaKeyword || (!hasRopaniKeyword && isTeraiAreaContext(context)))) {
    const [b = 0, k = 0, d = 0] = nums;
    return formatSqmOutput(b * 6772.63 + k * 338.63 + d * 16.93);
  }

  // Default Ropani-Aana-Paisa-Dam (4-part tuples or non-Terai tuples)
  if (nums.length >= 2) {
    const [r = 0, a = 0, p = 0, dm = 0] = nums;
    return formatSqmOutput(r * 508.72 + a * 31.8 + p * 7.95 + dm * 1.99);
  }
  return "";
}

/** Format a Nepal land area string into clean English with converted sq. m and sq. ft values. */
export function formatNepalAreaEnglish(areaStr: string, context?: NepalAreaContext): string {
  const trimmed = areaStr.trim();
  if (!trimmed) return "";

  const conv = convertNepalArea(trimmed, context);
  if (!conv) return "";

  // Explicit square-meter inputs already express the area in sq. m; return the canonical conversion directly
  // so "sq. m" is never repeated twice (e.g. "१२० वर्ग मिटर" -> "120.00 sq. m (1291.7 sq. ft)").
  if (SQM_AREA_RE.test(trimmed)) {
    return conv;
  }

  const label = neDigitsToAscii(trimmed)
    .replace(PRINTED_SQM_RE, "$1")
    .replace(/वर्ग\s*मि(?:टर|\.)?/g, "sq. m")
    .replace(/व\.?\s*मि\.?/g, "sq. m")
    .replace(/रोपनी/g, "Ropani")
    .replace(/आना/g, "Aana")
    .replace(/पैसा/g, "Paisa")
    .replace(/दाम/g, "Dam")
    .replace(/[बव]िघा/g, "Bigha")
    .replace(/क(?:ट्ठ|ठ्ठ)ा/g, "Kattha")
    .replace(/धुर/g, "Dhur")
    .replace(/(\d)(?=(?:Ropani|Aana|Paisa|Dam|Bigha|Kattha|Dhur)\b)/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim();

  return `${label} (${conv})`;
}

function isDescendingUnitBreakdown(parts: string[]): boolean {
  if (parts.length < 2) return false;

  const getUnits = (part: string): { system: "ropani" | "bigha"; ranks: number[] } | null => {
    if (SQM_AREA_RE.test(part)) return null;
    if (/[०-९0-9]+\s*[-/.]\s*[०-९0-9]+\s*[-/.]\s*[०-९0-9]+/.test(part)) return null;
    const hasB = BIGHA_SYSTEM_RE.test(part);
    const hasR = ROPANI_SYSTEM_RE.test(part);
    if (hasB === hasR) return null;

    const ascii = normalizeAreaThousandsCommas(neDigitsToAscii(part));
    const ranks: number[] = [];
    if (hasB) {
      const re = new RegExp(BIGHA_UNIT_PATTERN, "gi");
      for (const m of ascii.matchAll(re)) {
        const low = m[0].toLowerCase();
        if (low === "बिघा" || low === "विघा" || low === "bigha") ranks.push(0);
        else if (low === "कट्ठा" || low === "कठ्ठा" || low === "kattha" || low === "katha") ranks.push(1);
        else if (low === "धुर" || low === "dhur") ranks.push(2);
      }
      return ranks.length > 0 ? { system: "bigha", ranks } : null;
    }
    const re = new RegExp(ROPANI_UNIT_PATTERN, "gi");
    for (const m of ascii.matchAll(re)) {
      const low = m[0].toLowerCase();
      if (low === "रोपनी" || low === "ropani") ranks.push(0);
      else if (low === "आना" || low === "aana" || low === "ana") ranks.push(1);
      else if (low === "पैसा" || low === "paisa") ranks.push(2);
      else if (low === "दाम" || low === "dam") ranks.push(3);
    }
    return ranks.length > 0 ? { system: "ropani", ranks } : null;
  };

  let system: "ropani" | "bigha" | null = null;
  let lastRank = -1;
  for (const part of parts) {
    const info = getUnits(part);
    if (!info) return false;
    if (system === null) system = info.system;
    else if (info.system !== system) return false;
    for (const r of info.ranks) {
      if (r <= lastRank) return false;
      lastRank = r;
    }
  }
  return true;
}

/**
 * Split a multi-parcel Nepal land area string into individual parcel tokens.
 * Splits on semicolons, newlines, and parcel-level commas (commas followed by whitespace
 * that separate distinct parcels rather than thousands digit groups or a single descending
 * unit breakdown such as "2 Ropani, 4 Aana").
 */
export function splitNepalAreaParcels(areaStr: string): string[] {
  const trimmed = areaStr.trim();
  if (!trimmed) return [];

  const parcels: string[] = [];
  for (const segment of trimmed.split(/[;\r\n]+/)) {
    const seg = segment.trim();
    if (!seg) continue;

    if (/,\s+/.test(seg)) {
      const commaParts = seg
        .split(/\s*,\s+/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (commaParts.length > 1 && !isDescendingUnitBreakdown(commaParts)) {
        parcels.push(...commaParts);
        continue;
      }
    }
    parcels.push(seg);
  }
  return parcels;
}

/**
 * Format a single-parcel or multi-parcel Nepal land area string into clean English
 * with converted sq. m and sq. ft values, joining multiple parcels with "; ".
 */
export function formatNepalAreasEnglish(areaStr: string, context?: NepalAreaContext): string {
  const parcels = splitNepalAreaParcels(areaStr);
  if (parcels.length === 0) return "";
  if (parcels.length === 1) {
    return formatNepalAreaEnglish(parcels[0], context);
  }
  const formatted = parcels
    .map((parcel) => formatNepalAreaEnglish(parcel, context))
    .filter(Boolean);
  return formatted.length > 0 ? formatted.join("; ") : "";
}
