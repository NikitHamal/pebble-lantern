import { describe, expect, it } from "vitest";
import { detectDocType, getDemoSample, parseDocument } from "../docParsers";
import { LOCAL_LEVEL_TYPE_LABELS, NEPAL_LOCAL_LEVELS } from "../nepalLocalLevels";
import type { LineResult } from "../ocrClient";

describe("docParsers provenance tracking", () => {
  it("preserves sourceBox, sourceConfidence, initialRawOcr, and pad-TTA metadata on inline matches", () => {
    const lines: LineResult[] = [
      {
        box: [20, 10, 300, 28],
        recognitionBox: [6, 3, 328, 42],
        text: "नेपाली नागरिकताको प्रमाणपत्र",
        confidence: 0.96,
        rawConfidence: 0.89,
        usedPadTta: true,
        ms: 12,
      },
      {
        box: [20, 50, 260, 26],
        recognitionBox: [20, 50, 260, 26],
        text: "ना.प्र.नं.: २७-०१-७६-०४८२१",
        confidence: 0.97,
        rawConfidence: 0.97,
        usedPadTta: false,
        ms: 9,
      },
      {
        box: [20, 90, 280, 28],
        recognitionBox: [6, 83, 308, 42],
        text: "नाम थर: आभास वसनेत",
        confidence: 0.91,
        rawConfidence: 0.82,
        usedPadTta: true,
        ms: 14,
      },
      {
        box: [20, 130, 240, 26],
        recognitionBox: [20, 130, 240, 26],
        text: "स्थायी बासस्थान: जिल्ला काठमान्डौ",
        confidence: 0.93,
        rawConfidence: 0.93,
        usedPadTta: false,
        ms: 10,
      },
    ];

    const parsed = parseDocument(lines, "citizenship");
    const ctzNo = parsed.fields.find((f) => f.key === "citizenshipNo")!;
    const fullName = parsed.fields.find((f) => f.key === "fullName")!;
    const district = parsed.fields.find((f) => f.key === "district")!;

    expect(ctzNo.sourceBox).toEqual([20, 50, 260, 26]);
    expect(ctzNo.sourceConfidence).toBeCloseTo(0.97, 5);
    expect(ctzNo.initialRawOcr).toBe("२७-०१-७६-०४८२१");
    expect(ctzNo.userEdited).toBeUndefined();

    expect(fullName.sourceBox).toEqual([20, 90, 280, 28]);
    expect(fullName.sourceRecognitionBox).toEqual([6, 83, 308, 42]);
    expect(fullName.sourceConfidence).toBeCloseTo(0.91, 5);
    expect(fullName.sourceRawConfidence).toBeCloseTo(0.82, 5);
    expect(fullName.sourceUsedPadTta).toBe(true);
    expect(fullName.initialRawOcr).toBe("आभास वसनेत");
    expect(fullName.sourceLineText).toBe("नाम थर: आभास वसनेत");
    expect(fullName.sourcePrefixStripped).toBe(true);
    expect(fullName.sourceSuffixStripped).toBe(false);

    expect(district.sourceBox).toEqual([20, 130, 240, 26]);
    expect(district.sourceConfidence).toBeCloseTo(0.93, 5);
    expect(district.initialRawOcr).toBe("काठमान्डौ");
    expect(district.sourceLineText).toBe("स्थायी बासस्थान: जिल्ला काठमान्डौ");
    expect(district.sourcePrefixStripped).toBe(true);
    expect(district.sourceSuffixStripped).toBe(false);
    expect(district.snapped).toBe(true);
    expect(district.nepali).toBe("काठमाडौं");
  });

  it("records sourceSuffixStripped when cutRegex splits a trailing field from the same OCR line", () => {
    const lines: LineResult[] = [
      { box: [20, 10, 300, 28], text: "नेपाली नागरिकताको प्रमाणपत्र", confidence: 0.96, ms: 10 },
      { box: [20, 90, 420, 28], text: "नाम थर: आभास वसनेत लिङ्ग: पुरुष", confidence: 0.92, ms: 12 },
    ];

    const parsed = parseDocument(lines, "citizenship");
    const fullName = parsed.fields.find((f) => f.key === "fullName")!;

    expect(fullName.initialRawOcr).toBe("आभास वसनेत");
    expect(fullName.sourceLineText).toBe("नाम थर: आभास वसनेत लिङ्ग: पुरुष");
    expect(fullName.sourcePrefixStripped).toBe(true);
    expect(fullName.sourceSuffixStripped).toBe(true);
  });

  it("attaches the right-hand value line box and confidence when findRightValue matches", () => {
    const lines: LineResult[] = [
      { box: [20, 20, 200, 24], text: "जग्गाधनी दर्ता प्रमाण पुर्जा", confidence: 0.98, ms: 8 },
      { box: [20, 70, 120, 26], text: "कित्ता नं.:", confidence: 0.99, ms: 5 },
      {
        box: [160, 70, 90, 26],
        recognitionBox: [147, 64, 116, 38],
        text: "४८२",
        confidence: 0.87,
        rawConfidence: 0.78,
        usedPadTta: true,
        ms: 11,
      },
    ];

    const parsed = parseDocument(lines, "lalpurja");
    const kitta = parsed.fields.find((f) => f.key === "kittaNo")!;

    expect(kitta.nepali).toBe("४८२");
    expect(kitta.sourceBox).toEqual([160, 70, 90, 26]);
    expect(kitta.sourceRecognitionBox).toEqual([147, 64, 116, 38]);
    expect(kitta.sourceConfidence).toBeCloseTo(0.87, 5);
    expect(kitta.sourceRawConfidence).toBeCloseTo(0.78, 5);
    expect(kitta.sourceUsedPadTta).toBe(true);
    expect(kitta.initialRawOcr).toBe("४८२");
    expect(kitta.sourceLineText).toBe("४८२");
    expect(kitta.sourcePrefixStripped).toBe(false);
    expect(kitta.sourceSuffixStripped).toBe(false);
  });

  it("populates provenance across all four document types", () => {
    for (const docType of ["citizenship", "lalpurja", "tax_receipt", "tax_clearance"] as const) {
      const sample = getDemoSample(docType);
      const withBox = sample.fields.filter((f) => f.sourceBox && f.sourceConfidence !== undefined);
      expect(withBox.length).toBeGreaterThanOrEqual(6);
      for (const f of withBox) {
        expect(f.sourceBox).toHaveLength(4);
        expect(f.sourceConfidence).toBeGreaterThan(0.9);
      }
    }
  });
});

