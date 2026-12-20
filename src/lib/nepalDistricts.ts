/* Lightweight 77-district list of Nepal for UI datalists and gazetteer lookups.
   Kept separate from nepalPalikas.json and gazetteer index builders so components
   like FieldEditor can render district autocomplete without loading the 753-palika dataset. */

export type NepalRegion = "hill" | "terai";

export interface DistrictEntry {
  ne: string;
  en: string;
  province: string;
  region: NepalRegion;
  aliases?: string[];
}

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
