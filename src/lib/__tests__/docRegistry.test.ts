import { describe, expect, it } from "vitest";
import {
  applyNormalizedFieldEdit,
  classifyDocument,
  detectDocType,
  DOC_CATEGORY_GROUPS,
  DOC_META,
  getDemoSample,
  normalizeFieldValue,
  parseDocument,
  REGISTERED_DOC_TYPES,
  type DocType,
} from "../docParsers";
import { buildCertificateDocHtml } from "../../components/CertificatePreview";
import type { LineResult, TableResult } from "../ocrClient";

function mkLines(texts: string[]): LineResult[] {
  return texts.map((text, i) => ({
    box: [20, 20 + i * 32, 420, 24],
    text,
    confidence: 0.95,
    ms: 5,
  }));
}

describe("Modular Document Registry & Weighted Classifier", () => {
  it("registers all 7 commercial document types plus generic fallback", () => {
    expect(REGISTERED_DOC_TYPES).toEqual([
      "citizenship",
      "lalpurja",
      "tax_receipt",
      "tax_clearance",
      "pan_certificate",
      "pension",
      "agreement",
      "generic",
    ]);
    const groupedTypes = DOC_CATEGORY_GROUPS.flatMap((g) => g.types);
    expect(groupedTypes.sort()).toEqual([...REGISTERED_DOC_TYPES].sort());
    for (const dt of REGISTERED_DOC_TYPES) {
      expect(DOC_META[dt].short).toBeTruthy();
      expect(DOC_META[dt].title).toBeTruthy();
    }
  });

  it("disambiguates standalone PAN certificates from Tax Clearance certificates", () => {
    const panLines = mkLines([
      "नेपाल सरकार · अर्थ मन्त्रालय",
      "आन्तरिक राजस्व कार्यालय, ललितपुर",
      "स्थायी लेखा नम्बर दर्ता प्रमाणपत्र",
      "स्थायी लेखा नम्बर: ३०४८२९१५६",
      "करदाताको नाम: सुमन श्रेष्ठ",
      "दर्ता मिति: २०७८-०६-१४",
    ]);
    const panResult = classifyDocument(panLines);
    expect(panResult.docType).toBe("pan_certificate");
    expect(panResult.scores.pan_certificate).toBeGreaterThan(panResult.scores.tax_clearance);

    const taxClearanceLines = mkLines([
      "आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर",
      "कर चुक्ता प्रमाणपत्र",
      "च.नं.: ४१९२",
      "स्थायी लेखा नं.: ६०९८२१४५३",
      "आर्थिक वर्ष: २०८०/०८१",
      "पारिश्रमिक आय रु.: १५,६०,०००.००",
    ]);
    const tcResult = classifyDocument(taxClearanceLines);
    expect(tcResult.docType).toBe("tax_clearance");
    expect(tcResult.scores.tax_clearance).toBeGreaterThan(tcResult.scores.pan_certificate);
  });

  it("classifies pension, agreement, citizenship, lalpurja, and tax_receipt accurately", () => {
    expect(
      detectDocType(
        mkLines([
          "नेपाल सरकार · निवृत्तिभरण व्यवस्थापन कार्यालय",
          "निवृत्तिभरण अधिकार पत्र",
          "पट्टा नं.: ०७९-४४८२१",
          "अवकाश मिति: २०७९-०८-३०",
          "मासिक निवृत्तिभरण रु.: ३४५००",
        ])
      )
    ).toBe("pension");

    expect(
      detectDocType(
        mkLines([
          "घर बहाल सम्झौता पत्र",
          "प्रथम पक्ष: नारायण प्रसाद पौडेल",
          "द्वितीय पक्ष: अनिता गुरुङ",
          "साक्षी १: बिकास थापा",
        ])
      )
    ).toBe("agreement");

    expect(
      detectDocType(
        mkLines([
          "जिल्ला प्रशासन कार्यालय, काठमाडौं",
          "नेपाली नागरिकताको प्रमाणपत्र",
          "ना.प्र.नं.: २७-०१-७६-०४८२१",
        ])
      )
    ).toBe("citizenship");

    expect(
      detectDocType(
        mkLines([
          "मालपोत कार्यालय, ललितपुर",
          "जग्गाधनी दर्ता प्रमाण पुर्जा",
          "कित्ता नं.: ४८२",
          "क्षेत्रफल: ०-४-२-०",
        ])
      )
    ).toBe("lalpurja");

    expect(
      detectDocType(
        mkLines([
          "गौरादह नगरपालिका",
          "सम्पत्ति तथा भूमिकर रसिद",
          "रसिद नं.: ०८१-०९४२१",
          "जम्मा रकम रु.: ४८५०",
        ])
      )
    ).toBe("tax_receipt");
  });

  it("routes unrecognized or low-confidence text to generic instead of citizenship", () => {
    expect(detectDocType([])).toBe("generic");
    expect(
      detectDocType(
        mkLines([
          "सदस्यता प्रमाणपत्र",
          "सदस्यता नं.: ०८१-२२१०",
          "सदस्यको नाम: कविता महर्जन",
        ])
      )
    ).toBe("generic");
    expect(detectDocType(mkLines(["Random receipt note", "Item: Coffee", "Qty: 2"]))).toBe("generic");
  });
});