function makeLine(text: string, box: [number, number, number, number]): LineResult {
  return { text, box, confidence: 0.95, ms: 5 };
}

function makeVerticalLines(texts: string[]): LineResult[] {
  return texts.map((text, idx) => makeLine(text, [24, 24 + idx * 34, 420, 26]));
}

describe("detectDocType", () => {
  it("classifies all four built-in document samples with zero cross-type misclassifications", () => {
    const citizenshipLines = makeVerticalLines([
      "नेपाल सरकार · गृह मन्त्रालय",
      "जिल्ला प्रशासन कार्यालय, काठमान्डौ",
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "स्थायी बासस्थान: जिल्ला काठमान्डौ",
    ]);
    const lalpurjaLines = makeVerticalLines([
      "नेपाल सरकार · मालपोत कार्यालय",
      "जग्गाधनी दर्ता प्रमाण पुर्जा",
      "जिल्ला: ललितपूर",
      "नक्सा सिट नं.: १०२-११८५-१४",
      "कित्ता नं.: ४८२",
      "क्षेत्रफल: ०-४-२-०",
    ]);
    const taxReceiptLines = makeVerticalLines([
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
    ]);
    const taxClearanceLines = makeVerticalLines([
      "काठमाडौं महानगरपालिका · वडा नं. १० कार्यालय",
      "कर चुक्ता प्रमाणपत्र",
      "प.सं.: २०८१/०८२",
      "च.नं.: ४१९२",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
    ]);

    expect(detectDocType(citizenshipLines)).toBe("citizenship");
    expect(detectDocType(lalpurjaLines)).toBe("lalpurja");
    expect(detectDocType(taxReceiptLines)).toBe("tax_receipt");
    expect(detectDocType(taxClearanceLines)).toBe("tax_clearance");
  });

  it("classifies real property tax receipts containing कित्ता नं. as tax_receipt", () => {
    const receiptWithKitta = makeVerticalLines([
      "बुटवल उपमहानगरपालिका · राजस्व शाखा",
      "सम्पत्ति कर रसिद",
      "रसिद नं.: ०८२-११२२",
      "कित्ता नं.: ९४५",
      "जम्मा: रु. ४८५०",
    ]);
    expect(detectDocType(receiptWithKitta)).toBe("tax_receipt");
  });

  it("classifies Lalpurja, tax_clearance, and tax_receipt documents containing ना.प्र.नं. or स्थायी बासस्थान accurately", () => {
    const lalpurjaWithCit = makeVerticalLines([
      "नेपाल सरकार · मालपोत कार्यालय",
      "जग्गाधनी दर्ता प्रमाण पुर्जा",
      "जग्गाधनीको नाम थर: प्रिया श्रेष्ठ",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "स्थायी बासस्थान: ललितपुर",
      "जिल्ला: ललितपुर",
      "न.पा.: गोदावरी नगरपालिका",
      "कित्ता नं.: ४८२",
      "क्षेत्रफल: ०-४-२-०",
    ]);
    expect(detectDocType(lalpurjaWithCit)).toBe("lalpurja");
    const parsedLalpurja = parseDocument(lalpurjaWithCit);
    expect(parsedLalpurja.docType).toBe("lalpurja");
    expect(parsedLalpurja.fields.find((f) => f.key === "kittaNo")?.english).toBe("482");

    const taxClearanceWithCit = makeVerticalLines([
      "आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर",
      "कर चुक्ता प्रमाणपत्र",
      "च.नं.: ४१९२",
      "नाम थर: लक्ष्मण खड्का",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "स्थायी बासस्थान: काठमाडौं",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
    ]);
    expect(detectDocType(taxClearanceWithCit)).toBe("tax_clearance");
    const parsedClearance = parseDocument(taxClearanceWithCit);
    expect(parsedClearance.docType).toBe("tax_clearance");
    expect(parsedClearance.fields.find((f) => f.key === "panNo")?.english).toBe("609821453");

    const taxReceiptWithCit = makeVerticalLines([
      "बुटवल उपमहानगरपालिका · राजस्व शाखा",
      "सम्पत्ति कर रसिद",
      "रसिद नं.: ०८२-११२२",
      "करदाताको नाम: रमेश अधिकारी",
      "ना.प्र.नं.: ३७-०१-७२-०१९९९",
      "स्थायी बासस्थान: रूपन्देही",
      "कित्ता नं.: ९४५",
      "जम्मा: रू. ४,८५०.५०",
    ]);
    expect(detectDocType(taxReceiptWithCit)).toBe("tax_receipt");
    const parsedReceipt = parseDocument(taxReceiptWithCit);
    expect(parsedReceipt.docType).toBe("tax_receipt");
    expect(parsedReceipt.fields.find((f) => f.key === "receiptNo")?.english).toBe("082-1122");
    expect(parsedReceipt.fields.find((f) => f.key === "amountWords")?.english).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty and Fifty Paisa Only"
    );
  });
});

