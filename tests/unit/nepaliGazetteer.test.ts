import { describe, expect, it } from "vitest";
import {
  convertNepalArea,
  neDigitsToAscii,
  nprToWords,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  transliterateDeva,
} from "../../src/lib/nepaliGazetteer";

describe("nepaliGazetteer snapping and conversions", () => {
  it("snaps misspelled district names to canonical Nepali and English names", () => {
    const ktm = snapDistrict("काठमान्डौ");
    expect(ktm.snapped).toBe(true);
    expect(ktm.nepali).toBe("काठमाडौं");
    expect(ktm.english).toBe("Kathmandu");
    expect(ktm.meta).toBe("Bagmati Province");

    const lalitpur = snapDistrict("ललितपूर");
    expect(lalitpur.snapped).toBe(true);
    expect(lalitpur.nepali).toBe("ललितपुर");
    expect(lalitpur.english).toBe("Lalitpur");
  });

  it("snaps municipalities and preserves administrative suffixes", () => {
    const exact = snapMunicipality("बूढानीलकण्ठ नगरपालिका");
    expect(exact.english).toBe("Budhanilkantha Municipality");

    const fuzzy = snapMunicipality("ललितपूर महानगरपालिका");
    expect(fuzzy.snapped).toBe(true);
    expect(fuzzy.nepali).toBe("ललितपुर महानगरपालिका");
    expect(fuzzy.english).toBe("Lalitpur Metropolitan City");
  });

  it("snaps person names with common OCR typos in surnames", () => {
    const basnet = snapPersonName("आभास वसनेत");
    expect(basnet.snapped).toBe(true);
    expect(basnet.english).toContain("Basnet");

    const shrestha = snapPersonName("प्रिया स्रेष्ठ");
    expect(shrestha.snapped).toBe(true);
    expect(shrestha.english).toContain("Shrestha");
  });

  it("converts Devanagari digits, Nepal land areas, and NPR amounts to words", () => {
    expect(neDigitsToAscii("२०८१-०९-१५")).toBe("2081-09-15");
    expect(convertNepalArea("०-४-२-०")).toContain("sq. m");
    expect(nprToWords("४८५०")).toContain("Four Thousand");
    expect(transliterateDeva("नेपाल")).toBeTruthy();
  });
});
