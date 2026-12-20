import { describe, expect, it } from "vitest";
import { detectDocType, getDemoSample, parseDocument, type DocType } from "../../src/lib/docParsers";
import type { LineResult, TableResult } from "../../src/lib/ocrClient";
import { toMarkdownTable } from "../../src/lib/table";

function makeLines(texts: string[], startY = 20, stepY = 30): LineResult[] {
  return texts.map((text, idx) => ({
    box: [20, startY + idx * stepY, 420, 22],
    text,
    confidence: 0.95,
    ms: 10,
  }));
}

function fieldByKey(parsed: ReturnType<typeof parseDocument>, key: string) {
  return parsed.fields.find((f) => f.key === key);
}

describe("detectDocType", () => {
  it("detects all four Nepali official document types", () => {
    expect(detectDocType(makeLines(["नेपाली नागरिकताको प्रमाणपत्र", "ना.प्र.नं.: २७-०१-७६-०४८२१"]))).toBe(
      "citizenship"
    );
    expect(detectDocType(makeLines(["जग्गाधनी दर्ता प्रमाण पुर्जा", "कित्ता नं.: ४८२"]))).toBe("lalpurja");
    expect(detectDocType(makeLines(["कर चुक्ता प्रमाणपत्र", "स्थायी लेखा नं.: ६०९८२१४५३"]))).toBe(
      "tax_clearance"
    );
    expect(detectDocType(makeLines(["सम्पत्ति कर रसिद", "आर्थिक वर्ष: २०८१/०८२"]))).toBe("tax_receipt");
  });

  it("defaults to citizenship when no document keywords match", () => {
    expect(detectDocType(makeLines(["अज्ञात कागजात"]))).toBe("citizenship");
    expect(detectDocType([])).toBe("citizenship");
  });
});

