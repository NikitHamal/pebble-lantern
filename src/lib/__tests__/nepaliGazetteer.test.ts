import { describe, expect, it } from "vitest";
import {
  BS_MONTH_DAYS,
  NEPAL_DISTRICTS,
  NEPAL_PALIKAS,
  PALIKA_TIER_SUFFIX,
  bsToAd,
  convertNepalArea,
  formatBsDateWithAd,
  formatNepalAreaEnglish,
  formatNepalAreasEnglish,
  formatNprAmount,
  isLikelyBsDate,
  nprToWords,
  parseAdDate,
  parseBsDate,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  splitNepalAreaParcels,
  transliterateDeva,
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

  it("parses bounded DD-MM-YYYY B.S. dates without matching hyphenated citizenship IDs", () => {
    expect(parseBsDate("१२-०४-२०५६")).toEqual({
      year: 2056,
      month: 4,
      monthName: "Shrawan",
      day: 12,
      iso: "2056-04-12",
      formatted: "2056-04-12 B.S.",
    });
    expect(bsToAd("१२-०४-२०५६")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("12/04/2056")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("12.04.2056")).toBe("July 28, 1999 A.D.");
    expect(bsToAd("मिति: १२-०४-२०५६")).toBe("July 28, 1999 A.D.");

    // Multi-segment hyphenated citizenship IDs must not match as DD-MM-YYYY dates
    expect(parseBsDate("12-01-75-01234")).toBeNull();
    expect(parseBsDate("12-01-75-2056")).toBeNull();
    expect(parseBsDate("01-04-2056-12")).toBeNull();
  });

  it("parses '<day> गते' prose dates and restricts standalone day fallback after month/year", () => {
    expect(parseBsDate("वडा नं. ५, मिति २०८१ साल भाद्र १५ गते")).toEqual({
      year: 2081,
      month: 5,
      monthName: "Bhadra",
      day: 15,
      iso: "2081-05-15",
      formatted: "2081-05-15 B.S.",
    });
    expect(bsToAd("वडा नं. ५, मिति २०८१ साल भाद्र १५ गते")).toBe("August 31, 2024 A.D.");
    expect(bsToAd("२०८१ साल भाद्र ०५ गते")).toBe("August 21, 2024 A.D.");
    // Standalone day fallback ignores earlier numbers before the matched month/year
    expect(bsToAd("वडा नं. ५, मिति २०८१ साल भाद्र १५")).toBe("August 31, 2024 A.D.");
    expect(parseBsDate("वडा नं. ५, मिति २०८१ साल भाद्र")).toBeNull();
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

describe("753-Palika gazetteer integrity and snapMunicipality", () => {
  it("bundles all 753 official Nepali Palikas with exact tier counts across all 77 districts", () => {
    expect(NEPAL_PALIKAS).toHaveLength(753);

    const tierCounts = { MC: 0, SMC: 0, M: 0, RM: 0 };
    const districtsSeen = new Set<string>();
    const validDistricts = new Set(NEPAL_DISTRICTS.map((d) => d.en));

    for (const p of NEPAL_PALIKAS) {
      expect(p.ne.trim().length).toBeGreaterThan(0);
      expect(p.en.trim().length).toBeGreaterThan(0);
      expect(validDistricts.has(p.district)).toBe(true);
      tierCounts[p.tier]++;
      districtsSeen.add(p.district);
    }

    expect(tierCounts).toEqual({ MC: 6, SMC: 11, M: 276, RM: 460 });
    expect(districtsSeen.size).toBe(77);
  });

  it("snaps every single one of the 753 official Palikas to its exact Nepali name, English name, and tier", () => {
    for (const p of NEPAL_PALIKAS) {
      const expectedSuffix = PALIKA_TIER_SUFFIX[p.tier];
      const res = snapMunicipality(`${p.ne}${expectedSuffix.ne}`, p.district);
      expect(res.nepali).toBe(`${p.ne}${expectedSuffix.ne}`);
      expect(res.english).toBe(`${p.en}${expectedSuffix.en}`);
      expect(res.meta).toBe(p.district);
    }
  });

  it("returns Sub-Metropolitan City (उपमहानगरपालिका) for all 11 Sub-Metropolitan Cities", () => {
    const subMetros = NEPAL_PALIKAS.filter((p) => p.tier === "SMC");
    expect(subMetros).toHaveLength(11);

    for (const smc of subMetros) {
      const fullRes = snapMunicipality(`${smc.ne} उपमहानगरपालिका`, smc.district);
      expect(fullRes.nepali).toBe(`${smc.ne} उपमहानगरपालिका`);
      expect(fullRes.english).toBe(`${smc.en} Sub-Metropolitan City`);

      const abbrRes = snapMunicipality(`${smc.ne} उ.म.न.पा.`, smc.district);
      expect(abbrRes.nepali).toBe(`${smc.ne} उपमहानगरपालिका`);
      expect(abbrRes.english).toBe(`${smc.en} Sub-Metropolitan City`);
    }
  });

  it("prefers matches within the snapped district when disambiguating duplicate Palika names", () => {
    const raptiChitwan = snapMunicipality("राप्ती", "चितवन");
    expect(raptiChitwan.english).toBe("Rapti Municipality");
    expect(raptiChitwan.nepali).toBe("राप्ती नगरपालिका");
    expect(raptiChitwan.meta).toBe("Chitwan");

    const raptiDang = snapMunicipality("राप्ती", "दाङ");
    expect(raptiDang.english).toBe("Rapti Rural Municipality");
    expect(raptiDang.nepali).toBe("राप्ती गाउँपालिका");
    expect(raptiDang.meta).toBe("Dang");

    const godawariKailali = snapMunicipality("गोदावरी नगरपालिका", "कैलाली");
    expect(godawariKailali.english).toBe("Godawari Municipality");
    expect(godawariKailali.meta).toBe("Kailali");
  });

  it("preserves historical VDC (गा.वि.स.) suffixes alongside modern Palikas", () => {
    const knownVdc = snapMunicipality("गोदावरी गा.वि.स.", "ललितपुर");
    expect(knownVdc.nepali).toBe("गोदावरी गा.वि.स.");
    expect(knownVdc.english).toBe("Godawari VDC");

    const historicVdc = snapMunicipality("खोप्लाङ गा.वि.स.");
    expect(historicVdc.nepali).toBe("खोप्लाङ गा.वि.स.");
    expect(historicVdc.english.endsWith(" VDC")).toBe(true);
  });
});

describe("snapDistrict", () => {
  it("snaps Western Rukum and Eastern Rukum accurately without alias collision", () => {
    const west = snapDistrict("रुकुम पश्चिम");
    expect(west.nepali).toBe("रुकुम पश्चिम");
    expect(west.english).toBe("Western Rukum");
    expect(west.meta).toBe("Karnali Province");

    const east = snapDistrict("रुकुम पूर्व");
    expect(east.nepali).toBe("रुकुम पूर्व");
    expect(east.english).toBe("Eastern Rukum");
    expect(east.meta).toBe("Lumbini Province");

    const westSub = snapDistrict("जिल्ला प्रशासन कार्यालय, रुकुम पश्चिम");
    expect(westSub.nepali).toBe("रुकुम पश्चिम");
    expect(westSub.english).toBe("Western Rukum");
    expect(westSub.meta).toBe("Karnali Province");
  });

  it("snaps all 77 official districts accurately", () => {
    expect(NEPAL_DISTRICTS).toHaveLength(77);
    for (const d of NEPAL_DISTRICTS) {
      const res = snapDistrict(d.ne);
      expect(res.nepali).toBe(d.ne);
      expect(res.english).toBe(d.en);
      expect(res.meta).toBe(`${d.province} Province`);
    }
  });

  it("restricts matching to Pass 1 exact canonical, alias, and English names when exactOnly is true", () => {
    expect(snapDistrict("काठमाडौं", { exactOnly: true })).toMatchObject({
      nepali: "काठमाडौं",
      english: "Kathmandu",
      snapped: false,
      meta: "Bagmati Province",
    });
    expect(snapDistrict("काठमान्डौ", { exactOnly: true })).toMatchObject({
      nepali: "काठमाडौं",
      english: "Kathmandu",
      snapped: true,
      meta: "Bagmati Province",
    });
    expect(snapDistrict("Jhapa", { exactOnly: true })).toMatchObject({
      nepali: "झापा",
      english: "Jhapa",
      snapped: false,
      meta: "Koshi Province",
    });

    // Summary row token "जम्मा" must not fuzzy-snap to Jumla in exactOnly mode
    const jamma = snapDistrict("जम्मा", { exactOnly: true });
    expect(jamma.meta).toBeUndefined();
    expect(jamma.snapped).toBe(false);

    // Substring and typo inputs must not match in exactOnly mode
    expect(snapDistrict("जिल्ला प्रशासन कार्यालय, रुकुम पश्चिम", { exactOnly: true }).meta).toBeUndefined();
    expect(snapDistrict("ललितपूर", { exactOnly: true }).meta).toBeUndefined();

    // Default fuzzy mode continues to snap OCR typos
    expect(snapDistrict("ललितपूर")).toMatchObject({
      nepali: "ललितपुर",
      english: "Lalitpur",
      snapped: true,
      meta: "Bagmati Province",
    });
  });
});

describe("nprToWords", () => {
  it("strips currency prefixes and stray leading dots before converting to legal English words", () => {
    expect(nprToWords("रु. ४८५०")).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
    expect(nprToWords("Rs. 4,850")).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
    expect(nprToWords("NRs. 4,850/-")).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
    expect(nprToWords("NPR 4850.50")).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty and Fifty Paisa Only"
    );
    expect(nprToWords("रू. ४,८५०.५०")).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty and Fifty Paisa Only"
    );
    expect(nprToWords("रुपैयाँ १,२५,०००")).toBe("Nepalese Rupees One Lakh Twenty Five Thousand Only");
    expect(nprToWords("रू. ४,८५०/-")).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
    expect(nprToWords("..4850")).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
    expect(nprToWords("")).toBe("");
    expect(nprToWords("0")).toBe("");
  });

  it("handles fractional paisa rounding, carry-over, and paisa-only amounts", () => {
    expect(nprToWords("4850.5")).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty and Fifty Paisa Only"
    );
    expect(nprToWords("4850.05")).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty and Five Paisa Only"
    );
    expect(nprToWords("4850.00")).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
    expect(nprToWords("4850.996")).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty One Only");
    expect(nprToWords("0.50")).toBe("Nepalese Rupees Fifty Paisa Only");
    expect(nprToWords("0.00")).toBe("");
  });

  it("converts 20 Arab, 1 Kharab, and larger South-Asian crore magnitudes without undefined tokens", () => {
    const twentyArab = nprToWords("20000000000");
    expect(twentyArab).toBe("Nepalese Rupees Two Thousand Crore Only");
    expect(twentyArab).not.toContain("undefined");

    const oneKharab = nprToWords("100000000000");
    expect(oneKharab).toBe("Nepalese Rupees Ten Thousand Crore Only");
    expect(oneKharab).not.toContain("undefined");

    const twentyArabWithPaisa = nprToWords("20000000000.75");
    expect(twentyArabWithPaisa).toBe("Nepalese Rupees Two Thousand Crore and Seventy Five Paisa Only");
    expect(twentyArabWithPaisa).not.toContain("undefined");
  });
});