describe("Demo Samples & Dedicated Parsers (all 8 types)", () => {
  it("provides realistic demo samples with extracted fields for every registered type", () => {
    for (const dt of REGISTERED_DOC_TYPES) {
      const sample = getDemoSample(dt);
      expect(sample.docType).toBe(dt);
      expect(sample.fields.length).toBeGreaterThan(0);
      for (const f of sample.fields) {
        expect(f.normalizer).toBeTruthy();
      }
    }
  });

  it("extracts required fields for pan_certificate, pension, agreement, and generic", () => {
    const pan = getDemoSample("pan_certificate");
    const panMap = Object.fromEntries(pan.fields.map((f) => [f.key, f.english]));
    expect(panMap.panNo).toBe("304829156");
    expect(panMap.taxpayerName).toContain("Shrestha");
    expect(panMap.district).toBe("Lalitpur");
    expect(panMap.registrationDate).toContain("2078-06-14 B.S.");
    expect(panMap.issuingOffice).toContain("Inland Revenue Office");

    const pension = getDemoSample("pension");
    const penMap = Object.fromEntries(pension.fields.map((f) => [f.key, f.english]));
    expect(penMap.pattaNo).toBe("079-44821");
    expect(penMap.pensionerName).toContain("Karki");
    expect(penMap.retirementDate).toContain("2079-08-29 B.S.");
    expect(penMap.monthlyAmount).toBe("NPR 34500");
    expect(penMap.amountWords).toBeTruthy();
    expect(penMap.bankAccountNo).toBe("3020100048291010");
    expect(pension.tables?.[0]?.rows.length).toBeGreaterThanOrEqual(2);

    const agreement = getDemoSample("agreement");
    const agrMap = Object.fromEntries(agreement.fields.map((f) => [f.key, f.english]));
    expect(agrMap.agreementTitle).toContain("Agreement");
    expect(agrMap.executionDate).toContain("2081-11-05 B.S.");
    expect(agrMap.firstParty).toBeTruthy();
    expect(agrMap.secondParty).toBeTruthy();
    expect(agrMap.considerationAmount).toBe("NPR 45000");
    expect(agreement.tables?.[0]?.rows.length).toBe(2);

    const generic = getDemoSample("generic");
    expect(generic.fields.length).toBeGreaterThanOrEqual(4);
  });

  it("preserves backward-compatible field keys for citizenship, lalpurja, tax_receipt, tax_clearance", () => {
    const ctzKeys = getDemoSample("citizenship").fields.map((f) => f.key);
    expect(ctzKeys).toContain("citizenshipNo");
    expect(ctzKeys).toContain("fullName");
    expect(ctzKeys).toContain("birthDistrict");
    expect(ctzKeys).toContain("district");

    const lpKeys = getDemoSample("lalpurja").fields.map((f) => f.key);
    expect(lpKeys).toEqual([
      "ownerName",
      "fatherName",
      "district",
      "municipality",
      "wardNo",
      "sheetNo",
      "kittaNo",
      "area",
      "landType",
      "office",
    ]);

    const trKeys = getDemoSample("tax_receipt").fields.map((f) => f.key);
    expect(trKeys).toEqual([
      "receiptNo",
      "fiscalYear",
      "paymentDate",
      "taxpayerName",
      "municipality",
      "district",
      "kittaNo",
      "totalPaid",
      "amountWords",
    ]);

    const tcKeys = getDemoSample("tax_clearance").fields.map((f) => f.key);
    expect(tcKeys).toEqual([
      "refNo",
      "dispatchNo",
      "issueDate",
      "applicantName",
      "panNo",
      "fiscalYear",
      "taxableIncome",
      "taxPaid",
      "municipality",
      "district",
    ]);
  });
});