describe("parseDocument — tax_receipt", () => {
  it("auto-detects tax_receipt, preserves Sub-Metropolitan City tier, and converts रु. amounts to words", () => {
    const lines = makeVerticalLines([
      "बुटवल उपमहानगरपालिका · वडा नं. ४ कार्यालय",
      "सम्पत्ति तथा भूमिकर रसिद",
      "रसिद नं.: ०८१-५५४४",
      "आर्थिक वर्ष: २०८१/०८२",
      "मिति: २०८१-०९-१५",
      "करदाताको नाम: रमेश अधिकारी",
      "जिल्ला: रूपन्देही",
      "उपमहानगरपालिका: बुटवल उपमहानगरपालिका",
      "कित्ता नं.: ११२४",
      "जम्मा: रु. ४८५०",
    ]);

    const parsed = parseDocument(lines);
    expect(parsed.docType).toBe("tax_receipt");
    expect(parsed.detectedAuto).toBe(true);

    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.municipality.nepali).toBe("बुटवल उपमहानगरपालिका");
    expect(byKey.municipality.english).toBe("Butwal Sub-Metropolitan City");
    expect(byKey.district.english).toBe("Rupandehi");
    expect(byKey.kittaNo.english).toBe("1124");
    expect(byKey.amountWords.english).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
  });

  it("preserves Rural Municipality tier on tax receipts", () => {
    const lines = makeVerticalLines([
      "हतुवागढी गाउँपालिका · वडा नं. २ कार्यालय",
      "भूमिकर रसिद",
      "रसिद नं.: ०८१-००१२",
      "जिल्ला: भोजपुर",
      "गाउँपालिका: हतुवागढी गाउँपालिका",
      "कित्ता नं.: ५५",
      "जम्मा: Rs. 4,850",
    ]);

    const parsed = parseDocument(lines);
    expect(parsed.docType).toBe("tax_receipt");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.municipality.nepali).toBe("हतुवागढी गाउँपालिका");
    expect(byKey.municipality.english).toBe("Hatuwagadhi Rural Municipality");
    expect(byKey.amountWords.english).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
  });

  it("extracts valid municipality and amount words on the built-in tax_receipt demo sample", () => {
    const demo = getDemoSample("tax_receipt");
    const byKey = Object.fromEntries(demo.fields.map((f) => [f.key, f]));
    expect(byKey.municipality.nepali).toBe("गौरादह नगरपालिका");
    expect(byKey.municipality.english).toBe("Gauradaha Municipality");
    expect(byKey.amountWords.english).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
  });
});