describe("formatNprAmount", () => {
  it("strips Devanagari and English currency prefixes and trailing /- before prepending a single NPR prefix", () => {
    expect(formatNprAmount("रु. ४,८५०/-")).toBe("NPR 4,850");
    expect(formatNprAmount("रू. ४,८५०/-")).toBe("NPR 4,850");
    expect(formatNprAmount("रुपैयाँ ५,००,०००")).toBe("NPR 5,00,000");
    expect(formatNprAmount("रुपैया १,२५,०००")).toBe("NPR 1,25,000");
    expect(formatNprAmount("NRs. 4,850/-")).toBe("NPR 4,850");
    expect(formatNprAmount("Rs. 4,850")).toBe("NPR 4,850");
    expect(formatNprAmount("NPR 4,850")).toBe("NPR 4,850");
    expect(formatNprAmount("NPR. 4,850/-")).toBe("NPR 4,850");
    expect(formatNprAmount("६,००,०००.००")).toBe("NPR 6,00,000.00");
    expect(formatNprAmount("४८५०")).toBe("NPR 4850");
  });

  it("returns empty string for prefix-only or digit-less currency strings", () => {
    expect(formatNprAmount("")).toBe("");
    expect(formatNprAmount("रु.")).toBe("");
    expect(formatNprAmount("रू. /-")).toBe("");
    expect(formatNprAmount("रुपैयाँ")).toBe("");
    expect(formatNprAmount("NPR")).toBe("");
    expect(formatNprAmount("Rs. /-")).toBe("");
  });
});

