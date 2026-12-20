import { describe, expect, it } from "vitest";
import { bsToAd, neDigitsToAscii } from "../../src/lib/nepaliGazetteer";

describe("neDigitsToAscii", () => {
  it("converts all Devanagari numerals (०-९) to ASCII digits", () => {
    expect(neDigitsToAscii("०१२३४५६७८९")).toBe("0123456789");
  });

  it("preserves surrounding Devanagari text, ASCII characters, and punctuation", () => {
    expect(neDigitsToAscii("ना.प्र.नं.: २७-०१-७६-०४८२१")).toBe("ना.प्र.नं.: 27-01-76-04821");
    expect(neDigitsToAscii("आ.व. २०८१/०८२")).toBe("आ.व. 2081/082");
  });

  it("returns empty and already-ASCII strings unchanged", () => {
    expect(neDigitsToAscii("")).toBe("");
    expect(neDigitsToAscii("2081-01-01")).toBe("2081-01-01");
  });
});

describe("bsToAd Panchanga conversion", () => {
  it("converts numeric BS dates across separators and Devanagari digits", () => {
    expect(bsToAd("2081-01-01")).toBe("April 13, 2024 A.D.");
    expect(bsToAd("2081/01/01")).toBe("April 13, 2024 A.D.");
    expect(bsToAd("2081.01.01")).toBe("April 13, 2024 A.D.");
    expect(bsToAd("२०८१-०१-०१")).toBe("April 13, 2024 A.D.");
    expect(bsToAd("२०७२/०१/१२")).toBe("April 25, 2015 A.D.");
  });

  it("converts Devanagari and romanized Nepali month names", () => {
    expect(bsToAd("साल २०५६ महिना साउन गते १२")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("२०५६ श्रावण १२")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("२०८२ बैशाख १")).toBe("April 14, 2025 A.D.");
    expect(bsToAd("२०८० चैत्र ३०")).toBe("April 12, 2024 A.D.");
    expect(bsToAd("2082 Baisakh 1")).toBe("April 14, 2025 A.D.");
    expect(bsToAd("2056 Shrawan 12")).toBe("July 28, 1999 A.D.");
  });

  it("handles Panchanga year boundaries from 1970 BS through 2100 BS", () => {
    expect(bsToAd("1970-01-01")).toBe("April 13, 1913 A.D.");
    expect(bsToAd("2000-01-01")).toBe("April 14, 1943 A.D.");
    expect(bsToAd("2080-12-30")).toBe("April 12, 2024 A.D.");
    expect(bsToAd("2081-01-01")).toBe("April 13, 2024 A.D.");
    expect(bsToAd("2100-01-01")).toBe("April 14, 2043 A.D.");
  });

  it("handles Gregorian leap years and 366-day BS years accurately", () => {
    // 2080-11-17 BS falls on Gregorian leap day Feb 29, 2024
    expect(bsToAd("2080-11-17")).toBe("February 29, 2024 A.D.");
    expect(bsToAd("2080-11-18")).toBe("March 1, 2024 A.D.");
    // 2081 BS is a 366-day year with 31 days in Chaitra
    expect(bsToAd("2081-12-31")).toBe("April 13, 2025 A.D.");
    expect(bsToAd("2082-01-01")).toBe("April 14, 2025 A.D.");
    // 32-day Jestha in 2081 BS
    expect(bsToAd("2081-02-32")).toBe("June 14, 2024 A.D.");
  });

  it("returns empty string for out-of-range or invalid dates", () => {
    expect(bsToAd("")).toBe("");
    expect(bsToAd("not a date")).toBe("");
    expect(bsToAd("1969-12-30")).toBe("");
    expect(bsToAd("2101-01-01")).toBe("");
    expect(bsToAd("2080-00-10")).toBe("");
    expect(bsToAd("2080-13-01")).toBe("");
    expect(bsToAd("2080-01-00")).toBe("");
    expect(bsToAd("2080-09-30")).toBe(""); // Poush 2080 has 29 days
    expect(bsToAd("2080-12-31")).toBe(""); // Chaitra 2080 has 30 days
    expect(bsToAd("2081-01-32")).toBe(""); // Baisakh 2081 has 31 days
  });
});
