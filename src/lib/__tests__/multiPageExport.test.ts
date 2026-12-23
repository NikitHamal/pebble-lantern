import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CertificatePreview,
  buildCertificatePlainText,
  buildMultiPageCertificateDocHtml,
} from "../../components/CertificatePreview";
import type { ExtractedField } from "../docParsers";
import {
  buildExportFilename,
  buildExportPayload,
  buildMarkdown,
  buildMultiPageExportJson,
  buildMultiPageExportPayload,
  buildMultiPageMarkdown,
  buildMultiPageText,
  formatTranslatedPageText,
  type ExportPageData,
} from "../export";
import {
  mergePageFields,
  partitionCertificateSections,
  resolveDocumentType,
  type CertificatePageInput,
} from "../fieldMerge";
import type { LineResult, TableResult } from "../ocrClient";

function makeField(
  overrides: Partial<ExtractedField> & Pick<ExtractedField, "key" | "label">
): ExtractedField {
  return {
    labelNe: "",
    nepali: "",
    english: "",
    group: "identity",
    ...overrides,
  };
}

describe("multi-page export builders", () => {
  const page1Table: TableResult = {
    box: [10, 100, 300, 80],
    rows: 2,
    cols: 2,
    grid: [
      ["Fiscal Year", "Tax Paid"],
      ["2080/81", "25,500"],
    ],
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "Fiscal Year" },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "Tax Paid" },
    ],
    markdown: "| Fiscal Year | Tax Paid |\n| --- | --- |\n| 2080/81 | 25,500 |",
  };

  const page1Lines: LineResult[] = [
    { box: [10, 10, 200, 20], text: "कर चुक्ता प्रमाणपत्र", confidence: 0.96, ms: 8 },
  ];

  const page2Lines: LineResult[] = [
    { box: [10, 10, 220, 20], text: "कार्यालय प्रमुखको दस्तखत", confidence: 0.92, ms: 9, review: true },
  ];

  const page1: ExportPageData = {
    page: 1,
    documentType: "tax_clearance",
    fields: [
      makeField({
        key: "panNo",
        label: "PAN Number",
        nepali: "६०९८२१४५३",
        english: "609821453",
        group: "financial",
      }),
    ],
    tables: [page1Table],
    lines: page1Lines,
    plainText: "कर चुक्ता प्रमाणपत्र",
    translationProvider: "offline-glossary",
    translatedText: "Tax Clearance Certificate",
  };

  const page2: ExportPageData = {
    page: 2,
    documentType: "tax_clearance",
    fields: [
      makeField({
        key: "issuingOfficer",
        label: "Issuing Officer",
        nepali: "हरि प्रसाद शर्मा",
        english: "Hari Prasad Sharma",
        group: "office",
      }),
    ],
    tables: [],
    lines: page2Lines,
    plainText: "कार्यालय प्रमुखको दस्तखत",
    translationProvider: "offline-glossary",
    translatedText: "Signature of Office Chief",
  };

  it("orders pages ascending in buildMultiPageText and respects translated vs raw mode", () => {
    const translated = buildMultiPageText([page2, page1], "translated");
    expect(translated).toBe(
      "=== Page 1 ===\nTax Clearance Certificate\n\n| Fiscal Year | Tax Paid |\n| --- | --- |\n| 2080/81 | 25,500 |\n\n=== Page 2 ===\nSignature of Office Chief"
    );

    const raw = buildMultiPageText([page2, page1], "raw");
    expect(raw).toBe(
      "=== Page 1 ===\nकर चुक्ता प्रमाणपत्र\n\n=== Page 2 ===\nकार्यालय प्रमुखको दस्तखत"
    );
  });

  it("returns plain text without page wrapper for single-page buildMultiPageText", () => {
    expect(buildMultiPageText([page1], "translated")).toBe(
      "Tax Clearance Certificate\n\n| Fiscal Year | Tax Paid |\n| --- | --- |\n| 2080/81 | 25,500 |"
    );
    expect(buildMultiPageText([page2], "translated")).toBe("Signature of Office Chief");
    expect(buildMultiPageText([page1], "raw")).toBe("कर चुक्ता प्रमाणपत्र");
  });

  it("appends preferred English table Markdown in translated text output without duplicating raw pipe tables", () => {
    const translatedTable: TableResult = {
      box: [10, 100, 300, 80],
      rows: 2,
      cols: 2,
      grid: [
        ["आर्थिक वर्ष", "कर रकम"],
        ["२०८०/८१", "२५,५००"],
      ],
      englishGrid: [
        ["Fiscal Year", "Tax Amount"],
        ["2080/81", "25,500"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "आर्थिक वर्ष", english: "Fiscal Year" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "कर रकम", english: "Tax Amount" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "२०८०/८१", english: "2080/81" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "२५,५००", english: "25,500" },
      ],
      markdown: "| आर्थिक वर्ष | कर रकम |\n| --- | --- |\n| २०८०/८१ | २५,५०० |",
      englishMarkdown: "| Fiscal Year | Tax Amount |\n| --- | --- |\n| 2080/81 | 25,500 |",
    };

    // Single-page helper strips any leaked pipe table in prose and appends preferred English table once
    const singleWithLeakedPipe = formatTranslatedPageText(
      "Header prose\n\n| raw | leaked |\n| --- | --- |\n| a | b |\n\nFooter prose",
      [translatedTable]
    );
    expect(singleWithLeakedPipe).toBe(
      "Header prose\n\nFooter prose\n\n| Fiscal Year | Tax Amount |\n| --- | --- |\n| 2080/81 | 25,500 |"
    );
    expect(singleWithLeakedPipe).not.toContain("| raw | leaked |");

    // Table-only page (empty prose) still emits the translated table
    expect(formatTranslatedPageText("", [translatedTable])).toBe(
      "| Fiscal Year | Tax Amount |\n| --- | --- |\n| 2080/81 | 25,500 |"
    );

    // Multi-page text includes preferred English table Markdown on the page with tables
    const multi = buildMultiPageText(
      [
        { ...page1, tables: [translatedTable], translatedText: "Tax Clearance Summary" },
        page2,
      ],
      "translated"
    );
    expect(multi).toBe(
      "=== Page 1 ===\nTax Clearance Summary\n\n| Fiscal Year | Tax Amount |\n| --- | --- |\n| 2080/81 | 25,500 |\n\n=== Page 2 ===\nSignature of Office Chief"
    );
  });

  it("builds ordered multi-page Markdown with per-page headings, fields, translations, tables, and lines", () => {
    const md = buildMultiPageMarkdown("tax-packet.pdf", 2, [page2, page1]);
    expect(md).toContain("# Tax Clearance Certificate — tax-packet.pdf (2 pages)");
    expect(md.indexOf("## Page 1 — Tax Clearance Certificate")).toBeLessThan(
      md.indexOf("## Page 2 — Tax Clearance Certificate")
    );
    expect(md).toContain("| PAN Number | ६०९८२१४५३ | 609821453 |");
    expect(md).toContain("### Translated Text\n\nTax Clearance Certificate");
    expect(md).toContain("### Detected Tables\n\n| Fiscal Year | Tax Paid |");
    expect(md).toContain("| Issuing Officer | हरि प्रसाद शर्मा | Hari Prasad Sharma |");
    expect(md).toContain("### Translated Text\n\nSignature of Office Chief");
    expect(md).toContain("- कार्यालय प्रमुखको दस्तखत _(review)_");
  });

  it("delegates single-page buildMultiPageMarkdown to buildMarkdown for backwards compatibility", () => {
    const multi = buildMultiPageMarkdown("single.png", 1, [page1]);
    const single = buildMarkdown(
      "single.png",
      1,
      page1.documentType,
      page1.fields,
      page1.lines,
      page1.tables,
      page1.translatedText
    );
    expect(multi).toBe(single);
  });

  it("builds ordered multi-page JSON payloads with a pages array while keeping buildExportPayload compatible", () => {
    const payload = buildMultiPageExportPayload({
      file: "tax-packet.pdf",
      pageCount: 3,
      pages: [page2, page1],
      translationProvider: "offline-glossary",
    });

    expect(payload.file).toBe("tax-packet.pdf");
    expect(payload.pageCount).toBe(3);
    expect(payload.scannedPages).toBe(2);
    expect(payload.documentType).toBe("tax_clearance");
    expect(payload.translationProvider).toBe("offline-glossary");
    expect(payload.pages).toHaveLength(2);
    expect(payload.pages[0].page).toBe(1);
    expect(payload.pages[1].page).toBe(2);
    expect(payload.pages[0].translatedText).toBe("Tax Clearance Certificate");
    expect(payload.pages[1].translatedText).toBe("Signature of Office Chief");
    expect(payload.pages[0].tables).toHaveLength(1);
    expect(payload.pages[1].lines[0].review).toBe(true);

    const parsed = JSON.parse(
      buildMultiPageExportJson({
        file: "tax-packet.pdf",
        pageCount: 3,
        pages: [page2, page1],
        translationProvider: "offline-glossary",
      })
    );
    expect(parsed).toEqual(payload);

    // Verify single-page buildExportPayload stays unchanged
    const single = buildExportPayload({
      file: "tax-packet.pdf",
      page: 1,
      pageCount: 1,
      documentType: "tax_clearance",
      fields: page1.fields,
      tables: page1.tables,
      lines: page1.lines,
    });
    expect(single.page).toBe(1);
    expect("pages" in single).toBe(false);
  });

  it("formats full-document and single-page download filenames accurately", () => {
    expect(buildExportFilename("citizenship-scan.pdf", "md", "all", 2)).toBe("citizenship-scan.md");
    expect(buildExportFilename("citizenship-scan.pdf", "md", "current", 2)).toBe("citizenship-scan-p2.md");
    expect(buildExportFilename("tax.report.pdf", "json", "all", 1)).toBe("tax.report.json");
    expect(buildExportFilename("tax.report.pdf", "txt", "current", 3)).toBe("tax.report-p3.txt");
    expect(buildExportFilename(null, "doc", "all", 1)).toBe("ocr.doc");
    expect(buildExportFilename(null, "doc", "current", 1)).toBe("ocr-p1.doc");
  });
});