describe("convertNepalArea", () => {
  it("converts bare 3-part Terai tuples with Bigha-Kattha-Dhur math", () => {
    // 1 Bigha, 2 Kattha, 5 Dhur = 6772.63 + 677.26 + 84.65 = 7534.54 sq. m
    const byDistrictNe = convertNepalArea("१-२-५", { district: "झापा" });
    expect(byDistrictNe).toBe("7534.54 sq. m (81101.0 sq. ft)");

    const byDistrictEn = convertNepalArea("1-2-5", "Rupandehi");
    expect(byDistrictEn).toBe("7534.54 sq. m (81101.0 sq. ft)");

    const byRegion = convertNepalArea("0-2-10", { region: "terai" });
    // 2*338.63 + 10*16.93 = 846.56 sq. m
    expect(byRegion).toBe("846.56 sq. m (9112.3 sq. ft)");
  });

  it("converts 4-part tuples and Hill tuples with Ropani-Aana-Paisa-Dam math", () => {
    // 0-4-2-0 -> 4*31.8 + 2*7.95 = 143.10 sq. m
    expect(convertNepalArea("०-४-२-०", { district: "ललितपुर" })).toBe("143.10 sq. m (1540.3 sq. ft)");
    // Even if district is Terai, 4-part tuple is Ropani-Aana-Paisa-Dam
    expect(convertNepalArea("0-4-2-0", { district: "Jhapa" })).toBe("143.10 sq. m (1540.3 sq. ft)");
    // Hill 3-part tuple defaults to Ropani-Aana-Paisa
    expect(convertNepalArea("1-2-0", { district: "Kathmandu" })).toBe("572.32 sq. m (6160.4 sq. ft)");
  });

  it("converts explicit square-meter inputs directly to sq. m and sq. ft", () => {
    expect(convertNepalArea("१२० वर्ग मिटर")).toBe("120.00 sq. m (1291.7 sq. ft)");
    expect(convertNepalArea("250.5 व.मि.")).toBe("250.50 sq. m (2696.4 sq. ft)");
    expect(convertNepalArea("100 sq.m")).toBe("100.00 sq. m (1076.4 sq. ft)");
    expect(convertNepalArea("85.25 m²")).toBe("85.25 sq. m (917.6 sq. ft)");
  });

  it("matches explicit partial and full Nepal land area units by keyword rather than position", () => {
    // 4 Aana = 4 * 31.8 = 127.20 sq. m
    expect(convertNepalArea("४ आना")).toBe("127.20 sq. m (1369.2 sq. ft)");
    // 4 Aana 2 Paisa = 4 * 31.8 + 2 * 7.95 = 143.10 sq. m
    expect(convertNepalArea("४ आना २ पैसा")).toBe("143.10 sq. m (1540.3 sq. ft)");
    // 5 Kattha 10 Dhur = 5 * 338.63 + 10 * 16.93 = 1862.45 sq. m
    expect(convertNepalArea("५ कट्ठा १० धुर")).toBe("1862.45 sq. m (20047.2 sq. ft)");
    // 10 Dhur = 10 * 16.93 = 169.30 sq. m
    expect(convertNepalArea("१० धुर")).toBe("169.30 sq. m (1822.3 sq. ft)");
    // 2 Ropani 3 Paisa = 2 * 508.72 + 3 * 7.95 = 1041.29 sq. m
    expect(convertNepalArea("2 Ropani 3 Paisa")).toBe("1041.29 sq. m (11208.3 sq. ft)");
    // 2 Ropani 4 Aana = 2 * 508.72 + 4 * 31.8 = 1144.64 sq. m
    expect(convertNepalArea("२ रोपनी ४ आना")).toBe("1144.64 sq. m (12320.8 sq. ft)");
    // Unit-before-number forms
    expect(convertNepalArea("आना ४ पैसा २")).toBe("143.10 sq. m (1540.3 sq. ft)");
    expect(convertNepalArea("कट्ठा ५ धुर १०")).toBe("1862.45 sq. m (20047.2 sq. ft)");
    expect(convertNepalArea("Ropani 2 Paisa 3")).toBe("1041.29 sq. m (11208.3 sq. ft)");
  });

  it("falls back to tuple parsing when a unit label precedes a hyphenated tuple", () => {
    expect(convertNepalArea("रोपनी ०-४-२-०")).toBe("143.10 sq. m (1540.3 sq. ft)");
    expect(convertNepalArea("०-४-२-० रोपनी")).toBe("143.10 sq. m (1540.3 sq. ft)");
    expect(convertNepalArea("बिघा १-२-५")).toBe("7534.54 sq. m (81101.0 sq. ft)");
  });

  it("handles international 3-digit and South Asian 2-digit thousands commas in metric and unit-labeled areas", () => {
    expect(convertNepalArea("१,२५०.५० वर्ग मिटर")).toBe("1250.50 sq. m (13460.3 sq. ft)");
    expect(convertNepalArea("1,250 sq.m")).toBe("1250.00 sq. m (13454.9 sq. ft)");
    expect(convertNepalArea("1,25,000.50 m2")).toBe("125000.50 sq. m (1345492.9 sq. ft)");
    expect(convertNepalArea("1,250 ropani")).toBe("635900.00 sq. m (6844764.0 sq. ft)");
    expect(convertNepalArea("ropani 1,250")).toBe("635900.00 sq. m (6844764.0 sq. ft)");
    expect(convertNepalArea("१,००,००० वर्ग मिटर")).toBe("100000.00 sq. m (1076390.0 sq. ft)");
    expect(convertNepalArea("1,250 bigha")).toBe("8465787.50 sq. m (91124890.1 sq. ft)");
  });
});

