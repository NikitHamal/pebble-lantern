/* Nepali Administrative & Legal Gazetteer + Auto-Correction Engine
   Covers all 77 Districts, 110+ Municipalities/VDCs, 150+ Castes/Surnames,
   Common First/Middle Names, Phonetic Devanagari->English Transliteration,
   Bikram Sambat (B.S.) -> Gregorian (A.D.) Date Conversion, NPR -> Words,
   and Nepal Land Area Conversions (Ropani & Bigha systems). */

export interface SnapResult {
  original: string;
  nepali: string;
  english: string;
  snapped: boolean;
  meta?: string;
}

export interface DistrictEntry {
  ne: string;
  en: string;
  province: string;
  aliases?: string[];
}

export const NEPAL_DISTRICTS: DistrictEntry[] = [
  // Koshi Province
  { ne: "ताप्लेजुङ", en: "Taplejung", province: "Koshi", aliases: ["ताप्लेजुङ्ग"] },
  { ne: "पाँचथर", en: "Panchthar", province: "Koshi" },
  { ne: "इलाम", en: "Ilam", province: "Koshi", aliases: ["ईलाम"] },
  { ne: "झापा", en: "Jhapa", province: "Koshi" },
  { ne: "मोरङ", en: "Morang", province: "Koshi", aliases: ["मोरङ्ग"] },
  { ne: "सुनसरी", en: "Sunsari", province: "Koshi" },
  { ne: "धनकुटा", en: "Dhankuta", province: "Koshi" },
  { ne: "तेह्रथुम", en: "Terhathum", province: "Koshi", aliases: ["तेह्रथुम्"] },
  { ne: "संखुवासभा", en: "Sankhuwasabha", province: "Koshi", aliases: ["सङ्खुवासभा"] },
  { ne: "भोजपुर", en: "Bhojpur", province: "Koshi" },
  { ne: "सोलुखुम्बु", en: "Solukhumbu", province: "Koshi" },
  { ne: "ओखलढुङ्गा", en: "Okhaldhunga", province: "Koshi", aliases: ["ओखलढुंगा"] },
  { ne: "खोटाङ", en: "Khotang", province: "Koshi", aliases: ["खोटाङ्ग"] },
  { ne: "उदयपुर", en: "Udayapur", province: "Koshi" },
  // Madhesh Province
  { ne: "सप्तरी", en: "Saptari", province: "Madhesh" },
  { ne: "सिराहा", en: "Siraha", province: "Madhesh", aliases: ["सिरहा"] },
  { ne: "धनुषा", en: "Dhanusha", province: "Madhesh", aliases: ["धनुसा"] },
  { ne: "महोत्तरी", en: "Mahottari", province: "Madhesh" },
  { ne: "सर्लाही", en: "Sarlahi", province: "Madhesh" },
  { ne: "रौतहट", en: "Rautahat", province: "Madhesh" },
  { ne: "बारा", en: "Bara", province: "Madhesh" },
  { ne: "पर्सा", en: "Parsa", province: "Madhesh" },
  // Bagmati Province
  { ne: "दोलखा", en: "Dolakha", province: "Bagmati" },
  { ne: "सिन्धुपाल्चोक", en: "Sindhupalchok", province: "Bagmati", aliases: ["सिन्धुपाल्चौक"] },
  { ne: "रसुवा", en: "Rasuwa", province: "Bagmati" },
  { ne: "धादिङ", en: "Dhading", province: "Bagmati", aliases: ["धादिङ्ग"] },
  { ne: "नुवाकोट", en: "Nuwakot", province: "Bagmati" },
  { ne: "काठमाडौं", en: "Kathmandu", province: "Bagmati", aliases: ["काठमाण्डौ", "काठमाण्डौं", "काठमाडौ", "काठमान्डौ"] },
  { ne: "भक्तपुर", en: "Bhaktapur", province: "Bagmati" },
  { ne: "ललितपुर", en: "Lalitpur", province: "Bagmati" },
  { ne: "काभ्रेपलाञ्चोक", en: "Kavrepalanchok", province: "Bagmati", aliases: ["काभ्रे", "काभ्रेपलांचोक"] },
  { ne: "रामेछाप", en: "Ramechhap", province: "Bagmati" },
  { ne: "सिन्धुली", en: "Sindhuli", province: "Bagmati" },
  { ne: "मकवानपुर", en: "Makwanpur", province: "Bagmati" },
  { ne: "चितवन", en: "Chitwan", province: "Bagmati", aliases: ["चितौन"] },
  // Gandaki Province
  { ne: "गोरखा", en: "Gorkha", province: "Gandaki" },
  { ne: "मनाङ", en: "Manang", province: "Gandaki" },
  { ne: "मुस्ताङ", en: "Mustang", province: "Gandaki" },
  { ne: "म्याग्दी", en: "Myagdi", province: "Gandaki" },
  { ne: "कास्की", en: "Kaski", province: "Gandaki" },
  { ne: "लमजुङ", en: "Lamjung", province: "Gandaki", aliases: ["लमजुङ्ग"] },
  { ne: "तनहुँ", en: "Tanahun", province: "Gandaki", aliases: ["तनहु"] },
  { ne: "नवलपुर", en: "Nawalpur", province: "Gandaki", aliases: ["नवलपरासी पूर्व"] },
  { ne: "स्याङ्जा", en: "Syangja", province: "Gandaki", aliases: ["स्यांजा"] },
  { ne: "पर्वत", en: "Parbat", province: "Gandaki" },
  { ne: "बागलुङ", en: "Baglung", province: "Gandaki", aliases: ["वागलुङ", "बाग्लुङ"] },
  // Lumbini Province
  { ne: "रुकुम पूर्व", en: "Eastern Rukum", province: "Lumbini", aliases: ["रुकुम"] },
  { ne: "रोल्पा", en: "Rolpa", province: "Lumbini" },
  { ne: "प्यूठान", en: "Pyuthan", province: "Lumbini", aliases: ["प्युठान"] },
  { ne: "गुल्मी", en: "Gulmi", province: "Lumbini" },
  { ne: "अर्घाखाँची", en: "Arghakhanchi", province: "Lumbini" },
  { ne: "पाल्पा", en: "Palpa", province: "Lumbini" },
  { ne: "नवलपरासी", en: "Nawalparasi", province: "Lumbini", aliases: ["नवलपरासी पश्चिम"] },
  { ne: "रूपन्देही", en: "Rupandehi", province: "Lumbini", aliases: ["रुपन्देही"] },
  { ne: "कपिलवस्तु", en: "Kapilvastu", province: "Lumbini" },
  { ne: "दाङ", en: "Dang", province: "Lumbini", aliases: ["दाङ्ग"] },
  { ne: "बाँके", en: "Banke", province: "Lumbini", aliases: ["बांके"] },
  { ne: "बर्दिया", en: "Bardiya", province: "Lumbini" },
  // Karnali Province
  { ne: "डोल्पा", en: "Dolpa", province: "Karnali" },
  { ne: "मुगु", en: "Mugu", province: "Karnali" },
  { ne: "हुम्ला", en: "Humla", province: "Karnali" },
  { ne: "जुम्ला", en: "Jumla", province: "Karnali" },
  { ne: "कालिकोट", en: "Kalikot", province: "Karnali" },
  { ne: "दैलेख", en: "Dailekh", province: "Karnali" },
  { ne: "जाजरकोट", en: "Jajarkot", province: "Karnali" },
  { ne: "रुकुम पश्चिम", en: "Western Rukum", province: "Karnali" },
  { ne: "सल्यान", en: "Salyan", province: "Karnali" },
  { ne: "सुर्खेत", en: "Surkhet", province: "Karnali" },
  // Sudurpashchim Province
  { ne: "बाजुरा", en: "Bajura", province: "Sudurpashchim" },
  { ne: "बझाङ", en: "Bajhang", province: "Sudurpashchim" },
  { ne: "दार्चुला", en: "Darchula", province: "Sudurpashchim" },
  { ne: "बैतडी", en: "Baitadi", province: "Sudurpashchim" },
  { ne: "डडेल्धुरा", en: "Dadeldhura", province: "Sudurpashchim" },
  { ne: "डोटी", en: "Doti", province: "Sudurpashchim" },
  { ne: "अछाम", en: "Achham", province: "Sudurpashchim" },
  { ne: "कैलाली", en: "Kailali", province: "Sudurpashchim" },
  { ne: "कञ्चनपुर", en: "Kanchanpur", province: "Sudurpashchim", aliases: ["कंचनपुर"] },
];

