import { describe, expect, it } from "vitest";
import { BS_MONTH_DAYS, bsToAd, formatBsDate, parseBsDate } from "../nepaliGazetteer";

describe("BS-to-AD exact Panchanga date conversion", () => {
  it("covers every year from 1970 BS to 2100 BS with valid 365/366 day totals", () => {
    for (let y = 1970; y <= 2100; y++) {
      const months = BS_MONTH_DAYS[y];
      expect(months).toBeDefined();
      expect(months).toHaveLength(12);
      const total = months.reduce((a, b) => a + b, 0);
      expect(total === 365 || total === 366).toBe(true);
      for (const d of months) {
        expect(d).toBeGreaterThanOrEqual(29);
        expect(d).toBeLessThanOrEqual(32);
      }
    }
  });

  it("matches verified official Panchanga anchor dates", () => {
    expect(bsToAd("1970-01-01")).toBe("April 13, 1913 A.D.");
    expect(bsToAd("2000-01-01")).toBe("April 14, 1943 A.D.");
    expect(bsToAd("2056-04-12")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("2072-01-12")).toBe("April 25, 2015 A.D."); // 2015 Nepal earthquake
    expect(bsToAd("2076-01-01")).toBe("April 14, 2019 A.D.");
    expect(bsToAd("2077-01-01")).toBe("April 13, 2020 A.D."); // Gregorian leap year
    expect(bsToAd("2078-01-01")).toBe("April 14, 2021 A.D.");
    expect(bsToAd("2079-01-01")).toBe("April 14, 2022 A.D.");
    expect(bsToAd("2080-01-01")).toBe("April 14, 2023 A.D.");
    expect(bsToAd("2081-01-01")).toBe("April 13, 2024 A.D."); // Gregorian leap year
    expect(bsToAd("2082-01-01")).toBe("April 14, 2025 A.D.");
    expect(bsToAd("2083-01-01")).toBe("April 14, 2026 A.D.");
    expect(bsToAd("2100-01-01")).toBe("April 14, 2043 A.D.");
  });

  it("handles 29-, 30-, 31-, and 32-day BS months accurately across leap years", () => {
    // 2080 BS: Jestha (month 2) has 32 days, Poush (month 9) has 29 days, Chaitra (month 12) has 30 days
    expect(bsToAd("2080-02-32")).toBe("June 15, 2023 A.D.");
    expect(bsToAd("2080-03-01")).toBe("June 16, 2023 A.D.");
    expect(bsToAd("2080-09-29")).toBe("January 14, 2024 A.D.");
    expect(bsToAd("2080-10-01")).toBe("January 15, 2024 A.D.");
    // 2080-11-17 is Feb 29, 2024 (Gregorian leap day)
    expect(bsToAd("2080-11-17")).toBe("February 29, 2024 A.D.");
    expect(bsToAd("2080-11-18")).toBe("March 1, 2024 A.D.");
    expect(bsToAd("2080-12-30")).toBe("April 12, 2024 A.D.");

    // 2081 BS: Chaitra (month 12) has 31 days
    expect(bsToAd("2081-12-31")).toBe("April 13, 2025 A.D.");
  });

  it("parses Devanagari digits and handwritten Nepali month formats", () => {
    expect(bsToAd("२०८१-०१-०१")).toBe("April 13, 2024 A.D.");
    expect(bsToAd("साल २०५६ महिना साउन गते १२")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("२०८२ बैशाख १")).toBe("April 14, 2025 A.D.");
  });

  it("validates year bounds and exact per-month day counts", () => {
    expect(bsToAd("1969-01-01")).toBe("");
    expect(bsToAd("2101-01-01")).toBe("");
    expect(bsToAd("2080-13-01")).toBe("");
    expect(bsToAd("2080-00-10")).toBe("");
    // 2080 Poush (month 9) has only 29 days
    expect(bsToAd("2080-09-30")).toBe("");
    // 2080 Chaitra (month 12) has 30 days
    expect(bsToAd("2080-12-31")).toBe("");
    // 2081 Baisakh (month 1) has 31 days
    expect(bsToAd("2081-01-32")).toBe("");
  });

  it("matches demo and audit reference dates including month-end boundaries", () => {
    expect(bsToAd("2057-10-16")).toBe("January 29, 2001 A.D.");
    expect(bsToAd("2076-02-18")).toBe("June 1, 2019 A.D.");
    expect(bsToAd("2081-09-15")).toBe("December 30, 2024 A.D."); // demo tax_receipt
    expect(bsToAd("2081-12-30")).toBe("April 12, 2025 A.D.");
    expect(bsToAd("2082-01-22")).toBe("May 5, 2025 A.D."); // demo tax_clearance
    expect(bsToAd("साल २०५६ महिना साउन गते ०५")).toBe("July 21, 1999 A.D.");
  });

  it("parses and formats numeric and handwritten BS dates while preserving Nepali month names", () => {
    expect(parseBsDate("साल २०५६ महिना साउन गते १२")).toEqual({
      year: 2056,
      month: 4,
      day: 12,
      namedMonth: true,
    });
    expect(parseBsDate("२०८१-०९-१५")).toEqual({
      year: 2081,
      month: 9,
      day: 15,
      namedMonth: false,
    });
    expect(parseBsDate("2080-09-30")).toBeNull();
    expect(parseBsDate("1969-01-01")).toBeNull();

    expect(formatBsDate("साल २०५६ महिना साउन गते १२")).toBe("2056 Shrawan 12");
    expect(formatBsDate("साल २०५६ महिना साउन गते ०५")).toBe("2056 Shrawan 5");
    expect(formatBsDate("२०८२ बैशाख १")).toBe("2082 Baisakh 1");
    expect(formatBsDate("२०८१-०९-१५")).toBe("2081-09-15");
    expect(formatBsDate("2082/1/22")).toBe("2082-01-22");
    expect(formatBsDate("2080-09-30")).toBe("");
    expect(formatBsDate("not a date")).toBe("");
  });
});
