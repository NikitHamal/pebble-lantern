import { describe, expect, it } from "vitest";
import { applyLegalGlossaryOnly, translateLegalPhrase } from "../nepaliLegalGlossary";

describe("Deterministic Nepali legal & administrative phrase glossary", () => {
  it("translates standard administrative abbreviations without phonetic fallback", () => {
    expect(translateLegalPhrase("गा.वि.स.")).toBe("V.D.C.");
    expect(translateLegalPhrase("न.पा.")).toBe("Municipality");
    expect(translateLegalPhrase("गा.पा.")).toBe("Rural Municipality");
    expect(translateLegalPhrase("म.न.पा.")).toBe("Metropolitan City");
    expect(translateLegalPhrase("उ.म.न.पा.")).toBe("Sub-Metropolitan City");
    expect(translateLegalPhrase("वडा नं. ५")).toBe("Ward No. 5");
    expect(translateLegalPhrase("जिल्ला")).toBe("District");
    expect(translateLegalPhrase("आ.व. २०८१/०८२")).toBe("Fiscal Year 2081/082");
  });

  it("translates official legal, tax, land, and administrative headers and designations", () => {
    expect(translateLegalPhrase("नेपाल सरकार")).toBe("Government of Nepal");
    expect(translateLegalPhrase("नेपाली नागरिकताको प्रमाणपत्र")).toBe("Nepali Citizenship Certificate");
    expect(translateLegalPhrase("जग्गाधनी दर्ता प्रमाण पुर्जा")).toBe("Land Ownership Registration Certificate");
    expect(translateLegalPhrase("कर चुक्ता प्रमाणपत्र")).toBe("Tax Clearance Certificate");
    expect(translateLegalPhrase("सहायक प्रमुख जिल्ला अधिकारी")).toBe("Assistant Chief District Officer");
    expect(translateLegalPhrase("प्रमुख जिल्ला अधिकारी")).toBe("Chief District Officer");
    expect(translateLegalPhrase("प्रशासकीय अधिकृत")).toBe("Administrative Officer");
    expect(translateLegalPhrase("जिल्ला प्रशासन कार्यालय")).toBe("District Administration Office");
    expect(translateLegalPhrase("आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर")).toBe(
      "Inland Revenue Office, New Baneshwor"
    );
    expect(translateLegalPhrase("अब्बल")).toBe("Abal (Grade A)");
    expect(translateLegalPhrase("दोयम")).toBe("Doyam (Grade B)");
    expect(translateLegalPhrase("निवृत्तिभरण अधिकारपत्र")).toBe("Pension Authorization Letter");
  });

  it("applies longest-match replacement before falling back to transliterateDeva for unknown nouns", () => {
    const partial = applyLegalGlossaryOnly("जिल्ला प्रशासन कार्यालय, सुदूरगाउँ");
    expect(partial.matchedCount).toBe(1);
    expect(partial.hasUntranslatedDevanagari).toBe(true);
    expect(partial.english).toContain("District Administration Office");

    const full = translateLegalPhrase("जिल्ला प्रशासन कार्यालय, सुदूरगाउँ");
    expect(full).toContain("District Administration Office,");
    expect(/[\u0900-\u097F]/.test(full)).toBe(false);
  });

  it("matches inflected legal nouns with attached Nepali case postpositions", () => {
    const cases: Array<[string, string]> = [
      ["जिल्लाको", "District"],
      ["नगरपालिकामा", "Municipality"],
      ["करदाताले", "Taxpayer"],
      ["कार्यालयबाट", "Office"],
      ["जग्गाधनीले", "Landowner"],
      ["कार्यालयद्वारा", "Office"],
      ["जिल्लासम्म", "District"],
      ["करदातालाई", "Taxpayer"],
      ["प्रदेशका", "Province"],
      ["जिल्लाकी", "District"],
      ["जिल्ला प्रशासन कार्यालयबाट", "District Administration Office"],
    ];

    for (const [input, expected] of cases) {
      const res = applyLegalGlossaryOnly(input);
      expect(res.matchedCount).toBeGreaterThanOrEqual(1);
      expect(res.hasUntranslatedDevanagari).toBe(false);
      expect(res.english).toBe(expected);
    }
  });
});