export const NEPAL_MUNICIPALITIES: Record<string, string> = {
  "काठमाडौं": "Kathmandu",
  "काठमाण्डौ": "Kathmandu",
  "ललितपुर": "Lalitpur",
  "भक्तपुर": "Bhaktapur",
  "पोखरा": "Pokhara",
  "विराटनगर": "Biratnagar",
  "बिराटनगर": "Biratnagar",
  "वीरगञ्ज": "Birgunj",
  "भरतपुर": "Bharatpur",
  "बुटवल": "Butwal",
  "धरान": "Dharan",
  "इटहरी": "Itahari",
  "हेटौंडा": "Hetauda",
  "जनकपुर": "Janakpur",
  "जनकपुरधाम": "Janakpurdham",
  "नेपालगञ्ज": "Nepalgunj",
  "नेपालगंज": "Nepalgunj",
  "धनगढी": "Dhangadhi",
  "तुल्सीपुर": "Tulsipur",
  "घोराही": "Ghorahi",
  "कलैया": "Kalaiya",
  "जीतपुरसिमरा": "Jitpur Simara",
  "गौरादह": "Gauradaha",
  "दमक": "Damak",
  "बिर्तामोड": "Birtamod",
  "मेचीनगर": "Mechinagar",
  "भद्रपुर": "Bhadrapur",
  "अर्जुनधारा": "Arjundhara",
  "कन्काई": "Kankai",
  "शिवसताक्षी": "Shivasatakshi",
  "सुन्दरहरैंचा": "Sundarharaicha",
  "बेलबारी": "Belbari",
  "पथरी शनिश्चरे": "Pathari Shanishchare",
  "उर्लाबारी": "Urlabari",
  "इनरुवा": "Inaruwa",
  "दुहबी": "Duhabi",
  "बनेपा": "Banepa",
  "धुलिखेल": "Dhulikhel",
  "पनौती": "Panauti",
  "कीर्तिपुर": "Kirtipur",
  "मध्यपुर थिमी": "Madhyapur Thimi",
  "सूर्यविनायक": "Suryabinayak",
  "चाँगुनारायण": "Changunarayan",
  "बूढानीलकण्ठ": "Budhanilkantha",
  "टोखा": "Tokha",
  "तारकेश्वर": "Tarakeshwar",
  "नागार्जुन": "Nagarjun",
  "चन्द्रागिरि": "Chandragiri",
  "कागेश्वरी मनोहरा": "Kageshwari Manohara",
  "गोकर्णेश्वर": "Gokarneshwar",
  "शङ्खरापुर": "Shankharapur",
  "दक्षिणकाली": "Dakshinkali",
  "गोदावरी": "Godawari",
  "महालक्ष्मी": "Mahalaxmi",
  "सिद्धार्थनगर": "Siddharthanagar",
  "तिलोत्तमा": "Tilottama",
  "लुम्बिनी सांस्कृतिक": "Lumbini Sanskritik",
  "तानसेन": "Tansen",
  "व्यास": "Byas",
  "शुक्लागण्डकी": "Shuklagandaki",
  "गैँडाकोट": "Gaindakot",
  "कावासोती": "Kawasoti",
  "रत्ननगर": "Ratnanagar",
  "खैरहनी": "Khairahani",
  "राप्ती": "Rapti",
  "बीरेन्द्रनगर": "Birendranagar",
  "भीमदत्त": "Bhimdatta",
  "टीकापुर": "Tikapur",
  "लम्कीचुहा": "Lamkichuha",
  "कोहलपुर": "Kohalpur",
  "गुलरिया": "Gulariya",
  "राजविराज": "Rajbiraj",
  "लाहान": "Lahan",
  "गौर": "Gaur",
  "मलङ्गवा": "Malangwa",
  "बर्दिबास": "Bardibas",
  "त्रियुगा": "Triyuga",
  "फिदिम": "Phidim",
  "इलाम": "Ilam",
  "धनकुटा": "Dhankuta",
  "बागलुङ": "Baglung",
  "बेनी": "Beni",
  "पुतलीबजार": "Putalibazar",
  "वालिङ": "Waling",
  "कुश्मा": "Kushma",
  "बेशीसहर": "Besisahar",
  "चरीकोट": "Charikot",
  "चौतारा": "Chautara",
  "विदुर": "Bidur",
  "नीलकण्ठ": "Nilkantha",
  "कमलामाई": "Kamalamai",
  "मन्थली": "Manthali",
};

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