describe("getDemoSample", () => {
  it("produces populated, gazetteer-snapped fields for every document type", () => {
    const types: DocType[] = ["citizenship", "lalpurja", "tax_receipt", "tax_clearance"];
    for (const docType of types) {
      const sample = getDemoSample(docType);
      expect(sample.docType).toBe(docType);
      expect(sample.detectedAuto).toBe(false);
      expect(sample.fields.length).toBeGreaterThan(0);
      expect(sample.snappedCount).toBeGreaterThan(0);
      expect(sample.avgConfidence).toBeGreaterThanOrEqual(90);
    }
  });

  it("snaps blurry citizenship typos and converts dates", () => {
    const sample = getDemoSample("citizenship");
    expect(fieldByKey(sample, "fullName")?.nepali).toBe("आभास बस्नेत");
    expect(fieldByKey(sample, "fullName")?.english).toBe("Aavash Basnet");
    expect(fieldByKey(sample, "fullName")?.snapped).toBe(true);
    expect(fieldByKey(sample, "district")?.nepali).toBe("काठमाडौं");
    expect(fieldByKey(sample, "district")?.english).toBe("Kathmandu");
    expect(fieldByKey(sample, "district")?.snapped).toBe(true);
    expect(fieldByKey(sample, "issueDate")?.english).toBe("2076-02-18 B.S. (June 1, 2019 A.D.)");
  });

  it("snaps lalpurja fields and converts Ropani-Aana-Paisa-Dam area", () => {
    const sample = getDemoSample("lalpurja");
    expect(fieldByKey(sample, "ownerName")?.nepali).toBe("प्रिया श्रेष्ठ");
    expect(fieldByKey(sample, "ownerName")?.english).toBe("Priya Shrestha");
    expect(fieldByKey(sample, "district")?.nepali).toBe("ललितपुर");
    expect(fieldByKey(sample, "district")?.english).toBe("Lalitpur");
    expect(fieldByKey(sample, "area")?.english).toContain("sq. m");
    expect(fieldByKey(sample, "area")?.badge).toBe("Area Converted");
    expect(fieldByKey(sample, "landType")?.english).toBe("Abal (Grade A)");
  });

  it("parses tax receipt demo fields and snaps taxpayer surname", () => {
    const sample = getDemoSample("tax_receipt");
    expect(fieldByKey(sample, "taxpayerName")?.nepali).toBe("रमेश अधिकारी");
    expect(fieldByKey(sample, "taxpayerName")?.english).toBe("Ramesh Adhikari");
    expect(fieldByKey(sample, "receiptNo")?.english).toBe("081-09421");
    expect(fieldByKey(sample, "fiscalYear")?.english).toBe("2081/082");
    expect(fieldByKey(sample, "paymentDate")?.english).toBe("2081-09-15 B.S. (December 30, 2024 A.D.)");
    expect(fieldByKey(sample, "kittaNo")?.english).toBe("1124");
    expect(fieldByKey(sample, "totalPaid")?.english).toContain("4850");
  });

  it("converts tax receipt total amount to English legal words", () => {
    const lines = makeLines([
      "सम्पत्ति तथा भूमिकर रसिद",
      "रसिद नं.: ०८१-०९४२१",
      "आर्थिक वर्ष: २०८१/०८२",
      "करदाताको नाम: रमेश अधिकारी",
      "जम्मा: ४८५०",
    ]);
    const parsed = parseDocument(lines);
    expect(parsed.docType).toBe("tax_receipt");
    expect(fieldByKey(parsed, "totalPaid")?.english).toBe("NPR 4850");
    expect(fieldByKey(parsed, "amountWords")?.english).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty Only"
    );
    expect(fieldByKey(parsed, "amountWords")?.badge).toBe("Auto-Words");
  });

  it("parses tax clearance PAN, fiscal year, and snapped surname/district", () => {
    const sample = getDemoSample("tax_clearance");
    expect(fieldByKey(sample, "applicantName")?.nepali).toBe("लक्ष्मण खड्का");
    expect(fieldByKey(sample, "applicantName")?.english).toBe("Laxman Khadka");
    expect(fieldByKey(sample, "panNo")?.english).toBe("609821453");
    expect(fieldByKey(sample, "fiscalYear")?.english).toBe("2080/081");
    expect(fieldByKey(sample, "district")?.english).toBe("Kathmandu");
  });
});

