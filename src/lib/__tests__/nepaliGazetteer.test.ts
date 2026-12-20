import { describe, expect, it } from "vitest";
import {
  BS_MONTH_DAYS,
  bsToAd,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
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
});

describe("Gazetteer snapping (snapDistrict, snapMunicipality, snapPersonName)", () => {
  it("snaps districts from demo samples, aliases, OCR typos, English names, and decomposed Unicode", () => {
    expect(snapDistrict("जिल्ला काठमान्डौ")).toMatchObject({
      nepali: "काठमाडौं",
      english: "Kathmandu",
      snapped: true,
      meta: "Bagmati Province",
    });
    expect(snapDistrict("ललितपूर")).toMatchObject({
      nepali: "ललितपुर",
      english: "Lalitpur",
      snapped: true,
      meta: "Bagmati Province",
    });
    expect(snapDistrict("झापा")).toMatchObject({
      nepali: "झापा",
      english: "Jhapa",
      snapped: false,
      meta: "Koshi Province",
    });
    expect(snapDistrict("kathmandu")).toMatchObject({
      nepali: "काठमाडौं",
      english: "Kathmandu",
      snapped: false,
      meta: "Bagmati Province",
    });
    expect(snapDistrict("काठमाडौं".normalize("NFD"))).toMatchObject({
      nepali: "काठमाडौं",
      english: "Kathmandu",
      meta: "Bagmati Province",
    });
    // Non-matching words stay unsnapped
    expect(snapDistrict("अज्ञातशब्द").snapped).toBe(false);
    // Very long pasted string exercises dynamic DP buffer growth without error
    const longInput = "अ".repeat(120);
    expect(snapDistrict(longInput)).toMatchObject({
      nepali: longInput,
      snapped: false,
    });
  });

  it("snaps municipalities with exact keys, OCR typos, suffixes, and prototype-safe lookups", () => {
    expect(snapMunicipality("बूढानीलकण्ठ नगरपालिका")).toEqual({
      original: "बूढानीलकण्ठ नगरपालिका",
      nepali: "बूढानीलकण्ठ नगरपालिका",
      english: "Budhanilkantha Municipality",
      snapped: false,
    });
    expect(snapMunicipality("ललितपूर महानगरपालिका")).toEqual({
      original: "ललितपूर महानगरपालिका",
      nepali: "ललितपुर महानगरपालिका",
      english: "Lalitpur Metropolitan City",
      snapped: true,
    });
    expect(snapMunicipality("सूर्यबिनायक नगरपालिका")).toEqual({
      original: "सूर्यबिनायक नगरपालिका",
      nepali: "सूर्यविनायक नगरपालिका",
      english: "Suryabinayak Municipality",
      snapped: true,
    });
    expect(snapMunicipality("constructor").snapped).toBe(false);
    expect(snapMunicipality("ख".repeat(120) + " नगरपालिका").snapped).toBe(false);
  });

  it("snaps person names from demo samples, OCR typos, decomposed Unicode, and non-matching surnames", () => {
    expect(snapPersonName("आभास वसनेत")).toEqual({
      original: "आभास वसनेत",
      nepali: "आभास बस्नेत",
      english: "Aavash Basnet",
      snapped: true,
    });
    expect(snapPersonName("प्रिया स्रेष्ठ")).toEqual({
      original: "प्रिया स्रेष्ठ",
      nepali: "प्रिया श्रेष्ठ",
      english: "Priya Shrestha",
      snapped: true,
    });
    expect(snapPersonName("रमेश अधिकारि")).toEqual({
      original: "रमेश अधिकारि",
      nepali: "रमेश अधिकारी",
      english: "Ramesh Adhikari",
      snapped: true,
    });
    expect(snapPersonName("लक्ष्मण खडका")).toEqual({
      original: "लक्ष्मण खडका",
      nepali: "लक्ष्मण खड्का",
      english: "Laxman Khadka",
      snapped: true,
    });
    expect(snapPersonName("राम अज्ञातथर").snapped).toBe(false);
    expect(snapPersonName("राम " + "ग".repeat(120)).snapped).toBe(false);
  });
});