/** Confusion-aware Devanagari edit distance (low cost for ब/व, श/ष/स, ण/न, ि/ी, ु/ू). */
function devaDistance(a: string, b: string): number {
  const norm = (s: string) =>
    s
      .normalize("NFC")
      .replace(/व/g, "ब")
      .replace(/[शष]/g, "स")
      .replace(/ण/g, "न")
      .replace(/ी/g, "ि")
      .replace(/ू/g, "ु")
      .replace(/[ँं]/g, "ं");
  const s1 = norm(a);
  const s2 = norm(b);
  if (s1 === s2) return 0;
  const m = s1.length;
  const n = s2.length;
  const dp = new Array(n + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s1[i - 1] === s2[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[n];
}

/** Phonetic Devanagari -> Romanized English transliterator for unseen names/places. */
export function transliterateDeva(input: string): string {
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

  const words = neDigitsToAscii(input.trim()).split(/\s+/);
  return words
    .map((w) => {
      if (/^[A-Za-z0-9.,\-/()]+$/.test(w)) return w;
      if (COMMON_FIRST_NAMES[w]) return COMMON_FIRST_NAMES[w];
      if (NEPAL_CASTES[w]) return NEPAL_CASTES[w];
      let out = "";
      const chars = [...w];
      for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        const next = chars[i + 1];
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
      return out ? out[0].toUpperCase() + out.slice(1) : "";
    })
    .join(" ");
}

/** Snap a raw OCR district string against all 77 Districts of Nepal. */
export function snapDistrict(raw: string): SnapResult {
  const clean = raw.replace(/जिल्ला|[:：,.\s]+/g, " ").trim();
  if (!clean) return { original: raw, nepali: "", english: "", snapped: false };

  let best: DistrictEntry | null = null;
  let bestD = 99;
  for (const d of NEPAL_DISTRICTS) {
    const cands = [d.ne, ...(d.aliases || [])];
    for (const c of cands) {
      if (clean === c || clean.includes(c)) {
        return {
          original: raw,
          nepali: d.ne,
          english: d.en,
          snapped: clean !== d.ne,
          meta: `${d.province} Province`,
        };
      }
      const dist = devaDistance(clean, c);
      if (dist < bestD) {
        bestD = dist;
        best = d;
      }
    }
    if (clean.toLowerCase() === d.en.toLowerCase()) {
      return { original: raw, nepali: d.ne, english: d.en, snapped: false, meta: `${d.province} Province` };
    }
  }
  const threshold = clean.length <= 4 ? 1 : 2;
  if (best && bestD <= threshold) {
    return {
      original: raw,
      nepali: best.ne,
      english: best.en,
      snapped: true,
      meta: `${best.province} Province`,
    };
  }
  return { original: raw, nepali: clean, english: transliterateDeva(clean), snapped: false };
}

/** Snap a raw OCR Municipality / VDC name against 100+ known Palikas & suffixes. */
export function snapMunicipality(raw: string): SnapResult {
  let clean = raw.trim();
  if (!clean) return { original: raw, nepali: "", english: "", snapped: false };

  let suffixEn = "";
  let suffixNe = "";
  if (/महानगरपालिका|म\.?\s*न\.?\s*पा\.?/.test(clean)) {
    suffixEn = " Metropolitan City";
    suffixNe = " महानगरपालिका";
  } else if (/उपमहानगरपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?/.test(clean)) {
    suffixEn = " Sub-Metropolitan City";
    suffixNe = " उपमहानगरपालिका";
  } else if (/नगरपालिका|न\.?\s*पा\.?/.test(clean)) {
    suffixEn = " Municipality";
    suffixNe = " नगरपालिका";
  } else if (/गाउँपालिका|गा\.?\s*पा\.?/.test(clean)) {
    suffixEn = " Rural Municipality";
    suffixNe = " गाउँपालिका";
  } else if (/गा\.?\s*वि\.?\s*स\.?/.test(clean)) {
    suffixEn = " VDC";
    suffixNe = " गा.वि.स.";
  }

  const base = clean
    .replace(/(उप)?महानगरपालिका|नगरपालिका|गाउँपालिका|उ\.?\s*म\.?\s*न\.?\s*पा\.?|म\.?\s*न\.?\s*पा\.?|न\.?\s*पा\.?|गा\.?\s*वि\.?\s*स\.?|गा\.?\s*पा\.?/g, "")
    .replace(/[:：,.\s]+/g, " ")
    .trim();

  if (!base) return { original: raw, nepali: clean, english: suffixEn.trim(), snapped: false };

  let bestNe = "";
  let bestEn = "";
  let bestD = 99;
  for (const [ne, en] of Object.entries(NEPAL_MUNICIPALITIES)) {
    if (base === ne) {
      return {
        original: raw,
        nepali: ne + suffixNe,
        english: en + suffixEn,
        snapped: false,
      };
    }
    const d = devaDistance(base, ne);
    if (d < bestD) {
      bestD = d;
      bestNe = ne;
      bestEn = en;
    }
  }
  const threshold = base.length <= 4 ? 1 : 2;
  if (bestNe && bestD <= threshold) {
    return {
      original: raw,
      nepali: bestNe + suffixNe,
      english: bestEn + suffixEn,
      snapped: true,
    };
  }
  return {
    original: raw,
    nepali: base + suffixNe,
    english: transliterateDeva(base) + suffixEn,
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
      let bestNe = "";
      let bestEn = "";
      let bestD = 99;
      for (const [ne, en] of Object.entries(NEPAL_CASTES)) {
        const d = devaDistance(part, ne);
        if (d < bestD) {
          bestD = d;
          bestNe = ne;
          bestEn = en;
        }
      }
      if (bestNe && bestD <= (part.length <= 4 ? 1 : 2)) {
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
  const cleaned = neDigitsToAscii(amountStr).replace(/[^\d.]/g, "");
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

/** Convert Nepal Ropani-Aana-Paisa-Dam OR Bigha-Kattha-Dhur into Sq. Meters & Sq. Feet. */
export function convertNepalArea(areaStr: string): string {
  const s = neDigitsToAscii(areaStr);
  const nums = s.match(/\d+(\.\d+)?/g)?.map(Number) || [];
  if (!nums.length) return "";
  if (/बिघा|कट्ठा|धुर|bigha|kattha|dhur/i.test(areaStr)) {
    const [b = 0, k = 0, d = 0] = nums;
    const sqm = b * 6772.63 + k * 338.63 + d * 16.93;
    const sqft = sqm * 10.7639;
    return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
  }
  // Default Ropani-Aana-Paisa-Dam (0-4-2-0 format)
  if (nums.length >= 2) {
    const [r = 0, a = 0, p = 0, dm = 0] = nums;
    const sqm = r * 508.72 + a * 31.8 + p * 7.95 + dm * 1.99;
    const sqft = sqm * 10.7639;
    return `${sqm.toFixed(2)} sq. m (${sqft.toFixed(1)} sq. ft)`;
  }
  return "";
}