describe("formatNepalAreaEnglish", () => {
  it("translates Devanagari area units and digits into clean English with accurate conversions", () => {
    expect(formatNepalAreaEnglish("४ आना")).toBe("4 Aana (127.20 sq. m (1369.2 sq. ft))");
    expect(formatNepalAreaEnglish("४ आना २ पैसा")).toBe("4 Aana 2 Paisa (143.10 sq. m (1540.3 sq. ft))");
    expect(formatNepalAreaEnglish("२ रोपनी ४ आना")).toBe("2 Ropani 4 Aana (1144.64 sq. m (12320.8 sq. ft))");
    expect(formatNepalAreaEnglish("५ कट्ठा १० धुर")).toBe("5 Kattha 10 Dhur (1862.45 sq. m (20047.2 sq. ft))");
    expect(formatNepalAreaEnglish("१ विघा २ कठ्ठा ५ धुर")).toBe("1 Bigha 2 Kattha 5 Dhur (7534.54 sq. m (81101.0 sq. ft))");
    expect(formatNepalAreaEnglish("रोपनी ०-४-२-०")).toBe("Ropani 0-4-2-0 (143.10 sq. m (1540.3 sq. ft))");
    expect(formatNepalAreaEnglish("०-४-२-०")).toBe("0-4-2-0 (143.10 sq. m (1540.3 sq. ft))");
  });

  it("formats explicit square-meter strings cleanly without repeating sq. m twice", () => {
    const sqm = formatNepalAreaEnglish("१२० वर्ग मिटर");
    expect(sqm).toBe("120.00 sq. m (1291.7 sq. ft)");
    expect(sqm.match(/sq\. m/g)).toHaveLength(1);
    expect(/[\u0900-\u097F]/.test(sqm)).toBe(false);

    const abbr = formatNepalAreaEnglish("250.5 व.मि.");
    expect(abbr).toBe("250.50 sq. m (2696.4 sq. ft)");
    expect(abbr.match(/sq\. m/g)).toHaveLength(1);

    expect(formatNepalAreaEnglish("१,२५०.५० वर्ग मिटर")).toBe("1250.50 sq. m (13460.3 sq. ft)");
  });
});

