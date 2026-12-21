import { describe, expect, it } from "vitest";
import { getDemoSample, parseDocument } from "../docParsers";
import type { LineResult } from "../ocrClient";
import { buildCertificateDocHtml, splitDualDateParts } from "../../components/CertificatePreview";

function makeLines(texts: string[]): LineResult[] {
  return texts.map((text, idx) => ({
    box: [20, 20 + idx * 30, 400, 24],
    text,
    confidence: 0.96,
    ms: 5,
  }));
}

describe("Demo samples exact BS-to-AD conversion", () => {
  it("converts tax_receipt demo date २०८१-०९-१५ to December 30, 2024 A.D.", () => {
    const doc = getDemoSample("tax_receipt");
    const paymentDate = doc.fields.find((f) => f.key === "paymentDate");
    expect(paymentDate?.english).toBe("2081-09-15 B.S. (December 30, 2024 A.D.)");
  });

  it("converts tax_clearance demo date २०८२-०१-२२ to May 5, 2025 A.D.", () => {
    const doc = getDemoSample("tax_clearance");
    const issueDate = doc.fields.find((f) => f.key === "issueDate");
    expect(issueDate?.english).toBe("2082-01-22 B.S. (May 5, 2025 A.D.)");
  });

  it("preserves B.S. month in citizenship demo handwritten DOB", () => {
    const doc = getDemoSample("citizenship");
    const dob = doc.fields.find((f) => f.key === "dateOfBirth");
    expect(dob?.english).toBe("2056-04-12 B.S. (July 28, 1999 A.D.)");
    expect(dob?.badge).toBe("B.S. → A.D.");
  });
});

describe("Citizenship front vs back DOB precedence and cross-check", () => {
  it("prioritizes printed backDobAd over bsToAd(rawDob) and does not flag mismatch when dates match", () => {
    const lines = makeLines([
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "नाम थर: आभास बस्नेत",
      "जन्म मिति: २०५७-१०-१६",
      "Government of Nepal",
      "Citizenship Certificate No.: 27-01-76-04821",
      "Full Name: AABHAS BASNET",
      "Date of Birth (AD): Year: 2001 Month: JAN Day: 29",
    ]);

    const parsed = parseDocument(lines, "citizenship");
    const dob = parsed.fields.find((f) => f.key === "dateOfBirth");
    expect(dob?.english).toBe("2057-10-16 B.S. (2001-JAN-29 A.D.)");
    expect(dob?.badge).toBe("Front+Back");
  });

  it("keeps printed backDobAd and attaches a mismatch badge when bsToAd(rawDob) disagrees", () => {
    const lines = makeLines([
      "नेपाली नागरिकताको प्रमाणपत्र",
      "ना.प्र.नं.: २७-०१-७६-०४८२१",
      "नाम थर: आभास बस्नेत",
      "जन्म मिति: साल २०५७ महिना माघ गते १६",
      "Government of Nepal",
      "Citizenship Certificate No.: 27-01-76-04821",
      "Full Name: AABHAS BASNET",
      "Date of Birth (AD): Year: 2001 Month: JAN Day: 30",
    ]);

    const parsed = parseDocument(lines, "citizenship");
    const dob = parsed.fields.find((f) => f.key === "dateOfBirth");
    expect(dob?.english).toBe("2057-10-16 B.S. (2001-JAN-30 A.D.)");
    expect(dob?.badge).toBe("B.S./A.D. Mismatch");
  });
});

describe("CertificatePreview dual BS/AD date splitting and Word .doc export", () => {
  it("splits combined BS and AD dates into distinct front BS and back AD parts", () => {
    expect(splitDualDateParts("2056-04-12 B.S. (July 28, 1999 A.D.)")).toEqual({
      bs: { year: "2056", month: "04", day: "12" },
      ad: { year: "1999", month: "July", day: "28" },
    });

    expect(splitDualDateParts("2057-10-16 B.S. (2001-JAN-29 A.D.)")).toEqual({
      bs: { year: "2057", month: "10", day: "16" },
      ad: { year: "2001", month: "JAN", day: "29" },
    });

    expect(splitDualDateParts("2056 Shrawan 05 B.S. (July 21, 1999 A.D.)")).toEqual({
      bs: { year: "2056", month: "Shrawan", day: "05" },
      ad: { year: "1999", month: "July", day: "21" },
    });

    expect(splitDualDateParts("2001-JAN-29 A.D.")).toEqual({
      bs: { year: "—", month: "—", day: "—" },
      ad: { year: "2001", month: "JAN", day: "29" },
    });
  });

  it("places 2036-2039 single dates in the B.S. slot and earlier years in the A.D. slot", () => {
    expect(splitDualDateParts("2036-01-01")).toEqual({
      bs: { year: "2036", month: "01", day: "01" },
      ad: { year: "—", month: "—", day: "—" },
    });
    expect(splitDualDateParts("2038-05-10")).toEqual({
      bs: { year: "2038", month: "05", day: "10" },
      ad: { year: "—", month: "—", day: "—" },
    });
    expect(splitDualDateParts("2039-12-30")).toEqual({
      bs: { year: "2039", month: "12", day: "30" },
      ad: { year: "—", month: "—", day: "—" },
    });
    expect(splitDualDateParts("2035-12-31")).toEqual({
      bs: { year: "—", month: "—", day: "—" },
      ad: { year: "2035", month: "12", day: "31" },
    });
  });

  it("renders B.S. parts on front Date of Birth row and A.D. parts on back Date of Birth (AD) row in .doc export", () => {
    const doc = getDemoSample("citizenship");
    const html = buildCertificateDocHtml("citizenship", doc.fields);

    expect(html).toContain(
      "<tr><td>Date of Birth:</td><td colspan=\"2\">Year: 2056 &nbsp;&nbsp; Month: 04 &nbsp;&nbsp; Day: 12</td></tr>"
    );
    expect(html).toContain(
      "<tr><td style=\"font-weight:bold;\">Date of Birth (AD):</td><td colspan=\"2\"><strong>Year:</strong> 1999 &nbsp;&nbsp; <strong>Month:</strong> July &nbsp;&nbsp; <strong>Day:</strong> 28</td></tr>"
    );
  });
});
