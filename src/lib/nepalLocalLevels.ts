/* Complete 753 Official Local Levels of Nepal (स्थानीय तह) + Common Historical VDC Aliases.
   Derived from the canonical 753-Palika dataset in ./data/nepalPalikas.json
   (6 Metropolitan Cities, 11 Sub-Metropolitan Cities, 276 Municipalities, 460 Rural Municipalities across 77 Districts)
   plus 50 common historical VDC/town aliases for legacy Citizenship and Lalpurja documents. */

import rawPalikas from "./data/nepalPalikas.json";

export type LocalLevelType = "MC" | "SMC" | "M" | "RM";

export interface LocalLevelEntry {
  ne: string;
  en: string;
  type: LocalLevelType;
  district: string;
  aliases?: readonly string[];
}

export interface HistoricalVdcAlias {
  ne: string;
  en: string;
  district: string;
  aliases?: readonly string[];
}

export const LOCAL_LEVEL_TYPE_LABELS: Record<LocalLevelType, { en: string; ne: string }> = {
  MC: { en: "Metropolitan City", ne: "महानगरपालिका" },
  SMC: { en: "Sub-Metropolitan City", ne: "उपमहानगरपालिका" },
  M: { en: "Municipality", ne: "नगरपालिका" },
  RM: { en: "Rural Municipality", ne: "गाउँपालिका" },
};

interface RawPalikaRecord {
  ne: string;
  en: string;
  tier: LocalLevelType;
  district: string;
  aliases?: string[];
}

export const NEPAL_LOCAL_LEVELS: readonly LocalLevelEntry[] = (rawPalikas as RawPalikaRecord[]).map(
  (p) => (p.aliases ? { ne: p.ne, en: p.en, type: p.tier, district: p.district, aliases: p.aliases } : { ne: p.ne, en: p.en, type: p.tier, district: p.district })
);

/** Common historical Village Development Committees (VDCs) & town aliases frequently found on older Citizenship & Lalpurja documents. */
export const HISTORICAL_VDC_ALIASES: readonly HistoricalVdcAlias[] = [
  { ne: "जोरपाटी", en: "Jorpati", district: "Kathmandu" },
  { ne: "गोठाटार", en: "Gothatar", district: "Kathmandu" },
  { ne: "साँखु", en: "Sankhu", district: "Kathmandu", aliases: ["साखु"] },
  { ne: "फर्पिङ", en: "Pharping", district: "Kathmandu" },
  { ne: "सतुङ्गल", en: "Satungal", district: "Kathmandu", aliases: ["सतुंगल"] },
  { ne: "थानकोट", en: "Thankot", district: "Kathmandu" },
  { ne: "बलम्बु", en: "Balambu", district: "Kathmandu" },
  { ne: "कपन", en: "Kapan", district: "Kathmandu" },
  { ne: "धापासी", en: "Dhapasi", district: "Kathmandu" },
  { ne: "गोङ्गबु", en: "Gongabu", district: "Kathmandu", aliases: ["गोंगबु"] },
  { ne: "सीतापाइला", en: "Sitapaila", district: "Kathmandu", aliases: ["सितापाइला"] },
  { ne: "इमाडोल", en: "Imadol", district: "Lalitpur" },
  { ne: "लुभु", en: "Lubhu", district: "Lalitpur" },
  { ne: "सुनाकोठी", en: "Sunakothi", district: "Lalitpur" },
  { ne: "ठेचो", en: "Thecho", district: "Lalitpur" },
  { ne: "चापागाउँ", en: "Chapagaun", district: "Lalitpur", aliases: ["चापागाउ"] },
  { ne: "भैंसेपाटी", en: "Bhaisepati", district: "Lalitpur", aliases: ["सैंबु"] },
  { ne: "हरिसिद्धि", en: "Harisiddhi", district: "Lalitpur" },
  { ne: "बालकोट", en: "Balkot", district: "Bhaktapur" },
  { ne: "दधिकोट", en: "Dadhikot", district: "Bhaktapur" },
  { ne: "सिरुटार", en: "Sirutar", district: "Bhaktapur" },
  { ne: "झौखेल", en: "Jhaukhel", district: "Bhaktapur" },
  { ne: "दुवाकोट", en: "Duwakot", district: "Bhaktapur" },
  { ne: "नारायणगढ", en: "Narayangadh", district: "Chitwan" },
  { ne: "लेखनाथ", en: "Lekhnath", district: "Kaski" },
  { ne: "दमौली", en: "Damauli", district: "Tanahun" },
  { ne: "भैरहवा", en: "Bhairahawa", district: "Rupandehi" },
  { ne: "परासी", en: "Parasi", district: "Nawalparasi" },
  { ne: "तौलिहवा", en: "Taulihawa", district: "Kapilvastu" },
  { ne: "चन्द्रौटा", en: "Chandrauta", district: "Kapilvastu" },
  { ne: "महेन्द्रनगर", en: "Mahendranagar", district: "Kanchanpur" },
  { ne: "अत्तरिया", en: "Attariya", district: "Kailali" },
  { ne: "गाईघाट", en: "Gaighat", district: "Udayapur", aliases: ["गाइघाट"] },
  { ne: "बेल्टार", en: "Beltar", district: "Udayapur" },
  { ne: "चन्द्रनिगाहपुर", en: "Chandranigahapur", district: "Rautahat" },
  { ne: "सिमरा", en: "Simara", district: "Bara" },
  { ne: "त्रिशूली", en: "Trishuli", district: "Nuwakot", aliases: ["त्रिशुली"] },
  { ne: "धुन्चे", en: "Dhunche", district: "Rasuwa" },
  { ne: "धादिङबेसी", en: "Dhading Besi", district: "Dhading" },
  { ne: "मलेखु", en: "Malekhu", district: "Dhading" },
  { ne: "सिन्धुलीमाडी", en: "Sindhulimadi", district: "Sindhuli" },
  { ne: "दामन", en: "Daman", district: "Makwanpur" },
  { ne: "पालुङ", en: "Palung", district: "Makwanpur" },
  { ne: "तम्घास", en: "Tamghas", district: "Gulmi" },
  { ne: "लिवाङ", en: "Liwang", district: "Rolpa" },
  { ne: "सल्लेरी", en: "Salleri", district: "Solukhumbu" },
  { ne: "मार्तडी", en: "Martadi", district: "Bajura" },
  { ne: "खलङ्गा", en: "Khalanga", district: "Jajarkot", aliases: ["खलंगा"] },
  { ne: "चैनपुर", en: "Chainpur", district: "Bajhang" },
  { ne: "मुग्लिन", en: "Muglin", district: "Chitwan" },
];
