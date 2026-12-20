import { describe, expect, it } from "vitest";
import { getDemoSample, parseDocument } from "../docParsers";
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

    expect(district.sourceBox).toEqual([20, 130, 240, 26]);
    expect(district.sourceConfidence).toBeCloseTo(0.93, 5);
    expect(district.initialRawOcr).toBe("काठमान्डौ");
    expect(district.snapped).toBe(true);
    expect(district.nepali).toBe("काठमाडौं");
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
