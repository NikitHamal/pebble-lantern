import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CertificatePreview,
  buildCertificateDocHtml,
  buildCertificatePlainText,
  buildMultiPageCertificateDocHtml,
  escapeHtml,
  type CertificatePageInput,
} from "../CertificatePreview";
import type { ExtractedField } from "../../lib/docParsers";
import type { TableResult } from "../../lib/ocrClient";
import { updateTableCell } from "../../lib/table";

function makeField(overrides: Partial<ExtractedField> & Pick<ExtractedField, "key" | "label" | "english">): ExtractedField {
  return {
    labelNe: "",
    nepali: "",
    group: "identity",
    ...overrides,
  };
}

function makeTable(grid: string[][]): TableResult {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const cells = grid.flatMap((row, r) =>
    row.map((text, c) => ({
      row: r,
      col: c,
      rowSpan: 1,
      colSpan: 1,
      text,
      english: text,
    }))
  );
  return {
    box: [0, 0, 200, 80],
    rows,
    cols,
    grid,
    cells,
    markdown: "",
  };
}

describe("escapeHtml", () => {
  it("escapes all HTML special characters in the right order", () => {
    expect(escapeHtml(`& < > " '`)).toBe("&amp; &lt; &gt; &quot; &#39;");
  });

  it("escapes ampersands first so existing entities are escaped once without double-escaping new entities", () => {
    expect(escapeHtml("A & B <tag> &lt;already&gt;")).toBe(
      "A &amp; B &lt;tag&gt; &amp;lt;already&amp;gt;"
    );
  });
});

describe("buildCertificateDocHtml", () => {
  const marker = '<b data-probe="html-injection">Alice</b>';

  it("escapes all interpolated fields in the citizenship branch including uppercased full name", () => {
    const fields: ExtractedField[] = [
      makeField({ key: "issuingOffice", label: "Issuing Office", english: `DAO <script>alert(1)</script> & Co.` }),
      makeField({ key: "citizenshipNo", label: "Citizenship No.", english: `12-34-"56"` }),
      makeField({ key: "fullName", label: "Full Name", english: marker }),
      makeField({ key: "sex", label: "Sex", english: `F'&<M>` }),
      makeField({ key: "birthDistrict", label: "Birth District", english: `Kaski & <Lalitpur>` }),
      makeField({ key: "birthMunicipality", label: "Birth Municipality", english: `Pokhara "Metro"` }),
      makeField({ key: "birthWardNo", label: "Birth Ward No.", english: `<1>` }),
      makeField({ key: "district", label: "District", english: `Kathmandu & Sons` }),
      makeField({ key: "municipality", label: "Municipality", english: `KMC's <Ward>` }),
      makeField({ key: "wardNo", label: "Ward No.", english: `"5"` }),
      makeField({ key: "dateOfBirth", label: "Date of Birth", english: "2001-01-29" }),
      makeField({ key: "fatherName", label: "Father Name", english: `<img src=x onerror=alert(1)>` }),
      makeField({ key: "fatherCitizenshipNo", label: "Father C.C. No.", english: `99&00` }),
      makeField({ key: "motherName", label: "Mother Name", english: `Sita 'Devi'` }),
      makeField({ key: "spouseName", label: "Spouse Name", english: `Ram & Sita` }),
      makeField({ key: "citizenshipType", label: "Citizenship Type", english: `Descent <"A">` }),
      makeField({ key: "issuingOfficer", label: "Issuing Officer", english: `Officer <B>` }),
      makeField({ key: "issuingDesignation", label: "Designation", english: `CDO & Admin` }),
      makeField({ key: "issueDate", label: "Issue Date", english: `2020-05-10 <AD>` }),
    ];

    const html = buildCertificateDocHtml("citizenship", fields);

    expect(html.toLowerCase()).not.toContain(marker.toLowerCase());
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;b data-probe=&quot;html-injection&quot;&gt;Alice&lt;/b&gt;");
    // Uppercasing happens before HTML escaping so entity names remain lowercase
    expect(html).toContain("&lt;B DATA-PROBE=&quot;HTML-INJECTION&quot;&gt;ALICE&lt;/B&gt;");
    expect(html).not.toContain("&LT;");
    expect(html).not.toContain("&QUOT;");
    // Permanent address (municipality-wardNo, district) is escaped
    expect(html).toContain("KMC&#39;s &lt;Ward&gt;-&quot;5&quot;, Kathmandu &amp; Sons");
    expect(html).toContain("DAO &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co.");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Sita &#39;Devi&#39;");
    expect(html).toContain("Ram &amp; Sita");
    expect(html).toContain("Descent &lt;&quot;A&quot;&gt;");
  });

  it("escapes field labels, field values, and metadata in the generic fallback branch", () => {
    const fields: ExtractedField[] = [
      makeField({
        key: "taxpayerName",
        label: `Taxpayer <Name> & "ID"`,
        english: marker,
      }),
      makeField({
        key: "notes",
        label: `Owner's Note`,
        english: `Paid & cleared <100%> 'ok'`,
      }),
    ];

    const taxClearanceHtml = buildCertificateDocHtml("tax_clearance", fields);
    expect(taxClearanceHtml.toLowerCase()).not.toContain(marker.toLowerCase());
    expect(taxClearanceHtml.toLowerCase()).toContain("&lt;b");
    expect(taxClearanceHtml.toLowerCase()).toContain("alice");
    expect(taxClearanceHtml).toContain("Taxpayer &lt;Name&gt; &amp; &quot;ID&quot;");
    expect(taxClearanceHtml).toContain("&lt;b data-probe=&quot;html-injection&quot;&gt;Alice&lt;/b&gt;");
    expect(taxClearanceHtml).toContain("Owner&#39;s Note");
    expect(taxClearanceHtml).toContain("Paid &amp; cleared &lt;100%&gt; &#39;ok&#39;");

    // Verify legitimate ampersand in DOC_META.tax_receipt.certTitle is cleanly escaped
    const taxReceiptHtml = buildCertificateDocHtml("tax_receipt", fields);
    expect(taxReceiptHtml).toContain("<title>PROPERTY &amp; LAND REVENUE TAX RECEIPT</title>");
    expect(taxReceiptHtml).toContain("PROPERTY &amp; LAND REVENUE TAX RECEIPT</div>");
    expect(taxReceiptHtml).not.toContain("PROPERTY & LAND REVENUE TAX RECEIPT");
  });
});