describe("Multi-Row Structured Table Extraction", () => {
  it("parses multi-parcel Lalpurja rows from OCR TableResult", () => {
    const lines = mkLines([
      "मालपोत कार्यालय, ललितपुर",
      "जग्गाधनी दर्ता प्रमाण पुर्जा",
      "जग्गाधनीको नाम थर: प्रिया श्रेष्ठ",
    ]);
    const table: TableResult = {
      box: [20, 150, 500, 160],
      rows: 3,
      cols: 4,
      grid: [
        ["नक्सा सिट नं.", "कित्ता नं.", "क्षेत्रफल", "किसिम"],
        ["१०२-११८५-१४", "४८२", "०-४-२-०", "अब्बल"],
        ["१०२-११८५-१४", "४८३", "०-६-०-०", "दोयम"],
      ],
      cells: [],
      markdown: "",
    };

    const parsed = parseDocument(lines, undefined, [table]);
    expect(parsed.docType).toBe("lalpurja");
    expect(parsed.tables).toHaveLength(1);
    expect(parsed.tables![0].rows).toHaveLength(2);
    expect(parsed.tables![0].rows[0].kittaNo).toBe("482");
    expect(parsed.tables![0].rows[0].landType).toBe("Abal (Grade A)");
    expect(parsed.tables![0].rows[1].kittaNo).toBe("483");
    expect(parsed.tables![0].rows[1].landType).toBe("Doyam (Grade B)");
  });

  it("parses multi-year Tax Clearance schedule from OCR TableResult and row-grouped lines", () => {
    const demoTc = getDemoSample("tax_clearance");
    expect(demoTc.tables).toHaveLength(1);
    expect(demoTc.tables![0].rows).toHaveLength(3);
    expect(demoTc.tables![0].rows[0].fiscalYear).toBe("2078/079");
    expect(demoTc.tables![0].rows[2].fiscalYear).toBe("2080/081");

    const table: TableResult = {
      box: [20, 200, 520, 140],
      rows: 3,
      cols: 3,
      grid: [
        ["आर्थिक वर्ष", "पारिश्रमिक आय रु.", "दाखिला आयकर रु."],
        ["२०७९/०८०", "१४,२०,०००.००", "१,८४,०००.००"],
        ["२०८०/०८१", "१५,६०,०००.००", "२,१२,०००.००"],
      ],
      cells: [],
      markdown: "",
    };
    const parsed = parseDocument(mkLines(["कर चुक्ता प्रमाणपत्र", "स्थायी लेखा नं.: ६०९८२१४५३"]), undefined, [table]);
    expect(parsed.docType).toBe("tax_clearance");
    expect(parsed.tables![0].rows).toHaveLength(2);
    expect(parsed.tables![0].rows[0].taxableIncome).toBe("14,20,000.00");
    expect(parsed.tables![0].rows[1].taxPaid).toBe("2,12,000.00");
  });
});

describe("Registry-Driven Field Normalizer", () => {
  it("normalizes all 8 NormalizerKind types without hardcoded key lists", () => {
    expect(normalizeFieldValue({ normalizer: "district" }, "काठमान्डौ", { snapNepali: true }).patch.english).toBe(
      "Kathmandu"
    );
    expect(normalizeFieldValue({ normalizer: "municipality" }, "गोदावरी नगरपालिका").patch.english).toContain(
      "Godawari"
    );
    expect(normalizeFieldValue({ normalizer: "person_name" }, "आभास वसनेत").patch.english).toContain("Basnet");
    expect(normalizeFieldValue({ normalizer: "bs_date" }, "२०८१-०१-०१").patch.english).toBe(
      "2081-01-01 B.S. (April 13, 2024 A.D.)"
    );
    expect(normalizeFieldValue({ normalizer: "nepal_area" }, "०-४-२-०").patch.english).toContain("0-4-2-0");
    expect(normalizeFieldValue({ normalizer: "numeric_code" }, "६०९८२१४५३").patch.english).toBe("609821453");
    expect(normalizeFieldValue({ normalizer: "text" }, "वडा नं. ५").patch.english).toBe("Ward No. 5");

    const pension = getDemoSample("pension");
    const updated = applyNormalizedFieldEdit(pension.fields, "monthlyAmount", "४२०००");
    expect(updated.find((f) => f.key === "monthlyAmount")?.english).toBe("NPR 42000");
    expect(updated.find((f) => f.key === "amountWords")?.english).toContain("Forty Two Thousand");
  });
});

describe("Declarative Word .doc Export", () => {
  it("generates inline-CSS Word .doc HTML with structured sections and tables for all 8 types", () => {
    const typesWithTables: DocType[] = ["lalpurja", "tax_clearance", "pension", "agreement"];
    for (const dt of REGISTERED_DOC_TYPES) {
      const sample = getDemoSample(dt);
      const html = buildCertificateDocHtml(dt, sample.fields, sample.tables ?? []);
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain("Times New Roman");
      if (typesWithTables.includes(dt)) {
        expect(html).toContain("<thead>");
        expect(html).toContain("<tbody>");
      }
      if (dt === "tax_clearance") {
        expect(html).toContain("Rule 26");
        expect(html).toContain("Cleared Fiscal Year Schedule");
        expect(html).toContain("Office Seal");
      }
    }
  });
});