describe("parseDocument — lalpurja", () => {
  it("applies Bigha-Kattha-Dhur math to bare 3-part tuples in Terai districts", () => {
    const lines = makeVerticalLines([
      "नेपाल सरकार · मालपोत कार्यालय",
      "जग्गाधनी दर्ता प्रमाण पुर्जा",
      "जग्गाधनीको नाम थर: राम प्रसाद यादव",
      "जिल्ला: झापा",
      "न.पा.: गौरादह नगरपालिका",
      "वडा नं.: ०५",
      "कित्ता नं.: ३१२",
      "क्षेत्रफल: ०-२-१०",
      "किसिम: अब्बल",
    ]);

    const parsed = parseDocument(lines);
    expect(parsed.docType).toBe("lalpurja");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    // 0*6772.63 + 2*338.63 + 10*16.93 = 846.56 sq. m
    expect(byKey.area.english).toContain("846.56 sq. m");
    expect(byKey.area.badge).toBe("Area Converted");
  });

  it("converts explicit square-meter area without applying Ropani math", () => {
    const lines = makeVerticalLines([
      "नेपाल सरकार · मालपोत कार्यालय",
      "जग्गाधनी दर्ता प्रमाण पुर्जा",
      "जिल्ला: झापा",
      "न.पा.: दमक नगरपालिका",
      "कित्ता नं.: ८८",
      "क्षेत्रफल: १५० वर्ग मिटर",
    ]);

    const parsed = parseDocument(lines);
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.area.english).toContain("150.00 sq. m (1614.6 sq. ft)");
  });

  it("applies Ropani-Aana-Paisa-Dam math to 4-part Hill tuples", () => {
    const demo = getDemoSample("lalpurja");
    const byKey = Object.fromEntries(demo.fields.map((f) => [f.key, f]));
    // 0-4-2-0 -> 4*31.8 + 2*7.95 = 143.10 sq. m
    expect(byKey.area.english).toContain("143.10 sq. m");
  });
});

