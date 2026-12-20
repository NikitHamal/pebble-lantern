import { describe, expect, it } from "vitest";
import { buildMarkdown, detectDocType, getDemoSample, parseDocument } from "../../src/lib/docParsers";
import type { LineResult } from "../../src/lib/ocrClient";

function makeLines(texts: string[]): LineResult[] {
  return texts.map((text, i) => ({
    box: [20, 20 + i * 32, 400, 24],
    text,
    confidence: 0.95,
    ms: 5,
  }));
}

function fieldMap(doc: ReturnType<typeof parseDocument>) {
  return Object.fromEntries(doc.fields.map((f) => [f.key, f]));
}

describe("docParsers document detection and field extraction", () => {
  it("auto-detects all four Nepali official document types", () => {
    expect(detectDocType(makeLines(["नेपाली नागरिकताको प्रमाणपत्र", "ना.प्र.नं.: २७-०१-७६-०४८२१"]))).toBe(
      "citizenship"
    );
    expect(detectDocType(makeLines(["जग्गाधनी दर्ता प्रमाण पुर्जा", "कित्ता नं.: ४८२"]))).toBe("lalpurja");
    expect(detectDocType(makeLines(["सम्पत्ति तथा भूमिकर रसिद", "आर्थिक वर्ष: २०८१/०८२"]))).toBe("tax_receipt");
    expect(detectDocType(makeLines(["कर चुक्ता प्रमाणपत्र", "स्थायी लेखा नं.: ६०९८२१४५३"]))).toBe(
      "tax_clearance"
    );
  });

  it("parses citizenship certificate fields and snaps district, name, and BS date", () => {
    const parsed = getDemoSample("citizenship");
    const fields = fieldMap(parsed);
    expect(parsed.docType).toBe("citizenship");
    expect(fields.citizenshipNo.english).toBe("27-01-76-04821");
    expect(fields.fullName.english).toContain("Basnet");
    expect(fields.sex.english).toBe("Male");
    expect(fields.dateOfBirth.english).toContain("July 28, 1999 A.D.");
    expect(fields.district.english).toBe("Kathmandu");
    expect(fields.wardNo.english).toBe("08");
  });

  it("parses lalpurja land ownership fields including area conversion", () => {
    const parsed = getDemoSample("lalpurja");
    const fields = fieldMap(parsed);
    expect(parsed.docType).toBe("lalpurja");
    expect(fields.ownerName.english).toContain("Shrestha");
    expect(fields.district.english).toBe("Lalitpur");
    expect(fields.kittaNo.english).toBe("482");
    expect(fields.area.english).toContain("sq. m");
    expect(fields.landType.english).toBe("Abal (Grade A)");
  });

  it("parses tax receipt fields including NPR words", () => {
    const lines = makeLines([
      "गौरादह नगरपालिका · वडा नं. ५ कार्यालय",
      "सम्पत्ति तथा भूमिकर रसिद",
      "रसिद नं.: ०८१-०९४२१",
      "आर्थिक वर्ष: २०८१/०८२",
      "मिति: २०८१-०९-१५",
      "करदाताको नाम: रमेश अधिकारि",
      "जिल्ला: झापा",
      "नगरपालिका: गौरादह नगरपालिका",
      "कित्ता नं.: ११२४",
      "कुल रकम: ४८५०",
    ]);
    const parsed = parseDocument(lines, "tax_receipt");
    const fields = fieldMap(parsed);
    expect(parsed.docType).toBe("tax_receipt");
    expect(fields.receiptNo.english).toBe("081-09421");
    expect(fields.fiscalYear.english).toBe("2081/082");
    expect(fields.district.english).toBe("Jhapa");
    expect(fields.totalPaid.english).toBe("NPR 4850");
    expect(fields.amountWords.english).toContain("Four Thousand");
  });

  it("parses tax clearance fields including PAN, fiscal year, and IRO office", () => {
    const lines = makeLines([
      "आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर",
      "कर चुक्ता प्रमाणपत्र",
      "प.सं.: २०८१/०८२",
      "च.नं.: ४१९२",
      "मिति: २०८२-०१-२२",
      "श्री लक्ष्मण खडका",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
      "जिल्ला: काठमान्डौ",
    ]);
    const parsed = parseDocument(lines);
    const fields = fieldMap(parsed);
    expect(parsed.docType).toBe("tax_clearance");
    expect(fields.refNo.english).toBe("4192");
    expect(fields.panNo.english).toBe("609821453");
    expect(fields.fiscalYear.english).toBe("2080/081");
    expect(fields.municipality.english).toBe("Inland Revenue Office, New Baneshwor");
    expect(fields.district.english).toBe("Kathmandu");
  });

  it("builds markdown output with extracted fields, tables, and raw lines", () => {
    const parsed = getDemoSample("tax_receipt");
    const md = buildMarkdown("receipt.pdf", 1, parsed.docType, parsed.fields, makeLines(["सम्पत्ति कर रसिद"]));
    expect(md).toContain("# Property / Land Tax Receipt — receipt.pdf (Page 1)");
    expect(md).toContain("| Field | Nepali | English |");
    expect(md).toContain("## Raw OCR Lines");
    expect(md).toContain("- सम्पत्ति कर रसिद");
  });
});