describe("cross-page field merging", () => {
  it("merges front Nepali details and back English details of a two-sided citizenship PDF", () => {
    const frontPage: CertificatePageInput = {
      page: 1,
      docType: "citizenship",
      fields: [
        makeField({
          key: "citizenshipNo",
          label: "Citizenship No.",
          nepali: "१२-०१-७५-०१२३४",
          english: "12-01-75-01234",
          sourceConfidence: 0.91,
        }),
        makeField({
          key: "fullName",
          label: "Full Name",
          nepali: "आभास बस्नेत",
          english: "Abhas Basnet",
          sourceConfidence: 0.84,
        }),
        makeField({
          key: "fatherName",
          label: "Father's Name",
          nepali: "राम बहादुर बस्नेत",
          english: "Ram Bahadur Basnet",
          sourceConfidence: 0.9,
          group: "family",
        }),
        makeField({
          key: "dateOfBirth",
          label: "Date of Birth",
          nepali: "२०५७-१०-१६",
          english: "2057-10-16 B.S.",
          sourceConfidence: 0.89,
        }),
        makeField({
          key: "issuingOfficer",
          label: "Issuing Officer",
          nepali: "",
          english: "",
          group: "office",
        }),
      ],
    };

    const backPage: CertificatePageInput = {
      page: 2,
      docType: "citizenship",
      fields: [
        makeField({
          key: "citizenshipNo",
          label: "Citizenship No.",
          nepali: "",
          english: "12-01-75-01234",
          sourceConfidence: 0.95,
        }),
        makeField({
          key: "fullName",
          label: "Full Name",
          nepali: "",
          english: "ABHAS BASNET",
          sourceConfidence: 0.97,
        }),
        makeField({
          key: "dateOfBirth",
          label: "Date of Birth",
          nepali: "",
          english: "2001-01-29 A.D.",
          sourceConfidence: 0.96,
        }),
        makeField({
          key: "issuingOfficer",
          label: "Issuing Officer",
          nepali: "",
          english: "Hari Prasad Sharma",
          sourceConfidence: 0.94,
          group: "office",
        }),
      ],
    };

    // Order of input array does not change deterministic result
    const mergedForward = mergePageFields([frontPage, backPage]);
    const mergedReverse = mergePageFields([backPage, frontPage]);
    expect(mergedForward).toEqual(mergedReverse);

    const byKey = Object.fromEntries(mergedForward.map((f) => [f.key, f]));
    expect(byKey.fullName.nepali).toBe("आभास बस्नेत");
    expect(byKey.fullName.english).toBe("ABHAS BASNET");
    expect(byKey.fatherName.english).toBe("Ram Bahadur Basnet");
    expect(byKey.issuingOfficer.english).toBe("Hari Prasad Sharma");
    // Combines front B.S. and back A.D. into dual date format
    expect(byKey.dateOfBirth.english).toBe("2057-10-16 B.S. (2001-01-29 A.D.)");
  });

  it("prefers user-edited values over higher-confidence OCR values", () => {
    const page1: CertificatePageInput = {
      page: 1,
      docType: "citizenship",
      fields: [
        makeField({
          key: "fullName",
          label: "Full Name",
          nepali: "आभास बस्नेत",
          english: "Aabhas Basnet",
          sourceConfidence: 0.65,
          englishUserEdited: true,
        }),
        makeField({
          key: "district",
          label: "District",
          nepali: "कास्की",
          english: "Kaski",
          sourceConfidence: 0.7,
          userEdited: true,
          group: "address",
        }),
      ],
    };
    const page2: CertificatePageInput = {
      page: 2,
      docType: "citizenship",
      fields: [
        makeField({
          key: "fullName",
          label: "Full Name",
          nepali: "अभास बस्नेत",
          english: "ABHAS BASNET",
          sourceConfidence: 0.99,
        }),
        makeField({
          key: "district",
          label: "District",
          nepali: "काठमान्डौ",
          english: "Kathmandu",
          sourceConfidence: 0.98,
          group: "address",
        }),
      ],
    };

    const merged = mergePageFields([page1, page2]);
    const byKey = Object.fromEntries(merged.map((f) => [f.key, f]));
    expect(byKey.fullName.english).toBe("Aabhas Basnet");
    expect(byKey.district.english).toBe("Kaski");
    expect(byKey.district.nepali).toBe("कास्की");
  });

  it("merges 2036-2039 B.S. dates with A.D. dates into dual date format", () => {
    const frontPage: CertificatePageInput = {
      page: 1,
      docType: "citizenship",
      fields: [
        makeField({
          key: "dateOfBirth",
          label: "Date of Birth",
          nepali: "२०३८-०५-१०",
          english: "2038-05-10",
          sourceConfidence: 0.9,
        }),
      ],
    };
    const backPage: CertificatePageInput = {
      page: 2,
      docType: "citizenship",
      fields: [
        makeField({
          key: "dateOfBirth",
          label: "Date of Birth",
          nepali: "",
          english: "1981-08-26",
          sourceConfidence: 0.95,
        }),
      ],
    };

    const merged = mergePageFields([frontPage, backPage]);
    const dob = merged.find((f) => f.key === "dateOfBirth");
    expect(dob?.english).toBe("2038-05-10 (1981-08-26)");
  });

  it("preserves user-cleared fields and derives edit flags from winning candidates only", () => {
    const page1: CertificatePageInput = {
      page: 1,
      docType: "citizenship",
      fields: [
        makeField({
          key: "fatherName",
          label: "Father's Name",
          nepali: "",
          english: "",
          sourceConfidence: 0.5,
          userEdited: true,
          group: "family",
        }),
        makeField({
          key: "fullName",
          label: "Full Name",
          nepali: "",
          english: "",
          sourceConfidence: 0.5,
          englishUserEdited: true,
        }),
        makeField({
          key: "dateOfBirth",
          label: "Date of Birth",
          nepali: "",
          english: "",
          sourceConfidence: 0.5,
          userEdited: true,
        }),
        makeField({
          key: "district",
          label: "District",
          nepali: "कास्की",
          english: "Kaski",
          sourceConfidence: 0.6,
          englishUserEdited: true,
          group: "address",
        }),
      ],
    };

    const page2: CertificatePageInput = {
      page: 2,
      docType: "citizenship",
      fields: [
        makeField({
          key: "fatherName",
          label: "Father's Name",
          nepali: "अस्पष्ट नाम",
          english: "OCR NOISE",
          sourceConfidence: 0.95,
          group: "family",
        }),
        makeField({
          key: "fullName",
          label: "Full Name",
          nepali: "आभास बस्नेत",
          english: "ABHAS BASNET",
          sourceConfidence: 0.96,
        }),
        makeField({
          key: "dateOfBirth",
          label: "Date of Birth",
          nepali: "",
          english: "1999-07-28 A.D.",
          sourceConfidence: 0.96,
        }),
        makeField({
          key: "district",
          label: "District",
          nepali: "ललितपुर",
          english: "Lalitpur",
          sourceConfidence: 0.95,
          userEdited: true,
          group: "address",
        }),
      ],
    };

    const merged = mergePageFields([page1, page2]);
    const byKey = Object.fromEntries(merged.map((f) => [f.key, f]));

    // User-cleared field on page 1 is not resurrected by unedited page 2 OCR
    expect(byKey.fatherName.nepali).toBe("");
    expect(byKey.fatherName.english).toBe("");
    expect(byKey.fatherName.userEdited).toBe(true);

    // Clearing only English preserves unedited Nepali OCR from page 2
    expect(byKey.fullName.english).toBe("");
    expect(byKey.fullName.nepali).toBe("आभास बस्नेत");
    expect(byKey.fullName.englishUserEdited).toBe(true);
    expect(byKey.fullName.userEdited).toBeUndefined();

    // User-cleared dateOfBirth skips dual-date auto-combining
    expect(byKey.dateOfBirth.english).toBe("");
    expect(byKey.dateOfBirth.nepali).toBe("");
    expect(byKey.dateOfBirth.userEdited).toBe(true);

    // Discarded candidate's englishUserEdited does not leak onto winning candidate
    expect(byKey.district.english).toBe("Lalitpur");
    expect(byKey.district.nepali).toBe("ललितपुर");
    expect(byKey.district.userEdited).toBe(true);
    expect(byKey.district.englishUserEdited).toBeUndefined();
  });

  it("resolves document type to citizenship when page 1 is citizenship", () => {
    const pages: CertificatePageInput[] = [
      { page: 1, docType: "citizenship", fields: [] },
      { page: 2, docType: "tax_clearance", fields: [] },
    ];
    expect(resolveDocumentType(pages, "tax_clearance")).toBe("citizenship");
    expect(resolveDocumentType([{ page: 1, docType: "lalpurja", fields: [] }], "lalpurja")).toBe("lalpurja");
  });
});

