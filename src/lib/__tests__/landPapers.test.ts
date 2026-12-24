import { describe, expect, it } from "vitest";
import { parseDocument } from "../docParsers";
import { formatNepalAreaEnglish, transliterateDeva } from "../nepaliGazetteer";
import type { LineResult, TableResult } from "../ocrClient";

const line = (text: string, x: number, y: number, w: number, h = 28): LineResult => ({
  text,
  box: [x, y, w, h],
  confidence: 0.95,
  ms: 1,
});
const table = (grid: string[][]): TableResult =>
  ({ box: [0, 0, 0, 0], rows: grid.length, cols: grid[0].length, grid, cells: [] }) as unknown as TableResult;
const english = (lines: LineResult[], tables: TableResult[] = []): Record<string, string> => {
  const parsed = parseDocument(lines, undefined, tables);
  return { docType: parsed.docType, ...Object.fromEntries(parsed.fields.map((f) => [f.key, f.english])) };
};

describe("land ownership certificate", () => {
  const lines = [
    line("मालपोत कार्यालय", 540, 600, 170),
    line("जग्गाधनी दर्ता प्रमाण पुर्जा", 560, 650, 340),
    line("जग्गाधनीको नाम थर :- हरि प्रसाद चौधरी", 560, 750, 330),
    line("ठेगाना", 560, 780, 60),
    line(":- जिल्ला:- झापा गा.वि.स./न.पा.:- लखनपुर", 700, 780, 330),
    line("वडा नं.:- ८", 1050, 780, 90),
    line("पिताको नाम", 560, 806, 92),
    line(":- राम प्रसाद चौधरी", 700, 806, 150),
    line("नागरीकता /दर्ता नं. :- १२३४५", 560, 860, 230),
    line("गा.वि.स./", 295, 960, 72),
    line("न.पा.", 295, 985, 60),
    line("वडा नं./", 390, 960, 80),
    line("नक्सा सिट", 390, 985, 84),
    line("कित्ता नं.", 482, 962, 72),
    line("मोहीको नाम थर", 728, 960, 127),
    line("किसिम वा", 857, 960, 74),
    line("वर्ग", 875, 988, 40),
    line("क्षेत्रफल", 950, 960, 70),
    line("विगहा / वर्गमिटर", 932, 986, 104),
    line("मोठ/पाना नं.", 1040, 960, 80),
    line("दमक", 300, 1016, 80, 22),
    line("२", 410, 1016, 18, 20),
    line("१ख", 405, 1038, 40, 22),
    line("१२३", 490, 1016, 60, 24),
    line("खेत", 870, 1016, 34, 18),
    line("सीम", 870, 1036, 36, 20),
    line("०-३-१०-०", 940, 1016, 88, 20),
    line("१,१८५.१९", 936, 1036, 90, 22),
    line("२०७३", 1055, 1016, 48, 20),
    line("जम्मा क्षेत्रफल (व.मी.) १,१८५.१९", 790, 1076, 240),
  ];

  it("takes the plot from its table row and the owner from the block above", () => {
    const read = english(lines, [
      table([
        ["गा.वि.स./ न.पा.", "वडा नं./ नक्सा सिट", "कित्ता नं.", "मोहीको नाम थर", "किसिम वा वर्ग", "क्षेत्रफल विगहा / वर्गमिटर"],
        ["दमक", "२ १ख", "१२३", "", "खेत सीम", "०-३-१०-० १,१८५.१९"],
      ]),
    ]);
    expect(read).toMatchObject({
      docType: "lalpurja",
      ownerName: "Hari Prasad Chaudhary",
      fatherName: "Ram Prasad Chaudhary",
      wardNo: "2",
      sheetNo: "1Kha",
      kittaNo: "123",
      area: "0-3-10-0 (1185.19 sq. m (12757.3 sq. ft))",
    });
    expect(read.municipality).toContain("Damak");
  });
});