describe("parseDocument — citizenship (office header, Western Rukum, multi-box findRightValue, VDC)", () => {
  it("matches standard Unicode जिल्ला प्रशासन कार्यालय and snaps Western Rukum", () => {
    const lines = makeVerticalLines([
      "नेपाल सरकार · गृह मन्त्रालय",
      "जिल्ला प्रशासन कार्यालय, रुकुम पश्चिम",
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: ५९-०१-७७-०१२३४",
      "नाम थर: कमल पुन",
      "लिङ्ग: पुरुष",
      "जन्म मिति: २०५५-०४-१०",
      "स्थायी बासस्थान",
      "न.पा.: मुसीकोट नगरपालिका",
      "वडा नं.: ०१",
    ]);

    const parsed = parseDocument(lines);
    expect(parsed.docType).toBe("citizenship");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.issuingOffice.nepali).toBe("जिल्ला प्रशासन कार्यालय, रुकुम पश्चिम");
    expect(byKey.issuingOffice.english).toBe("District Administration Office, Western Rukum");
    expect(byKey.district.nepali).toBe("रुकुम पश्चिम");
    expect(byKey.district.english).toBe("Western Rukum");
    expect(byKey.district.badge).toBe("Karnali Province");
  });

  it("joins adjacent multi-box values on the same row and stops at next field label or wide column gap", () => {
    const lines: LineResult[] = [
      makeLine("नेपाली नागरिकताको प्रमाणपत्र", [20, 20, 320, 26]),
      makeLine("जिल्ला प्रशासन कार्यालय, रुकुम पश्चिम", [20, 56, 360, 24]),
      // Multi-box Full Name on same row followed by Sex label + value
      makeLine("नाम थर:", [20, 100, 75, 24]),
      makeLine("आभास", [105, 100, 60, 24]),
      makeLine("बहादुर", [172, 101, 65, 24]),
      makeLine("बस्नेत", [244, 100, 62, 24]),
      makeLine("लिङ्ग:", [340, 100, 52, 24]),
      makeLine("पुरुष", [400, 100, 50, 24]),
      // Multi-box District on same row followed by a far-right column separated by a wide gap (> 84px)
      makeLine("स्थायी बासस्थान", [20, 140, 160, 24]),
      makeLine("जिल्ला:", [20, 176, 60, 24]),
      makeLine("रुकुम", [90, 176, 55, 24]),
      makeLine("पश्चिम", [152, 176, 65, 24]),
      makeLine("अन्यकोलम", [380, 176, 80, 24]),
      // Multi-box historical VDC
      makeLine("गा.वि.स.:", [20, 214, 70, 24]),
      makeLine("गोदावरी", [100, 214, 72, 24]),
      makeLine("गा.वि.स.", [178, 214, 65, 24]),
      makeLine("वडा नं.:", [270, 214, 65, 24]),
      makeLine("०४", [345, 214, 30, 24]),
    ];

    const parsed = parseDocument(lines);
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.fullName.nepali).toBe("आभास बहादुर बस्नेत");
    expect(byKey.fullName.english).toBe("Aavash Bahadur Basnet");
    expect(byKey.sex.english).toBe("Male");
    expect(byKey.district.nepali).toBe("रुकुम पश्चिम");
    expect(byKey.district.english).toBe("Western Rukum");
    expect(byKey.municipality.nepali).toBe("गोदावरी गा.वि.स.");
    expect(byKey.municipality.english).toBe("Godawari VDC");
    expect(byKey.wardNo.english).toBe("04");
  });

  it("isolates back-only English citizenship scans from frontLines and normalizes sex to canonical Nepali", () => {
    const backOnlyLines = makeVerticalLines([
      "Government of Nepal",
      "Citizenship Certificate No.: 27-01-76-04821",
      "Full Name: SITA SHARMA",
      "Sex: Female",
      "Date of Birth: Year: 1999 Month: JUL Day: 28",
      "Birth Place",
      "District: Kathmandu",
      "Municipality: Budhanilkantha",
      "Ward No.: 08",
      "Permanent Address",
      "District: Lalitpur",
      "Municipality: Godawari",
      "Ward No.: 03",
    ]);

    const parsed = parseDocument(backOnlyLines, "citizenship");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));

    expect(byKey.citizenshipNo.english).toBe("27-01-76-04821");
    expect(byKey.fullName.nepali).toBe("");
    expect(byKey.fullName.english).toBe("Sita Sharma");
    expect(byKey.sex.nepali).toBe("महिला");
    expect(byKey.sex.english).toBe("Female");
    expect(byKey.dateOfBirth.english).toContain("1999-JUL-28 A.D.");
    expect(byKey.dateOfBirth.badge).toBe("Back A.D.");
    expect(byKey.birthDistrict.english).toBe("Kathmandu");
    expect(byKey.district.english).toBe("Lalitpur");
    expect(byKey.wardNo.english).toBe("03");
  });

  it("normalizes OCR-typo Nepali sex values to canonical नेपाली labels", () => {
    const lines = makeVerticalLines([
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "नाम थर: राम थापा",
      "लिङ्ग: पुरूष",
    ]);

    const parsed = parseDocument(lines, "citizenship");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.sex.nepali).toBe("पुरुष");
    expect(byKey.sex.english).toBe("Male");
  });
});