describe("buildMultiPageCertificateDocHtml and buildCertificatePlainText", () => {
  const injection = `<script>alert("xss")</script>`;

  it("merges two-sided citizenship pages into one HTML document and escapes all merged fields", () => {
    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "citizenship",
        fields: [
          makeField({ key: "fullName", label: "Full Name", english: "Abhas Basnet", sourceConfidence: 0.85 }),
          makeField({ key: "fatherName", label: "Father's Name", english: `Ram & ${injection}`, sourceConfidence: 0.9 }),
          makeField({ key: "dateOfBirth", label: "Date of Birth", english: "2057-10-16 B.S.", sourceConfidence: 0.9 }),
        ],
      },
      {
        page: 2,
        docType: "citizenship",
        fields: [
          makeField({ key: "fullName", label: "Full Name", english: "ABHAS BASNET", sourceConfidence: 0.96 }),
          makeField({ key: "dateOfBirth", label: "Date of Birth", english: "2001-01-29 A.D.", sourceConfidence: 0.96 }),
          makeField({ key: "issuingOfficer", label: "Issuing Officer", english: `Officer <B> & Co.`, sourceConfidence: 0.94 }),
        ],
      },
    ];

    const html = buildMultiPageCertificateDocHtml(pages, "citizenship", pages[0].fields, "all");
    expect(html).not.toContain("<script>");
    expect(html).toContain("Ram &amp; &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(html).toContain("Officer &lt;B&gt; &amp; Co.");
    expect(html).toContain("ABHAS BASNET");
    // Both BS and AD dates appear in the merged citizenship HTML
    expect(html).toContain("Year: 2057");
    expect(html).toContain("Year:</strong> 2001");

    const plain = buildCertificatePlainText("citizenship", pages[0].fields, pages, "all");
    expect(plain).toContain("Full Name: ABHAS BASNET");
    expect(plain).toContain("Issuing Officer: Officer <B> & Co.");
  });

  it("renders non-citizenship multi-page documents in page order with page dividers and HTML escaping", () => {
    const pages: CertificatePageInput[] = [
      {
        page: 2,
        docType: "tax_clearance",
        fields: [
          makeField({ key: "issuingOfficer", label: `Officer <2>`, english: `Chief & ${injection}` }),
        ],
      },
      {
        page: 1,
        docType: "tax_clearance",
        fields: [
          makeField({ key: "panNo", label: "PAN", english: `609821453 <verified>` }),
        ],
      },
    ];

    const html = buildMultiPageCertificateDocHtml(pages, "tax_clearance", pages[1].fields, "all");
    expect(html).not.toContain("<script>");
    expect(html.indexOf("Page 1 of 2")).toBeLessThan(html.indexOf("Page 2 of 2"));
    expect(html).toContain("page-break-before:always");
    expect(html).toContain("609821453 &lt;verified&gt;");
    expect(html).toContain("Officer &lt;2&gt;");
    expect(html).toContain("Chief &amp; &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");

    const plain = buildCertificatePlainText("tax_clearance", pages[1].fields, pages, "all");
    expect(plain).toContain("--- Page 1 of 2 ---");
    expect(plain).toContain("--- Page 2 of 2 ---");
    expect(plain.indexOf("--- Page 1 of 2 ---")).toBeLessThan(plain.indexOf("--- Page 2 of 2 ---"));
  });

  it("renders only the single active page when scope is current", () => {
    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "lalpurja",
        fields: [makeField({ key: "kittaNo", label: "Kitta No.", english: "482" })],
      },
      {
        page: 2,
        docType: "lalpurja",
        fields: [makeField({ key: "kittaNo", label: "Kitta No.", english: "999" })],
      },
    ];

    const html = buildMultiPageCertificateDocHtml([pages[1]], "lalpurja", pages[1].fields, "current");
    expect(html).toContain("999");
    expect(html).not.toContain("482");
    expect(html).not.toContain("page-break-before:always");
  });

  it("exports only page 2 fields and tables when scope is current with the full multi-page array", () => {
    const page1Table = makeTable([
      ["Plot No.", "Area"],
      ["P1-101", "0-4-0-0"],
    ]);
    const page2Table = makeTable([
      ["Plot No.", "Area"],
      ["P2-202", "0-8-2-0"],
    ]);
    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "lalpurja",
        fields: [makeField({ key: "kittaNo", label: "Kitta No.", english: "482" })],
        tables: [page1Table],
      },
      {
        page: 2,
        docType: "lalpurja",
        fields: [makeField({ key: "kittaNo", label: "Kitta No.", english: "999" })],
        tables: [page2Table],
      },
    ];

    // With explicit currentPage = 2
    const htmlWithPage = buildMultiPageCertificateDocHtml(
      pages,
      "lalpurja",
      pages[1].fields,
      "current",
      [page2Table],
      2
    );
    expect(htmlWithPage).toContain("999");
    expect(htmlWithPage).toContain("P2-202");
    expect(htmlWithPage).not.toContain("482");
    expect(htmlWithPage).not.toContain("P1-101");
    expect(htmlWithPage).not.toContain("page-break-before:always");

    const plainWithPage = buildCertificatePlainText(
      "lalpurja",
      pages[1].fields,
      pages,
      "current",
      [page2Table],
      2
    );
    expect(plainWithPage).toContain("Kitta No.: 999");
    expect(plainWithPage).toContain("P2-202 | 0-8-2-0");
    expect(plainWithPage).not.toContain("482");
    expect(plainWithPage).not.toContain("P1-101");

    // Without currentPage (falls back to active-page fallback props rather than pages[0])
    const htmlFallback = buildMultiPageCertificateDocHtml(
      pages,
      "lalpurja",
      pages[1].fields,
      "current",
      [page2Table]
    );
    expect(htmlFallback).toContain("999");
    expect(htmlFallback).toContain("P2-202");
    expect(htmlFallback).not.toContain("482");
    expect(htmlFallback).not.toContain("P1-101");

    const plainFallback = buildCertificatePlainText(
      "lalpurja",
      pages[1].fields,
      pages,
      "current",
      [page2Table]
    );
    expect(plainFallback).toContain("Kitta No.: 999");
    expect(plainFallback).toContain("P2-202 | 0-8-2-0");
    expect(plainFallback).not.toContain("482");
    expect(plainFallback).not.toContain("P1-101");
  });

  it("includes per-page non-empty tables on their owning pages for multi-page generic exports", () => {
    const emptyTable = makeTable([["", ""]]);
    const page1Table = makeTable([
      ["Fiscal Year", "Tax Paid"],
      ["2079/80", `15,000 <verified>`],
    ]);
    const page2Table = makeTable([
      ["Fiscal Year", "Tax Paid"],
      ["2080/81", `25,500 & cleared`],
    ]);
    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "tax_clearance",
        fields: [makeField({ key: "panNo", label: "PAN", english: "609821453" })],
        tables: [emptyTable, page1Table],
      },
      {
        page: 2,
        docType: "tax_clearance",
        fields: [makeField({ key: "issuingOfficer", label: "Issuing Officer", english: "Hari Sharma" })],
        tables: [page2Table],
      },
    ];

    const html = buildMultiPageCertificateDocHtml(pages, "tax_clearance", pages[0].fields, "all");
    const p1Idx = html.indexOf("Page 1 of 2");
    const p1TableIdx = html.indexOf("15,000 &lt;verified&gt;");
    const p2Idx = html.indexOf("Page 2 of 2");
    const p2TableIdx = html.indexOf("25,500 &amp; cleared");
    expect(p1Idx).toBeGreaterThan(-1);
    expect(p1TableIdx).toBeGreaterThan(p1Idx);
    expect(p2Idx).toBeGreaterThan(p1TableIdx);
    expect(p2TableIdx).toBeGreaterThan(p2Idx);
    expect(html).toContain("Tax Assessment Schedule");

    const plain = buildCertificatePlainText("tax_clearance", pages[0].fields, pages, "all");
    expect(plain.indexOf("2079/80 | 15,000 <verified>")).toBeGreaterThan(plain.indexOf("--- Page 1 of 2 ---"));
    expect(plain.indexOf("--- Page 2 of 2 ---")).toBeGreaterThan(plain.indexOf("2079/80 | 15,000 <verified>"));
    expect(plain.indexOf("2080/81 | 25,500 & cleared")).toBeGreaterThan(plain.indexOf("--- Page 2 of 2 ---"));
  });

  it("collects non-empty tables from every scanned page in multi-page citizenship merges", () => {
    const frontTable = makeTable([
      ["Column", "Value"],
      ["FrontNote", `Front <1>`],
    ]);
    const backTable = makeTable([
      ["Column", "Value"],
      ["BackNote", `Back & 2`],
    ]);
    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "citizenship",
        fields: [makeField({ key: "fullName", label: "Full Name", english: "Abhas Basnet" })],
        tables: [frontTable],
      },
      {
        page: 2,
        docType: "citizenship",
        fields: [makeField({ key: "issuingOfficer", label: "Issuing Officer", english: "CDO Officer" })],
        tables: [backTable],
      },
    ];

    const html = buildMultiPageCertificateDocHtml(pages, "citizenship", pages[0].fields, "all", [frontTable]);
    expect(html).toContain("Detected Schedule (1)");
    expect(html).toContain("Detected Schedule (2)");
    expect(html).toContain("Front &lt;1&gt;");
    expect(html).toContain("Back &amp; 2");

    const plain = buildCertificatePlainText("citizenship", pages[0].fields, pages, "all", [frontTable]);
    expect(plain).toContain("Detected Schedule (1)");
    expect(plain).toContain("Detected Schedule (2)");
    expect(plain).toContain("FrontNote | Front <1>");
    expect(plain).toContain("BackNote | Back & 2");
  });
});