describe("tax receipts", () => {
  it("reads a receipt of the national revenue software", () => {
    const read = english([
      line("नगदी / प्राप्ती रसिद", 550, 230, 180),
      line("आ.व. : २०८२/८३ संकलन केन्द्र : कचनकवल गाउँपालिका,७ नं. वडा कार्यालय, झापा", 110, 316, 660),
      line("रसिद नं. : ४५६", 1070, 316, 140),
      line("मिति : २०८२/०५/०९", 1040, 346, 170),
      line("श्री हरि प्रसाद चौधरी, कचनकवल गाउँपालिका, झापा, वडा नं. : ७ बाट देहाय बमोजिम जम्मा रू २,४५०.००, ( रुपैयाँ दुई हजार चार सय पचास मात्र । )", 67, 377, 1130),
      line("भुमिकर/मालपोत", 215, 570, 150),
      line("२,४५०.००", 750, 570, 80),
      line("साबिकको गा.वि.स./न.पा. / वडा नं.", 125, 836, 120),
      line("शीट नं. / कित्ता नं.", 385, 836, 150),
      line("सडक / जग्गाको प्रकार / जग्गाको प्रकृति", 560, 836, 300),
      line("लखनपुर /८", 135, 950, 100),
      line("/८", 175, 980, 30),
      line("७ख / ६१४", 395, 950, 100),
      line("/१२३", 400, 1010, 60),
      line("जम्मा", 440, 1220, 65),
    ]);
    expect(read).toMatchObject({
      docType: "tax_receipt",
      receiptNo: "456",
      fiscalYear: "2082/83",
      taxpayerName: "Hari Prasad Chaudhary",
      municipality: "Kachankawal Rural Municipality",
      district: "Jhapa",
      kittaNo: "7Kha/614, 123",
      totalPaid: "NPR 2,450.00",
    });
  });

  it("reads the tax paid, not the valuation, when the decimals follow a danda", () => {
    const read = english([
      line("सम्पत्ति तथा भूमीकर रसिद (सेवाग्राही प्रति)", 370, 230, 470),
      line("रसिद नं.: १२३४५", 30, 352, 160),
      line("पछिल्लो पटक तिरेको रसिद नं.: ५४३२१", 800, 352, 320),
      line("मिति : २०८०/०६/१२", 30, 391, 200),
      line("आ.व. : २०८०/२०८१", 414, 393, 200),
      line("करदाताको नाम थर: सीता चौधरी", 30, 433, 264),
      line("न.प/गा.प: गौरादह नगरपालिका", 30, 472, 260),
      line("जिल्ला: झापा", 790, 430, 130),
      line("कित्ता", 341, 654, 57),
      line("४३२१", 340, 788, 62, 20),
      line("२५.५५", 403, 787, 96, 20),
      line("जम्मा", 290, 1000, 49),
      line("२८,७६०।००", 1170, 996, 115),
      line("अन्य सेवा शुल्कहरूको जम्मा :", 35, 1122, 246),
      line("७००।००", 574, 1121, 100),
      line("खुद जम्मा रकम:", 37, 1208, 146),
      line("८००।००", 577, 1205, 95),
    ]);
    expect(read).toMatchObject({
      receiptNo: "12345",
      fiscalYear: "2080/2081",
      kittaNo: "4321",
      totalPaid: "NPR 800.00",
      amountWords: "Nepalese Rupees Eight Hundred Only",
    });
  });
});

it("reads a tax clearance letter whose figures are printed in groups", () => {
  const read = english(
    [
      line("आन्तरिक राजस्व विभाग", 475, 222, 330, 40),
      line("करदाता सेवा कार्यालय दमक", 430, 285, 380, 40),
      line("प्रिन्ट मिति: २०८१.०६.११", 815, 451, 270),
      line("च.नं. ४५६", 58, 504, 157),
      line("विषय : कर चुक्ता प्रमाण पत्र ।", 420, 635, 370),
      line("श्री हरि प्रसाद चौधरी,", 62, 714, 295),
      line("दमक-७, झापा ( पूर्व )", 105, 768, 230),
      line("स्थायी लेखा नं : १२३४५ ६७८९", 61, 824, 330),
      line("काठमाडौँ जिल्ला अन्तर्गत सगरमाथा फर्ममा कार्यरत तपाईले आ.व", 131, 901, 1000),
      line("२०८०.०८१ को लागि कर चुक्ता पाऊ भनि निवेदन दिनु भएको", 58, 946, 1000),
      line("पारिश्रमिक आय रु", 340, 1318, 190),
      line("दाखिला भएको आयकर रु", 608, 1318, 256),
      line("४ ००,०००.००", 306, 1352, 206),
      line("४,०००.००", 676, 1352, 119),
    ],
    [table([["पारिश्रमिक आय रु", "दाखिला भएको आयकर रु"], ["४ ००,०००.००", "४,०००.००"]])]
  );
  expect(read).toMatchObject({
    docType: "tax_clearance",
    applicantName: "Hari Prasad Chaudhary",
    panNo: "123456789",
    fiscalYear: "2080/081",
    district: "Jhapa",
    taxableIncome: "NPR 400,000.00",
    taxPaid: "NPR 4,000.00",
  });
});

it("uses the square metres printed next to a land area", () => {
  expect(formatNepalAreaEnglish("०-०-६-० १०१.५८", { district: "झापा" })).toBe("0-0-6-0 (101.58 sq. m (1093.4 sq. ft))");
});

it("keeps the vowel before a nasal", () => {
  expect(transliterateDeva("मंगल")).toBe("Mangal");
  expect(transliterateDeva("संवत्")).toBe("Sanwat");
  expect(transliterateDeva("संबन्ध")).toBe("Sambandh");
});