describe("parseDocument — tax_clearance exact district fallback", () => {
  it("accepts exact canonical Nepali district names without an explicit जिल्ला prefix", () => {
    const lines = makeVerticalLines([
      "काठमाडौं महानगरपालिका · वडा नं. १० कार्यालय",
      "कर चुक्ता प्रमाणपत्र",
      "च.नं.: ४१९२",
      "मिति: २०८२-०१-२२",
      "नाम थर: लक्ष्मण खड्का",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
    ]);

    const parsed = parseDocument(lines, "tax_clearance");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.district.nepali).toBe("काठमाडौं");
    expect(byKey.district.english).toBe("Kathmandu");
    expect(byKey.district.badge).toBe("Bagmati Province");
  });

  it("accepts exact English district names in tax_clearance fallback", () => {
    const lines = makeVerticalLines([
      "Inland Revenue Office, Jhapa",
      "कर चुक्ता प्रमाणपत्र",
      "च.नं.: ४१९२",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
    ]);

    const parsed = parseDocument(lines, "tax_clearance");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.district.nepali).toBe("झापा");
    expect(byKey.district.english).toBe("Jhapa");
    expect(byKey.district.badge).toBe("Koshi Province");
  });

  it("does not fuzzy-snap summary row जम्मा to Jumla on a Baneshwor tax clearance without a district label", () => {
    const lines = makeVerticalLines([
      "नेपाल सरकार",
      "आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर",
      "कर चुक्ता प्रमाणपत्र",
      "च.नं.: ४१९२",
      "मिति: २०८२-०१-२२",
      "नाम थर: लक्ष्मण खड्का",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
      "जम्मा ८,५०,०००.०० २५,५००.००",
    ]);

    const parsed = parseDocument(lines);
    expect(parsed.docType).toBe("tax_clearance");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.district.nepali).toBe("");
    expect(byKey.district.english).toBe("");
    expect(byKey.district.nepali).not.toBe("जुम्ला");
  });

  it("preserves snapped provenance and rawOcr when tax_clearance fallback matches an official district alias", () => {
    const lines = makeVerticalLines([
      "काठमान्डौ महानगरपालिका · वडा नं. १० कार्यालय",
      "कर चुक्ता प्रमाणपत्र",
      "च.नं.: ४१९२",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
    ]);

    const parsed = parseDocument(lines, "tax_clearance");
    const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f]));
    expect(byKey.district.nepali).toBe("काठमाडौं");
    expect(byKey.district.english).toBe("Kathmandu");
    expect(byKey.district.snapped).toBe(true);
    expect(byKey.district.rawOcr).toBe("काठमान्डौ");
  });
});