describe("CertificatePreview multi-page table rendering", () => {
  it("renders per-page non-empty tables with schedule headings in multi-page generic preview", () => {
    const emptyTable = makeTable([["", ""]]);
    const page1Table = makeTable([
      ["Parcel", "Area"],
      ["Kitta-11", "0-5-0-0"],
    ]);
    const page2TableA = makeTable([
      ["Parcel", "Area"],
      ["Kitta-22", "0-3-1-0"],
    ]);
    const page2TableB = makeTable([
      ["Remarks", "Owner"],
      ["Verified", "Sita Devi"],
    ]);

    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "lalpurja",
        fields: [makeField({ key: "kittaNo", label: "Kitta No.", english: "11" })],
        tables: [emptyTable, page1Table],
      },
      {
        page: 2,
        docType: "lalpurja",
        fields: [makeField({ key: "kittaNo", label: "Kitta No.", english: "22" })],
        tables: [page2TableA, page2TableB],
      },
    ];

    const markup = renderToStaticMarkup(
      React.createElement(CertificatePreview, {
        docType: "lalpurja",
        fields: pages[0].fields,
        tables: pages[0].tables,
        pages,
        pageCount: 2,
        exportScope: "all",
      })
    );

    expect(markup).toContain("print-only-sheet");
    expect(markup).toContain("print-page-break");
    expect(markup).toContain("Land Ownership Schedule");
    expect(markup).toContain("Kitta-11");
    expect(markup).toContain("Land Ownership Schedule (1)");
    expect(markup).toContain("Land Ownership Schedule (2)");
    expect(markup).toContain("Kitta-22");
    expect(markup).toContain("Sita Devi");
    expect(markup.indexOf("Kitta-11")).toBeLessThan(markup.indexOf("Page 2 of 2"));
    expect(markup.indexOf("Page 2 of 2")).toBeLessThan(markup.indexOf("Kitta-22"));
  });

  it("renders merged tables from all scanned pages in multi-page citizenship preview", () => {
    const frontTable = makeTable([
      ["Item", "Detail"],
      ["Side", "Front Table Row"],
    ]);
    const backTable = makeTable([
      ["Item", "Detail"],
      ["Side", "Back Table Row"],
    ]);

    const pages: CertificatePageInput[] = [
      {
        page: 1,
        docType: "citizenship",
        fields: [makeField({ key: "fullName", label: "Full Name", english: "Abhas Basnet" })],
        tables: [frontTable],
      },
      {
        page: 2,
        docType: "citizenship",
        fields: [makeField({ key: "issuingOfficer", label: "Issuing Officer", english: "CDO Officer" })],
        tables: [backTable],
      },
    ];

    const markup = renderToStaticMarkup(
      React.createElement(CertificatePreview, {
        docType: "citizenship",
        fields: pages[0].fields,
        tables: [frontTable],
        pages,
        pageCount: 2,
        exportScope: "all",
      })
    );

    expect(markup).toContain("Detected Schedule (1)");
    expect(markup).toContain("Detected Schedule (2)");
    expect(markup).toContain("Front Table Row");
    expect(markup).toContain("Back Table Row");
  });
});

