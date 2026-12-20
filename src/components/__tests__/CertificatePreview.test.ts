import { describe, expect, it } from "vitest";
import {
  buildCertificateDocHtml,
  buildCertificatePlainText,
  buildMultiPageCertificateDocHtml,
  escapeHtml,
  type CertificatePageInput,
} from "../CertificatePreview";
import type { ExtractedField } from "../../lib/docParsers";

function makeField(overrides: Partial<ExtractedField> & Pick<ExtractedField, "key" | "label" | "english">): ExtractedField {
  return {
    labelNe: "",
    nepali: "",
    group: "identity",
    ...overrides,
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
});