describe("parseDocument", () => {
  it("fuses Nepali front and English back citizenship details and separates birth vs permanent address", () => {
    const lines = makeLines([
      "नेपाल सरकार · गृह मन्त्रालय",
      "जिल्ला प्रशासन कार्यालय, कास्की",
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: ४०-०१-७८-०१२३४",
      "नाम थर: सीता गुरुङ",
      "लिङ्ग: महिला",
      "जन्म मिति: २०५६-०४-१२",
      "जन्म स्थान: जिल्ला कास्की",
      "न.पा.: पोखरा महानगरपालिका",
      "वडा नं.: ०७",
      "स्थायी बासस्थान: जिल्ला ललितपूर",
      "न.पा.: गोदावरी नगरपालिका",
      "वडा नं.: ०३",
      "बाबुको नाम थर: राम बहादुर गुरुङ",
      "ना.प्र.नं.: ४०-०१-५०-००९८७",
      "आमाको नाम थर: माया गुरुङ",
      "पतिको नाम थर: XXX",
      "जारी गर्ने अधिकारीको नाम थर: किरण शर्मा",
      "दर्जा: प्रशासकीय अधिकृत",
      "जारी मिति: २०७८-०१-०१",
      "Government of Nepal",
      "Citizenship Certificate No.: 40-01-78-01234",
      "Full Name: SITA GURUNG",
      "Sex: Female",
    ]);

    const parsed = parseDocument(lines);
    expect(parsed.docType).toBe("citizenship");
    expect(parsed.detectedAuto).toBe(true);
    expect(fieldByKey(parsed, "citizenshipNo")?.english).toBe("40-01-78-01234");
    expect(fieldByKey(parsed, "fullName")?.english).toBe("Sita Gurung");
    expect(fieldByKey(parsed, "fullName")?.badge).toBe("Front+Back");
    expect(fieldByKey(parsed, "sex")?.english).toBe("Female");
    expect(fieldByKey(parsed, "dateOfBirth")?.english).toBe("2056-04-12 B.S. (July 28, 1999 A.D.)");
    expect(fieldByKey(parsed, "birthDistrict")?.english).toBe("Kaski");
    expect(fieldByKey(parsed, "birthWardNo")?.english).toBe("07");
    expect(fieldByKey(parsed, "district")?.english).toBe("Lalitpur");
    expect(fieldByKey(parsed, "wardNo")?.english).toBe("03");
    expect(fieldByKey(parsed, "fatherCitizenshipNo")?.english).toBe("40-01-50-00987");
    expect(fieldByKey(parsed, "spouseName")?.english).toBe("N/A");
    expect(fieldByKey(parsed, "issuingDesignation")?.english).toBe("Administrative Officer");
    expect(fieldByKey(parsed, "issueDate")?.english).toBe("2078-01-01 B.S. (April 14, 2021 A.D.)");
  });

  it("falls back to English back Year/Month/Day DOB when front BS DOB is absent", () => {
    const lines = makeLines([
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "Government of Nepal",
      "Full Name: ABHAS BASNET",
      "Date of Birth: Year: 1999 Month: JUL Day: 28",
    ]);

    const parsed = parseDocument(lines, "citizenship");
    expect(fieldByKey(parsed, "dateOfBirth")?.english).toBe("1999-JUL-28 A.D.");
    expect(fieldByKey(parsed, "dateOfBirth")?.badge).toBe("B.S. → A.D.");
  });

  it.fails("preserves handwritten Devanagari month name in formatted English B.S. dateOfBirth", () => {
    const sample = getDemoSample("citizenship");
    const dob = fieldByKey(sample, "dateOfBirth");
    // Currently src/lib/docParsers.ts strips all Devanagari characters (including month "साउन"),
    // producing "2056 12 B.S. (July 28, 1999 A.D.)" instead of preserving the month.
    expect(dob?.english).toMatch(/Shrawan|Saun|04|साउन/i);
    expect(dob?.english).toContain("July 28, 1999 A.D.");
  });

  it("extracts Inland Revenue Office branch and table-backed income/tax for tax clearance", () => {
    const lines = makeLines([
      "नेपाल सरकार",
      "आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर",
      "कर चुक्ता प्रमाणपत्र",
      "च.नं.: ८०८१-१२३",
      "प.सं.: २०८०/८१",
      "जारी मिति: २०८१-०१-०१",
      "श्री रमेश अधिकारी",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/८१",
      "जिल्ला: काठमाडौं",
    ]);
    const grid = [
      ["पारिश्रमिक आय रु.", "दाखिला भएको आयकर रु."],
      ["८,५०,०००.००", "२५,५००.००"],
    ];
    const table: TableResult = {
      box: [20, 360, 440, 80],
      rows: 2,
      cols: 2,
      grid,
      cells: [],
      markdown: toMarkdownTable(grid),
    };

    const parsed = parseDocument(lines, undefined, [table]);
    expect(parsed.docType).toBe("tax_clearance");
    expect(fieldByKey(parsed, "municipality")?.english).toBe("Inland Revenue Office, New Baneshwor");
    expect(fieldByKey(parsed, "municipality")?.snapped).toBe(true);
    expect(fieldByKey(parsed, "taxableIncome")?.english).toBe("NPR 8,50,000.00");
    expect(fieldByKey(parsed, "taxPaid")?.english).toBe("NPR 25,500.00");
    expect(fieldByKey(parsed, "issueDate")?.english).toBe("2081-01-01 B.S. (April 13, 2024 A.D.)");
  });
});