describe("doubtful fields in the document", () => {
  const card = (page: number, ward: string): CertificatePageInput => ({
    page,
    docType: "citizenship",
    fields: [
      makeField({ key: "wardNo", label: "Ward", english: ward }),
      makeField({ key: "spouseName", label: "Spouse", english: "" }),
    ],
  });
  const pages = [card(1, "9"), card(2, "3")];

  it("marks them on screen", () => {
    const markup = renderToStaticMarkup(
      React.createElement(CertificatePreview, { docType: "citizenship", fields: pages[0].fields, pages, pageCount: 2 })
    );
    expect(markup).toContain('title="Page 2: 3"');
    expect(markup).toContain("Not read");
    expect(markup).not.toContain("XXX");
  });

  it("leaves an unread spouse blank in Word", () => {
    const html = buildMultiPageCertificateDocHtml(pages, "citizenship", pages[0].fields);
    expect(html).not.toContain("XXX");
    expect(html).not.toContain("Not read");
  });
});

describe("cleared englishOverridden table cells and AD (BS) dual dates", () => {
  it("renders blank placeholders for cleared englishOverridden cells instead of raw Devanagari across Word HTML, plain text, and preview", () => {
    const baseTable: TableResult = {
      box: [0, 0, 400, 120],
      rows: 2,
      cols: 2,
      grid: [
        ["विवरण", "रकम"],
        ["भूमि कर", "५,०००"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "विवरण", english: "Particulars" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "रकम", english: "Amount" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "भूमि कर", english: "Land Tax" },
        // Untranslated cell (englishOverridden not set) should still fall back to raw text
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "५,०००", english: "" },
      ],
      markdown: "",
    };

    const clearedTable = updateTableCell(baseTable, 1, 0, { english: "" });
    const fields = [makeField({ key: "panNo", label: "PAN", english: "609821453" })];

    const html = buildCertificateDocHtml("tax_receipt", fields, [clearedTable]);
    expect(html).not.toContain("भूमि कर");
    expect(html).toContain(">—</td>");
    expect(html).toContain("५,०००");

    const plain = buildCertificatePlainText("tax_receipt", fields, undefined, "all", [clearedTable]);
    expect(plain).not.toContain("भूमि कर");
    expect(plain).toContain("— | ५,०००");

    const markup = renderToStaticMarkup(
      React.createElement(CertificatePreview, {
        docType: "tax_receipt",
        fields,
        tables: [clearedTable],
      })
    );
    expect(markup).not.toContain("भूमि कर");
    expect(markup).toContain(">—</td>");
    expect(markup).toContain("५,०००");
  });

  it("omits schedule tables when every cell has been cleared via englishOverridden", () => {
    const allCleared: TableResult = {
      box: [0, 0, 200, 80],
      rows: 1,
      cols: 2,
      grid: [["क", "ख"]],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "क", english: "", englishOverridden: true },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "ख", english: "   ", englishOverridden: true },
      ],
      markdown: "",
    };
    const fields = [makeField({ key: "panNo", label: "PAN", english: "609821453" })];

    const html = buildCertificateDocHtml("tax_receipt", fields, [allCleared]);
    expect(html).not.toContain("Tax Payment Schedule");
    expect(html).not.toContain("क");
    expect(html).not.toContain("ख");

    const plain = buildCertificatePlainText("tax_receipt", fields, undefined, "all", [allCleared]);
    expect(plain).not.toContain("Tax Payment Schedule");
    expect(plain).not.toContain("क");

    const markup = renderToStaticMarkup(
      React.createElement(CertificatePreview, {
        docType: "tax_receipt",
        fields,
        tables: [allCleared],
      })
    );
    expect(markup).not.toContain("Tax Payment Schedule");
    expect(markup).not.toContain("क");
  });

  it("renders AD (BS) birth dates in the correct BS and AD rows in CertificatePreview and Word HTML", () => {
    const fields = [
      makeField({ key: "fullName", label: "Full Name", english: "Sita Sharma" }),
      makeField({ key: "dateOfBirth", label: "Date of Birth", english: "1998-05-12 A.D. (2055-01-29 B.S.)" }),
    ];

    const html = buildCertificateDocHtml("citizenship", fields);
    expect(html).toContain(
      "<tr><td>Date of Birth:</td><td colspan=\"2\">Year: 2055 &nbsp;&nbsp; Month: 01 &nbsp;&nbsp; Day: 29</td></tr>"
    );
    expect(html).toContain(
      "<tr><td style=\"font-weight:bold;\">Date of Birth (AD):</td><td colspan=\"2\"><strong>Year:</strong> 1998 &nbsp;&nbsp; <strong>Month:</strong> 05 &nbsp;&nbsp; <strong>Day:</strong> 12</td></tr>"
    );

    const markup = renderToStaticMarkup(
      React.createElement(CertificatePreview, {
        docType: "citizenship",
        fields,
      })
    );
    const dobBsIdx = markup.indexOf("Date of Birth:");
    const dobAdIdx = markup.indexOf("Date of Birth (AD):");
    expect(dobBsIdx).toBeGreaterThan(-1);
    expect(dobAdIdx).toBeGreaterThan(dobBsIdx);
    const frontSection = markup.slice(dobBsIdx, dobAdIdx);
    const backSection = markup.slice(dobAdIdx);
    expect(frontSection).toContain("2055");
    expect(frontSection).not.toContain("1998");
    expect(backSection).toContain("1998");
    expect(backSection).not.toContain("2055");
  });
});
