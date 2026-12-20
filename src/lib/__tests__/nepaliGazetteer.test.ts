import { describe, expect, it } from "vitest";
import {
  BS_MONTH_DAYS,
  bsToAd,
  formatBsDateWithAd,
  parseAdDate,
  parseBsDate,
} from "../nepaliGazetteer";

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

  it("matches verified official Panchanga anchor dates and acceptance vectors", () => {
    expect(bsToAd("1970-01-01")).toBe("April 13, 1913 A.D.");
    expect(bsToAd("2000-01-01")).toBe("April 14, 1943 A.D.");
    expect(bsToAd("2056-04-12")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("२०५७-१०-१६")).toBe("January 29, 2001 A.D.");
    expect(bsToAd("2072-01-12")).toBe("April 25, 2015 A.D."); // 2015 Nepal earthquake
    expect(bsToAd("2076-01-01")).toBe("April 14, 2019 A.D.");
    expect(bsToAd("2077-01-01")).toBe("April 13, 2020 A.D."); // Gregorian leap year
    expect(bsToAd("2078-01-01")).toBe("April 14, 2021 A.D.");
    expect(bsToAd("2079-01-01")).toBe("April 14, 2022 A.D.");
    expect(bsToAd("2080-01-01")).toBe("April 14, 2023 A.D.");
    expect(bsToAd("2081-01-01")).toBe("April 13, 2024 A.D."); // Gregorian leap year
    expect(bsToAd("२०८१-०९-१५")).toBe("December 30, 2024 A.D.");
    expect(bsToAd("2082-01-01")).toBe("April 14, 2025 A.D.");
    expect(bsToAd("२०८२-०१-२२")).toBe("May 5, 2025 A.D.");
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

  it("parses Devanagari digits, handwritten named/numeric months, and leading-zero days", () => {
    expect(bsToAd("२०८१-०१-०१")).toBe("April 13, 2024 A.D.");
    expect(bsToAd("साल २०५६ महिना साउन गते १२")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("२०८२ बैशाख १")).toBe("April 14, 2025 A.D.");
    expect(bsToAd("२०८२ बैशाख ०१")).toBe("April 14, 2025 A.D.");

    // Zero-padded days (01–09) and numeric months in साल/महिना/गते
    const namedZeroPad = bsToAd("साल २०५६ महिना साउन गते ०५");
    const numericZeroPad = bsToAd("साल २०५६ महिना ०४ गते ०५");
    expect(namedZeroPad).toBe("July 21, 1999 A.D.");
    expect(numericZeroPad).toBe(namedZeroPad);
    expect(bsToAd("साल: २०५६ महिना: ०४ गते: ०५")).toBe("July 21, 1999 A.D.");
    expect(bsToAd("साल २०५६ महिना ४ गते ५")).toBe("July 21, 1999 A.D.");
  });

  it("returns structured BS dates and formats clean English BS + AD strings without Devanagari", () => {
    const parsed = parseBsDate("साल २०५६ महिना साउन गते ०५");
    expect(parsed).toEqual({
      year: 2056,
      month: 4,
      monthName: "Shrawan",
      day: 5,
      iso: "2056-04-05",
      formatted: "2056-04-05 B.S.",
    });

    const formatted = formatBsDateWithAd("साल २०५६ महिना ०४ गते ०५");
    expect(formatted).toBe("2056-04-05 B.S. (July 21, 1999 A.D.)");
    expect(/[\u0900-\u097F]/.test(formatted)).toBe(false);
  });

  it("normalizes A.D. dates across ISO, abbreviated month, and full month formats", () => {
    expect(parseAdDate("January 29, 2001 A.D.")).toEqual({ year: 2001, month: 1, day: 29 });
    expect(parseAdDate("2001-JAN-29 A.D.")).toEqual({ year: 2001, month: 1, day: 29 });
    expect(parseAdDate("2001-01-29 A.D.")).toEqual({ year: 2001, month: 1, day: 29 });
    expect(parseAdDate("invalid")).toBeNull();
  });

  it("validates year bounds and exact per-month day counts", () => {
    expect(bsToAd("1969-01-01")).toBe("");
    expect(bsToAd("2101-01-01")).toBe("");
    expect(bsToAd("2080-13-01")).toBe("");
    expect(bsToAd("2080-00-10")).toBe("");
    expect(bsToAd("साल २०५६ महिना साउन गते ००")).toBe("");
    expect(bsToAd("साल २०५६ महिना १३ गते ०५")).toBe("");
    // 2080 Poush (month 9) has only 29 days
    expect(bsToAd("2080-09-30")).toBe("");
    // 2080 Chaitra (month 12) has 30 days
    expect(bsToAd("2080-12-31")).toBe("");
    // 2081 Baisakh (month 1) has 31 days
    expect(bsToAd("2081-01-32")).toBe("");
  });
});