describe("mixed-type PDF typed sections", () => {
  it("partitions contiguous citizenship pages together and isolates non-citizenship pages", () => {
    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "citizenship",
        fields: [
          makeField({ key: "fullName", label: "Full Name", nepali: "सीता थापा", english: "Sita Thapa", sourceConfidence: 0.8 }),
          makeField({ key: "dateOfBirth", label: "Date of Birth", english: "2055-04-12 B.S.", sourceConfidence: 0.9 }),
          makeField({ key: "district", label: "Permanent District", english: "Kaski", sourceConfidence: 0.7, group: "address" }),
        ],
      },
      {
        page: 2,
        docType: "citizenship",
        fields: [
          makeField({ key: "fullName", label: "Full Name", english: "SITA THAPA", sourceConfidence: 0.95 }),
          makeField({ key: "dateOfBirth", label: "Date of Birth", english: "1998-07-28 A.D.", sourceConfidence: 0.95 }),
        ],
      },
      {
        page: 3,
        docType: "tax_clearance",
        fields: [
          makeField({ key: "panNo", label: "PAN Number", english: "123456789", sourceConfidence: 0.95, group: "financial" }),
          makeField({ key: "taxPaid", label: "Income Tax Paid (NPR)", english: "50,000", sourceConfidence: 0.95, group: "financial" }),
          makeField({ key: "district", label: "District", english: "Kathmandu", sourceConfidence: 0.95, group: "address" }),
        ],
      },
    ];

    const sections = partitionCertificateSections(pages);
    expect(sections).toHaveLength(2);
    expect(sections[0].docType).toBe("citizenship");
    expect(sections[0].pages.map((p) => p.page)).toEqual([1, 2]);
    expect(sections[0].fields.find((f) => f.key === "dateOfBirth")?.english).toBe(
      "2055-04-12 B.S. (1998-07-28 A.D.)"
    );
    expect(sections[0].fields.find((f) => f.key === "district")?.english).toBe("Kaski");

    expect(sections[1].docType).toBe("tax_clearance");
    expect(sections[1].pages.map((p) => p.page)).toEqual([3]);
    expect(sections[1].fields.find((f) => f.key === "panNo")?.english).toBe("123456789");
    expect(sections[1].fields.find((f) => f.key === "taxPaid")?.english).toBe("50,000");
    expect(sections[1].fields.find((f) => f.key === "district")?.english).toBe("Kathmandu");
  });

  it("preserves both citizenship and tax clearance fields without shared-key overwrites across preview, Word HTML, and plain text", () => {
    const taxTable: TableResult = {
      box: [0, 0, 200, 80],
      rows: 2,
      cols: 2,
      grid: [
        ["Fiscal Year", "Tax Paid"],
        ["2080/81", "50,000"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "Fiscal Year", english: "Fiscal Year" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "Tax Paid", english: "Tax Paid" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "2080/81", english: "2080/81" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "50,000", english: "50,000" },
      ],
      markdown: "| Fiscal Year | Tax Paid |\n| --- | --- |\n| 2080/81 | 50,000 |",
    };

    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "citizenship",
        fields: [
          makeField({ key: "fullName", label: "Full Name", english: "Ram Gurung", sourceConfidence: 0.7 }),
          makeField({ key: "district", label: "Permanent District", english: "Kaski", sourceConfidence: 0.7, group: "address" }),
          makeField({ key: "municipality", label: "Permanent Municipality / VDC", english: "Pokhara", sourceConfidence: 0.7, group: "address" }),
        ],
      },
      {
        page: 2,
        docType: "tax_clearance",
        fields: [
          makeField({ key: "applicantName", label: "Applicant / Entity Name", english: "Ram Gurung Pvt. Ltd.", sourceConfidence: 0.95 }),
          makeField({ key: "panNo", label: "PAN Number", english: "123456789", sourceConfidence: 0.95, group: "financial" }),
          makeField({ key: "taxPaid", label: "Income Tax Paid (NPR)", english: "50,000", sourceConfidence: 0.95, group: "financial" }),
          makeField({ key: "district", label: "District", english: "Kathmandu", sourceConfidence: 0.95, group: "address" }),
          makeField({ key: "municipality", label: "Issuing Office", english: "Lalitpur", sourceConfidence: 0.95, group: "address" }),
        ],
        tables: [taxTable],
      },
    ];

    // 1. Word HTML export
    const html = buildMultiPageCertificateDocHtml(pages, "citizenship", pages[0].fields, "all");
    const citHtmlIdx = html.indexOf("Nepali Citizenship Certificate");
    const taxHtmlIdx = html.indexOf("TAX CLEARANCE CERTIFICATE");
    expect(citHtmlIdx).toBeGreaterThan(-1);
    expect(taxHtmlIdx).toBeGreaterThan(citHtmlIdx);
    expect(html).toContain("page-break-before:always");
    expect(html).toContain("Page 1 of 2");
    expect(html).toContain("Page 2 of 2");
    const citHtmlSection = html.slice(citHtmlIdx, taxHtmlIdx);
    const taxHtmlSection = html.slice(taxHtmlIdx);
    expect(citHtmlSection).toContain("Kaski");
    expect(citHtmlSection).toContain("Pokhara");
    expect(citHtmlSection).not.toContain("Kathmandu");
    expect(citHtmlSection).not.toContain("Lalitpur");
    expect(taxHtmlSection).toContain("123456789");
    expect(taxHtmlSection).toContain("50,000");
    expect(taxHtmlSection).toContain("Ram Gurung Pvt. Ltd.");
    expect(taxHtmlSection).toContain("Kathmandu");
    expect(taxHtmlSection).toContain("Lalitpur");
    expect(taxHtmlSection).toContain("Tax Assessment Schedule");

    // 2. Plain text export
    const plain = buildCertificatePlainText("citizenship", pages[0].fields, pages, "all");
    const citPlainIdx = plain.indexOf("NEPALI CITIZENSHIP CERTIFICATE");
    const taxPlainIdx = plain.indexOf("TAX CLEARANCE CERTIFICATE");
    expect(citPlainIdx).toBeGreaterThan(-1);
    expect(taxPlainIdx).toBeGreaterThan(citPlainIdx);
    expect(plain).toContain("--- Page 1 of 2 ---");
    expect(plain).toContain("--- Page 2 of 2 ---");
    const citPlainSection = plain.slice(citPlainIdx, taxPlainIdx);
    const taxPlainSection = plain.slice(taxPlainIdx);
    expect(citPlainSection).toContain("Permanent District: Kaski");
    expect(citPlainSection).toContain("Permanent Municipality / VDC: Pokhara");
    expect(citPlainSection).not.toContain("Kathmandu");
    expect(taxPlainSection).toContain("PAN Number: 123456789");
    expect(taxPlainSection).toContain("Income Tax Paid (NPR): 50,000");
    expect(taxPlainSection).toContain("District: Kathmandu");
    expect(taxPlainSection).toContain("Issuing Office: Lalitpur");
    expect(taxPlainSection).toContain("2080/81 | 50,000");

    // 3. Document preview (React)
    const markup = renderToStaticMarkup(
      React.createElement(CertificatePreview, {
        docType: "citizenship",
        fields: pages[0].fields,
        pages,
        pageCount: 2,
        exportScope: "all",
      })
    );
    const citMarkupIdx = markup.indexOf("Nepali Citizenship Certificate");
    const taxMarkupIdx = markup.indexOf("TAX CLEARANCE CERTIFICATE");
    expect(citMarkupIdx).toBeGreaterThan(-1);
    expect(taxMarkupIdx).toBeGreaterThan(citMarkupIdx);
    expect(markup).toContain("print-page-break");
    const citMarkupSection = markup.slice(citMarkupIdx, taxMarkupIdx);
    const taxMarkupSection = markup.slice(taxMarkupIdx);
    expect(citMarkupSection).toContain("Kaski");
    expect(citMarkupSection).toContain("Pokhara");
    expect(citMarkupSection).not.toContain("Kathmandu");
    expect(taxMarkupSection).toContain("123456789");
    expect(taxMarkupSection).toContain("50,000");
    expect(taxMarkupSection).toContain("Kathmandu");
    expect(taxMarkupSection).toContain("Lalitpur");
    expect(taxMarkupSection).toContain("Tax Assessment Schedule");
  });

  it("renders a 2-sided citizenship section plus tax clearance with combined DOB and page range header", () => {
    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "citizenship",
        fields: [
          makeField({ key: "fullName", label: "Full Name", nepali: "आभास बस्नेत", english: "Abhas Basnet", sourceConfidence: 0.8 }),
          makeField({ key: "dateOfBirth", label: "Date of Birth", english: "2057-10-16 B.S.", sourceConfidence: 0.9 }),
        ],
      },
      {
        page: 2,
        docType: "citizenship",
        fields: [
          makeField({ key: "fullName", label: "Full Name", english: "ABHAS BASNET", sourceConfidence: 0.96 }),
          makeField({ key: "dateOfBirth", label: "Date of Birth", english: "2001-01-29 A.D.", sourceConfidence: 0.96 }),
        ],
      },
      {
        page: 3,
        docType: "tax_clearance",
        fields: [
          makeField({ key: "panNo", label: "PAN Number", english: "609821453", group: "financial" }),
        ],
      },
    ];

    const html = buildMultiPageCertificateDocHtml(pages, "citizenship", pages[0].fields, "all");
    expect(html).toContain("Pages 1–2 of 3");
    expect(html).toContain("Page 3 of 3");
    expect(html).toContain("Year: 2057");
    expect(html).toContain("Year:</strong> 2001");
    expect(html).toContain("609821453");

    const plain = buildCertificatePlainText("citizenship", pages[0].fields, pages, "all");
    expect(plain).toContain("--- Pages 1–2 of 3 ---");
    expect(plain).toContain("--- Page 3 of 3 ---");
    expect(plain).toContain("2057-10-16 B.S. (2001-01-29 A.D.)");
    expect(plain).toContain("PAN Number: 609821453");
  });
});