describe("splitNepalAreaParcels and formatNepalAreasEnglish", () => {
  it("splits on semicolons, newlines, and parcel-level commas without breaking thousands commas or descending unit lists", () => {
    expect(splitNepalAreaParcels("०-१०-५; ०-५-०")).toEqual(["०-१०-५", "०-५-०"]);
    expect(splitNepalAreaParcels("०-१०-५, ०-५-०")).toEqual(["०-१०-५", "०-५-०"]);
    expect(splitNepalAreaParcels("0-4-2-0\n0-2-1-0")).toEqual(["0-4-2-0", "0-2-1-0"]);
    expect(splitNepalAreaParcels("१,२५०.५० वर्ग मिटर")).toEqual(["१,२५०.५० वर्ग मिटर"]);
    expect(splitNepalAreaParcels("१,२५०.५० वर्ग मिटर; ५०० वर्ग मिटर")).toEqual([
      "१,२५०.५० वर्ग मिटर",
      "५०० वर्ग मिटर",
    ]);
    expect(splitNepalAreaParcels("१,२५०.५० वर्ग मिटर, ५०० वर्ग मिटर")).toEqual([
      "१,२५०.५० वर्ग मिटर",
      "५०० वर्ग मिटर",
    ]);
    // Single parcel with comma-separated descending units stays intact
    expect(splitNepalAreaParcels("2 Ropani, 4 Aana")).toEqual(["2 Ropani, 4 Aana"]);
    expect(splitNepalAreaParcels("1 Bigha, 2 Kattha, 5 Dhur")).toEqual(["1 Bigha, 2 Kattha, 5 Dhur"]);
    // Repeated unit indicates multiple parcels
    expect(splitNepalAreaParcels("2 Ropani 4 Aana, 1 Ropani 2 Aana")).toEqual([
      "2 Ropani 4 Aana",
      "1 Ropani 2 Aana",
    ]);
  });

  it("formats multi-parcel Terai, Hill, and comma-formatted metric strings joined with '; '", () => {
    expect(formatNepalAreasEnglish("०-१०-५; ०-५-०", { district: "Jhapa" })).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft)); 0-5-0 (1693.15 sq. m (18224.9 sq. ft))"
    );
    expect(formatNepalAreasEnglish("०-१०-५, ०-५-०", { district: "Jhapa" })).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft)); 0-5-0 (1693.15 sq. m (18224.9 sq. ft))"
    );
    expect(formatNepalAreasEnglish("0-4-2-0, 0-2-1-0", { district: "Kathmandu" })).toBe(
      "0-4-2-0 (143.10 sq. m (1540.3 sq. ft)); 0-2-1-0 (71.55 sq. m (770.2 sq. ft))"
    );
    expect(formatNepalAreasEnglish("१,२५०.५० वर्ग मिटर; ५०० वर्ग मिटर")).toBe(
      "1250.50 sq. m (13460.3 sq. ft); 500.00 sq. m (5381.9 sq. ft)"
    );
    expect(formatNepalAreasEnglish("2 Ropani, 4 Aana")).toBe(
      "2 Ropani, 4 Aana (1144.64 sq. m (12320.8 sq. ft))"
    );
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
    expect(snapMunicipality("बूढानीलकण्ठ नगरपालिका")).toMatchObject({
      original: "बूढानीलकण्ठ नगरपालिका",
      nepali: "बूढानीलकण्ठ नगरपालिका",
      english: "Budhanilkantha Municipality",
      snapped: false,
    });
    expect(snapMunicipality("ललितपूर महानगरपालिका")).toMatchObject({
      original: "ललितपूर महानगरपालिका",
      nepali: "ललितपुर महानगरपालिका",
      english: "Lalitpur Metropolitan City",
      snapped: true,
    });
    expect(snapMunicipality("सूर्यबिनायक नगरपालिका")).toMatchObject({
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

describe("transliterateDeva hardening", () => {
  it("peels punctuation before dictionary lookup and phonetic conversion", () => {
    expect(transliterateDeva("नेपाल,")).toBe("Nepal,");
    expect(transliterateDeva("श्रेष्ठ,")).toBe("Shrestha,");
    expect(transliterateDeva("(नेपाल)")).toBe("(Nepal)");
    expect(transliterateDeva("के.सी.")).toBe("K.C.");
  });

  it("handles Devanagari conjuncts (ज्ञ, क्ष, त्र) and strips raw nukta characters", () => {
    expect(transliterateDeva("ज्ञान")).toBe("Gyan");
    expect(transliterateDeva("रक्षा")).toBe("Raksha");
    expect(transliterateDeva("मन्त्रालय")).toBe("Mantralay");
    const kanun = transliterateDeva("क़ानून");
    expect(kanun).not.toContain("\u093C");
    expect(kanun).toBe("Kanun");
  });

  it("avoids forcing Title Case on mid-sentence prose tokens", () => {
    expect(transliterateDeva("यो नियम लागू हुनेछ")).toBe("Yo niyam lagu hunechh");
    expect(transliterateDeva("यो नियम। अर्को नियम")).toBe("Yo niyam। Arko niyam");
    expect(transliterateDeva("सुदूरगाउँ क्षेत्र", { titleCase: true })).toBe("Suduragaun Kshetr");
  });
});

describe("isLikelyBsDate calendar disambiguation", () => {
  it("distinguishes B.S. dates from Gregorian A.D. dates", () => {
    expect(isLikelyBsDate("२०८१-०९-१५")).toBe(true);
    expect(isLikelyBsDate("2081-09-15")).toBe(true);
    expect(isLikelyBsDate("2024-05-15 B.S.")).toBe(true);
    expect(isLikelyBsDate("वि.सं. 2024-05-15")).toBe(true);
    expect(isLikelyBsDate("साल २०५६ महिना साउन गते १२")).toBe(true);

    expect(isLikelyBsDate("1999-08-27")).toBe(false);
    expect(isLikelyBsDate("2024-05-15")).toBe(false);
    expect(isLikelyBsDate("1999-08-27", "Date of Birth (A.D.):")).toBe(false);
    expect(isLikelyBsDate("2058-04-15", "Date of Birth (A.D.):")).toBe(false);
    expect(isLikelyBsDate("2024-05-15 AD")).toBe(false);
    expect(isLikelyBsDate("2024-05-15 CE")).toBe(false);

    // Dual-calendar labels fall through to dateText signals
    expect(isLikelyBsDate("2058-04-15", "Date of Birth (B.S./A.D.):")).toBe(true);
    expect(isLikelyBsDate("२०५८-०४-१५", "Date (B.S./A.D.)")).toBe(true);
    expect(isLikelyBsDate("2024-05-15 B.S.", "Date (B.S./A.D.)")).toBe(true);
    expect(isLikelyBsDate("2081-09-15", "मिति (वि.सं./ई.सं.)")).toBe(true);
    expect(isLikelyBsDate("2001-07-30", "Date of Birth (B.S./A.D.):")).toBe(false);
    expect(isLikelyBsDate("2024-05-15", "मिति (वि.सं./ई.सं.)")).toBe(false);
    expect(isLikelyBsDate("2058-04-15 A.D.", "Date (B.S./A.D.)")).toBe(false);
  });

  it("mends a surname only when one known surname is clearly meant", () => {
    expect(snapPersonName("रोहित शरेष्ठ").nepali).toBe("रोहित श्रेष्ठ");
    expect(snapPersonName("गीता तिमिल्सेना").english).toBe("Gita Timilsina");
    // Two letters away from another surname, but a name of its own
    for (const name of ["हरि लम्साल", "राम सरकार"]) {
      expect(snapPersonName(name)).toMatchObject({ nepali: name, snapped: false });
    }
  });
});
