import { describe, expect, it } from "vitest";
import { getDemoSample, parseDocument } from "../docParsers";
import type { LineResult } from "../ocrClient";

function toLines(texts: string[]): LineResult[] {
  return texts.map((text, idx) => ({
    box: [24, 24 + idx * 34, 420, 26],
    text,
    confidence: 0.95,
    ms: 5,
  }));
}

describe("document parser BS date formatting", () => {
  it("preserves Nepali month names for handwritten citizenship DOB in demo sample", () => {
    const parsed = getDemoSample("citizenship");
    const dob = parsed.fields.find((f) => f.key === "dateOfBirth");
    const issue = parsed.fields.find((f) => f.key === "issueDate");

    expect(dob?.nepali).toBe("साल २०५६ महिना साउन गते १२");
    expect(dob?.english).toBe("2056 Shrawan 12 B.S. (July 28, 1999 A.D.)");
    expect(dob?.badge).toBe("B.S. → A.D.");

    expect(issue?.english).toBe("2076-02-18 B.S. (June 1, 2019 A.D.)");
    expect(issue?.badge).toBe("B.S. → A.D.");
  });

  it("formats demo tax receipt and tax clearance dates with exact Panchanga AD dates", () => {
    const receipt = getDemoSample("tax_receipt");
    const paymentDate = receipt.fields.find((f) => f.key === "paymentDate");
    expect(paymentDate?.english).toBe("2081-09-15 B.S. (December 30, 2024 A.D.)");
    expect(paymentDate?.badge).toBe("B.S. → A.D.");

    const clearance = getDemoSample("tax_clearance");
    const certDate = clearance.fields.find((f) => f.key === "issueDate");
    expect(certDate?.english).toBe("2082-01-22 B.S. (May 5, 2025 A.D.)");
    expect(certDate?.badge).toBe("B.S. → A.D.");
  });

  it("keeps backDobAd fallback when rawDob is empty or unparseable", () => {
    const emptyFrontDob = parseDocument(
      toLines([
        "नेपाली नागरिकताको प्रमाणपत्र",
        "नाम थर: आभास बस्नेत",
        "Government of Nepal",
        "Citizenship Certificate No.: 27-01-76-04821",
        "Date of Birth: Year: 1999 Month: JUL Day: 28",
      ]),
      "citizenship"
    );
    const dobEmpty = emptyFrontDob.fields.find((f) => f.key === "dateOfBirth");
    expect(dobEmpty?.english).toBe("1999-JUL-28 A.D.");
    expect(dobEmpty?.badge).toBe("B.S. → A.D.");

    const invalidFrontDob = parseDocument(
      toLines([
        "नेपाली नागरिकताको प्रमाणपत्र",
        "जन्म मिति: २०८०-०९-३०",
        "Government of Nepal",
        "Citizenship Certificate No.: 27-01-76-04821",
        "Date of Birth: Year: 1999 Month: JUL Day: 28",
      ]),
      "citizenship"
    );
    const dobInvalid = invalidFrontDob.fields.find((f) => f.key === "dateOfBirth");
    expect(dobInvalid?.english).toBe("1999-JUL-28 A.D.");
    expect(dobInvalid?.badge).toBe("B.S. → A.D.");
  });

  it("preserves transliteration fallback when no valid BS date is detected", () => {
    const parsed = parseDocument(
      toLines([
        "नेपाली नागरिकताको प्रमाणपत्र",
        "जन्म मिति: साल २०८० महिना पुष गते ३०",
      ]),
      "citizenship"
    );
    const dob = parsed.fields.find((f) => f.key === "dateOfBirth");
    expect(dob?.badge).toBeUndefined();
    expect(dob?.english).not.toContain("B.S.");
    expect(dob?.english).toContain("2080");
  });
});