describe("parseDocument — bounded Devanagari ward and municipality regex regressions", () => {
  it("extracts Dhanpalthan and Tinpatan without mid-word truncation across citizenship, lalpurja, and tax_receipt", () => {
    const cases = [
      { ne: "धनपालथान", en: "Dhanpalthan Rural Municipality", districtNe: "मोरङ" },
      { ne: "तीनपाटन", en: "Tinpatan Rural Municipality", districtNe: "सिन्धुली" },
    ];

    for (const c of cases) {
      const fullNe = `${c.ne} गाउँपालिका`;

      // Citizenship with unlabeled Palika line preceding labeled line
      const citizenship = parseDocument(
        makeVerticalLines([
          "नेपाली नागरिकताको प्रमाणपत्र",
          "ना.प्र.नं.: ०५-०१-७७-०१२३४",
          "नाम थर: राम बहादुर थापा",
          "जन्म स्थान:",
          `जिल्ला: ${c.districtNe}`,
          `गा.पा.: ${fullNe}`,
          "वडा नं.: ४",
          "स्थायी बासस्थान:",
          `जिल्ला: ${c.districtNe}`,
          `गा.पा.: ${fullNe}`,
          "वडा नं.: ७",
        ]),
        "citizenship"
      );
      const citByKey = Object.fromEntries(citizenship.fields.map((f) => [f.key, f]));
      expect(citByKey.birthMunicipality.nepali).toBe(fullNe);
      expect(citByKey.birthMunicipality.english).toBe(c.en);
      expect(citByKey.municipality.nepali).toBe(fullNe);
      expect(citByKey.municipality.english).toBe(c.en);
      expect(citByKey.birthWardNo.english).toBe("4");
      expect(citByKey.wardNo.english).toBe("7");

      // Lalpurja with Palika name in header before labeled municipality line
      const lalpurja = parseDocument(
        makeVerticalLines([
          "नेपाल सरकार · मालपोत कार्यालय",
          "जग्गाधनी दर्ता प्रमाण पुर्जा",
          fullNe,
          `जिल्ला: ${c.districtNe}`,
          `गा.पा.: ${fullNe}`,
          "वडा नं.: ०३",
          "कित्ता नं.: २१५",
          "क्षेत्रफल: ०-२-०",
        ]),
        "lalpurja"
      );
      const lpByKey = Object.fromEntries(lalpurja.fields.map((f) => [f.key, f]));
      expect(lpByKey.municipality.nepali).toBe(fullNe);
      expect(lpByKey.municipality.english).toBe(c.en);

      // Tax receipt with unlabeled header line falling through to munInlineVal
      const taxReceipt = parseDocument(
        makeVerticalLines([
          `${fullNe} · वडा नं. ३ कार्यालय`,
          "सम्पत्ति तथा भूमिकर रसिद",
          "रसिद नं.: ०८१-०९४२१",
          `जिल्ला: ${c.districtNe}`,
          "कित्ता नं.: ११२४",
          "जम्मा रकम रु.: ४८५०",
        ]),
        "tax_receipt"
      );
      const trByKey = Object.fromEntries(taxReceipt.fields.map((f) => [f.key, f]));
      expect(trByKey.municipality.nepali).toBe(fullNe);
      expect(trByKey.municipality.english).toBe(c.en);

      // Tax receipt with bare unlabeled Palika header line
      const bareHeaderReceipt = parseDocument(
        makeVerticalLines([
          fullNe,
          "भूमिकर रसिद",
          "रसिद नं.: ०८१-०९४२२",
          `जिल्ला: ${c.districtNe}`,
          "कित्ता नं.: ११२५",
          "जम्मा रकम रु.: २५००",
        ]),
        "tax_receipt"
      );
      const bareByKey = Object.fromEntries(bareHeaderReceipt.fields.map((f) => [f.key, f]));
      expect(bareByKey.municipality.nepali).toBe(fullNe);
      expect(bareByKey.municipality.english).toBe(c.en);
    }
  });

  it("parses all 753 official Palikas without ward corruptions or municipality truncations", () => {
    expect(NEPAL_LOCAL_LEVELS).toHaveLength(753);

    const wardCorruptions: string[] = [];
    const munTruncations: string[] = [];

    for (const palika of NEPAL_LOCAL_LEVELS) {
      const tierNe = LOCAL_LEVEL_TYPE_LABELS[palika.type].ne;
      const fullNe = `${palika.ne} ${tierNe}`;

      // Citizenship: birth + permanent address
      const cit = parseDocument(
        makeVerticalLines([
          "नेपाली नागरिकताको प्रमाणपत्र",
          "ना.प्र.नं.: ०१-०१-७७-००००१",
          "नाम थर: परीक्षण व्यक्ति",
          "जन्म स्थान:",
          `जिल्ला: ${palika.district}`,
          `न.पा.: ${fullNe}`,
          "वडा नं.: ४",
          "स्थायी बासस्थान:",
          `जिल्ला: ${palika.district}`,
          `न.पा.: ${fullNe}`,
          "वडा नं.: ७",
        ]),
        "citizenship"
      );
      const citByKey = Object.fromEntries(cit.fields.map((f) => [f.key, f]));
      if (citByKey.birthWardNo.english !== "4" || citByKey.wardNo.english !== "7") {
        wardCorruptions.push(
          `citizenship:${palika.ne}(birth=${citByKey.birthWardNo.nepali},perm=${citByKey.wardNo.nepali})`
        );
      }
      if (!citByKey.birthMunicipality.nepali.includes(palika.ne) || !citByKey.municipality.nepali.includes(palika.ne)) {
        munTruncations.push(
          `citizenship:${palika.ne}(birth=${citByKey.birthMunicipality.nepali},perm=${citByKey.municipality.nepali})`
        );
      }

      // Lalpurja: header + labeled municipality
      const lp = parseDocument(
        makeVerticalLines([
          "नेपाल सरकार · मालपोत कार्यालय",
          "जग्गाधनी दर्ता प्रमाण पुर्जा",
          fullNe,
          `जिल्ला: ${palika.district}`,
          `न.पा.: ${fullNe}`,
          "वडा नं.: ५",
          "कित्ता नं.: १०१",
        ]),
        "lalpurja"
      );
      const lpByKey = Object.fromEntries(lp.fields.map((f) => [f.key, f]));
      if (!lpByKey.municipality.nepali.includes(palika.ne)) {
        munTruncations.push(`lalpurja:${palika.ne}(got=${lpByKey.municipality.nepali})`);
      }

      // Tax receipt: labeled line with unlabeled header preceding it (must not truncate on header)
      const trLabeled = parseDocument(
        makeVerticalLines([
          `${fullNe} · वडा नं. ५ कार्यालय`,
          "सम्पत्ति तथा भूमिकर रसिद",
          "रसिद नं.: ०८१-०००१",
          `जिल्ला: ${palika.district}`,
          `न.पा.: ${fullNe}`,
          "कित्ता नं.: १०१",
          "जम्मा रकम रु.: १०००",
        ]),
        "tax_receipt"
      );
      const trLabeledByKey = Object.fromEntries(trLabeled.fields.map((f) => [f.key, f]));
      if (!trLabeledByKey.municipality.nepali.includes(palika.ne)) {
        munTruncations.push(`tax_receipt_labeled:${palika.ne}(got=${trLabeledByKey.municipality.nepali})`);
      }

      // Tax receipt: unlabeled header falling through to munInlineVal (plain Devanagari names)
      if (/^[\u0900-\u097F\s]+$/.test(palika.ne)) {
        const tr = parseDocument(
          makeVerticalLines([
            `${fullNe} · वडा नं. ५ कार्यालय`,
            "सम्पत्ति तथा भूमिकर रसिद",
            "रसिद नं.: ०८१-०००१",
            `जिल्ला: ${palika.district}`,
            "कित्ता नं.: १०१",
            "जम्मा रकम रु.: १०००",
          ]),
          "tax_receipt"
        );
        const trByKey = Object.fromEntries(tr.fields.map((f) => [f.key, f]));
        if (!trByKey.municipality.nepali.includes(palika.ne)) {
          munTruncations.push(`tax_receipt_inline:${palika.ne}(got=${trByKey.municipality.nepali})`);
        }
      }
    }

    expect(wardCorruptions).toEqual([]);
    expect(munTruncations).toEqual([]);
  });
});
