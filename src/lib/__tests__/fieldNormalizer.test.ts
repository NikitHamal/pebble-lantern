import { describe, expect, it } from "vitest";
import { getDemoSample, type ExtractedField } from "../docParsers";
import {
  applyFieldNormalization,
  buildNepaliEditUpdates,
  getDependentFieldPatches,
  getDistrictContextForField,
  normalizeFieldValue,
  toCleanEnglish,
} from "../fieldNormalizer";

function applyUpdates(fields: ExtractedField[], updates: ReturnType<typeof buildNepaliEditUpdates>): ExtractedField[] {
  return updates.reduce(
    (acc, u) => acc.map((f) => (f.key === u.key ? { ...f, ...u.patch } : f)),
    fields
  );
}

describe("Shared field normalization consistency across parsing, line assignment, and manual editing", () => {
  it("produces identical nepali, english, snapped, badge, and derived amountWords patches across App line assignment and FieldEditor edits", () => {
    const testCases: Array<{
      docType: "citizenship" | "lalpurja" | "tax_receipt" | "tax_clearance";
      fieldKey: string;
      rawText: string;
    }> = [
      { docType: "citizenship", fieldKey: "district", rawText: "काठमान्डौ" },
      { docType: "citizenship", fieldKey: "municipality", rawText: "बूढानीलकण्ठ न.पा." },
      { docType: "citizenship", fieldKey: "birthMunicipality", rawText: "जोरपाटी गा.वि.स." },
      { docType: "citizenship", fieldKey: "issuingDesignation", rawText: "सहायक प्रमुख जिल्ला अधिकारी" },
      { docType: "citizenship", fieldKey: "dateOfBirth", rawText: "साल २०५६ महिना साउन गते १२" },
      { docType: "lalpurja", fieldKey: "area", rawText: "०-४-२-०" },
      { docType: "lalpurja", fieldKey: "landType", rawText: "अब्बल" },
      { docType: "tax_receipt", fieldKey: "totalPaid", rawText: "४८५०" },
      { docType: "tax_clearance", fieldKey: "municipality", rawText: "आन्तरिक राजस्व कार्यालय, नयाँबानेश्वर" },
      { docType: "tax_clearance", fieldKey: "wardNo", rawText: "वडा नं. १०" },
    ];

    for (const tc of testCases) {
      const sample = getDemoSample(tc.docType);

      // Path A: App.tsx line-to-field assignment (uses applyFieldNormalization)
      const assignedFields = applyFieldNormalization(sample.fields, tc.fieldKey, tc.rawText, {
        recordRawOcr: true,
      });
      const assignedTarget = assignedFields.find((f) => f.key === tc.fieldKey);

      // Path B: FieldEditor.tsx manual edit (uses getDistrictContextForField + normalizeFieldValue)
      const ctx = getDistrictContextForField(sample.fields, tc.fieldKey);
      const { patch, derivedPatches } = normalizeFieldValue(tc.fieldKey, tc.rawText, ctx);
      const editedFields = sample.fields.map((f) => {
        if (f.key === tc.fieldKey) return { ...f, ...patch };
        if (derivedPatches?.[f.key]) return { ...f, ...derivedPatches[f.key] };
        return f;
      });
      const editedTarget = editedFields.find((f) => f.key === tc.fieldKey);

      expect(assignedTarget?.nepali).toBe(editedTarget?.nepali);
      expect(assignedTarget?.english).toBe(editedTarget?.english);
      expect(assignedTarget?.snapped).toBe(editedTarget?.snapped);
      expect(assignedTarget?.badge).toBe(editedTarget?.badge);

      if (tc.fieldKey === "totalPaid") {
        const assignedWords = assignedFields.find((f) => f.key === "amountWords");
        const editedWords = editedFields.find((f) => f.key === "amountWords");
        expect(assignedWords?.english).toBe("Nepalese Rupees Four Thousand Eight Hundred Fifty Only");
        expect(assignedWords?.english).toBe(editedWords?.english);
        expect(assignedWords?.badge).toBe(editedWords?.badge);
      }
    }
  });

  it("uses the document's detected district context when normalizing municipality", () => {
    const sample = getDemoSample("citizenship");
    const withKailali = applyFieldNormalization(sample.fields, "district", "कैलाली");
    const withGodawari = applyFieldNormalization(withKailali, "municipality", "गोदावरी नगरपालिका");
    const mun = withGodawari.find((f) => f.key === "municipality");

    expect(mun?.english).toBe("Godawari Municipality");
    expect(mun?.badge).toBe("Kailali");
  });

  it("expands administrative abbreviations identically in toCleanEnglish", () => {
    expect(toCleanEnglish("वडा नं. ५, गा.वि.स.")).toBe("Ward No. 5, V.D.C.");
    expect(toCleanEnglish("जिल्ला प्रशासन कार्यालय")).toBe("District Administration Office");
  });

  it("normalizes sex values into canonical Nepali and English labels", () => {
    expect(normalizeFieldValue("sex", "Female").patch).toMatchObject({
      nepali: "महिला",
      english: "Female",
    });
    expect(normalizeFieldValue("sex", "महिला").patch).toMatchObject({
      nepali: "महिला",
      english: "Female",
    });
    expect(normalizeFieldValue("sex", "Male").patch).toMatchObject({
      nepali: "पुरुष",
      english: "Male",
    });
    expect(normalizeFieldValue("sex", "पुरूष").patch).toMatchObject({
      nepali: "पुरुष",
      english: "Male",
    });
    expect(normalizeFieldValue("sex", "पष").patch).toMatchObject({
      nepali: "पुरुष",
      english: "Male",
    });
    expect(normalizeFieldValue("sex", "अन्य").patch.nepali).toBe("अन्य");
  });

  it("preserves Gregorian A.D. dates in date fields while still converting B.S. dates", () => {
    const adDob = normalizeFieldValue("dateOfBirth", "1999-08-27").patch;
    expect(adDob.english).toBe("1999-08-27");
    expect(adDob.badge).toBeUndefined();

    const explicitAd = normalizeFieldValue("issueDate", "2024-05-15 A.D.").patch;
    expect(explicitAd.english).toBe("2024-05-15 A.D.");
    expect(explicitAd.badge).toBeUndefined();

    const devaBs = normalizeFieldValue("issueDate", "२०८१-०९-१५").patch;
    expect(devaBs.english).toBe("2081-09-15 B.S. (December 30, 2024 A.D.)");
    expect(devaBs.badge).toBe("B.S. → A.D.");

    const highYearAsciiBs = normalizeFieldValue("paymentDate", "2081-09-15").patch;
    expect(highYearAsciiBs.english).toBe("2081-09-15 B.S. (December 30, 2024 A.D.)");
    expect(highYearAsciiBs.badge).toBe("B.S. → A.D.");

    const explicitBs = normalizeFieldValue("issueDate", "2024-05-15 B.S.").patch;
    expect(explicitBs.english).toContain("2024-05-15 B.S.");
    expect(explicitBs.badge).toBe("B.S. → A.D.");
  });

  it("derives amountWords with paisa for fractional totalPaid amounts", () => {
    const res = normalizeFieldValue("totalPaid", "रू. ४,८५०.५०");
    expect(res.derivedPatches?.amountWords?.english).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty and Fifty Paisa Only"
    );
    expect(res.derivedPatches?.amountWords?.badge).toBe("Auto-Words");
  });

  it("formats partial Devanagari area units and square-meter inputs cleanly without Devanagari leakage", () => {
    const aana = normalizeFieldValue("area", "४ आना").patch;
    expect(aana.english).toBe("4 Aana (127.20 sq. m (1369.2 sq. ft))");
    expect(aana.badge).toBe("Area Converted");
    expect(/[\u0900-\u097F]/.test(aana.english)).toBe(false);

    const ropaniAana = normalizeFieldValue("area", "२ रोपनी ४ आना").patch;
    expect(ropaniAana.english).toBe("2 Ropani 4 Aana (1144.64 sq. m (12320.8 sq. ft))");
    expect(/[\u0900-\u097F]/.test(ropaniAana.english)).toBe(false);

    const katthaDhur = normalizeFieldValue("area", "५ कट्ठा १० धुर").patch;
    expect(katthaDhur.english).toBe("5 Kattha 10 Dhur (1862.45 sq. m (20047.2 sq. ft))");

    const sqm = normalizeFieldValue("area", "१२० वर्ग मिटर").patch;
    expect(sqm.english).toBe("120.00 sq. m (1291.7 sq. ft)");
    expect(sqm.english.match(/sq\. m/g)).toHaveLength(1);
    expect(sqm.badge).toBe("Area Converted");
  });

  it("strips duplicate currency prefixes and trailing /- for totalPaid, taxableIncome, and taxPaid", () => {
    const paid = normalizeFieldValue("totalPaid", "रु. ४,८५०/-");
    expect(paid.patch.english).toBe("NPR 4,850");
    expect(paid.derivedPatches?.amountWords?.english).toBe(
      "Nepalese Rupees Four Thousand Eight Hundred Fifty Only"
    );

    expect(normalizeFieldValue("taxableIncome", "रुपैयाँ ५,००,०००").patch.english).toBe("NPR 5,00,000");
    expect(normalizeFieldValue("taxPaid", "NPR 4,850").patch.english).toBe("NPR 4,850");
    expect(normalizeFieldValue("taxPaid", "NRs. 12,500/-").patch.english).toBe("NPR 12,500");

    // Prefix-only strings with no digits must not produce a bare "NPR "
    expect(normalizeFieldValue("totalPaid", "रु.").patch.english).toBe("");
    expect(normalizeFieldValue("taxableIncome", "NPR").patch.english).toBe("");
  });
});

describe("Raw Nepali typing preservation and blur/Enter commit", () => {
  it("preserves trailing spaces during live typing and trims on commit", () => {
    const sample = getDemoSample("citizenship");
    const nameField = sample.fields.find((f) => f.key === "fullName")!;

    const liveUpdates = buildNepaliEditUpdates(sample.fields, nameField, "राम ", "live");
    const afterLive = applyUpdates(sample.fields, liveUpdates);
    const liveName = afterLive.find((f) => f.key === "fullName")!;

    expect(liveName.nepali).toBe("राम ");
    expect(liveName.english).toBe("Ram");
    expect(liveName.snapped).toBe(false);

    const commitUpdates = buildNepaliEditUpdates(afterLive, liveName, liveName.nepali, "commit");
    const afterCommit = applyUpdates(afterLive, commitUpdates);
    const committedName = afterCommit.find((f) => f.key === "fullName")!;

    expect(committedName.nepali).toBe("राम");
    expect(committedName.english).toBe("Ram");
  });

  it("preserves partial district and municipality prefixes during live typing and snaps on commit", () => {
    const sample = getDemoSample("citizenship");
    const districtField = sample.fields.find((f) => f.key === "district")!;

    // Backspacing "काठमाडौं" to "काठमा" must NOT re-expand during onChange
    const liveDistUpdates = buildNepaliEditUpdates(sample.fields, districtField, "काठमा", "live");
    const afterLiveDist = applyUpdates(sample.fields, liveDistUpdates);
    const liveDist = afterLiveDist.find((f) => f.key === "district")!;

    expect(liveDist.nepali).toBe("काठमा");
    expect(liveDist.english).toBe("Kathmandu");
    expect(liveDist.snapped).toBe(false);

    // Committing on blur/Enter snaps to canonical district name
    const commitDistUpdates = buildNepaliEditUpdates(afterLiveDist, liveDist, liveDist.nepali, "commit");
    const afterCommitDist = applyUpdates(afterLiveDist, commitDistUpdates);
    const committedDist = afterCommitDist.find((f) => f.key === "district")!;

    expect(committedDist.nepali).toBe("काठमाडौं");
    expect(committedDist.english).toBe("Kathmandu");
    expect(committedDist.snapped).toBe(true);

    // Partial municipality prefix in Rautahat ("गौरा") must stay editable until commit
    const inRautahat = applyFieldNormalization(sample.fields, "district", "रौतहट");
    const munField = inRautahat.find((f) => f.key === "municipality")!;
    const liveMunUpdates = buildNepaliEditUpdates(inRautahat, munField, "गौरा", "live");
    const afterLiveMun = applyUpdates(inRautahat, liveMunUpdates);
    const liveMun = afterLiveMun.find((f) => f.key === "municipality")!;

    expect(liveMun.nepali).toBe("गौरा");
    expect(liveMun.snapped).toBe(false);

    const commitMunUpdates = buildNepaliEditUpdates(afterLiveMun, liveMun, liveMun.nepali, "commit");
    const afterCommitMun = applyUpdates(afterLiveMun, commitMunUpdates);
    const committedMun = afterCommitMun.find((f) => f.key === "municipality")!;

    expect(committedMun.nepali).toBe("गौर नगरपालिका");
    expect(committedMun.english).toBe("Gaur Municipality");
    expect(committedMun.snapped).toBe(true);
  });

  it("restores rawOcr without snapping when reverted", () => {
    const sample = getDemoSample("citizenship");
    const districtField: ExtractedField = {
      ...sample.fields.find((f) => f.key === "district")!,
      nepali: "काठमाडौं",
      rawOcr: "काठमान्डौ",
      snapped: true,
    };
    const fields = sample.fields.map((f) => (f.key === "district" ? districtField : f));

    const revertUpdates = buildNepaliEditUpdates(fields, districtField, districtField.rawOcr!, "revert");
    const afterRevert = applyUpdates(fields, revertUpdates);
    const reverted = afterRevert.find((f) => f.key === "district")!;

    expect(reverted.nepali).toBe("काठमान्डौ");
    expect(reverted.snapped).toBe(false);
  });
});

describe("Cascading dependent field recalculation on district changes", () => {
  it("updates Lalpurja area from Ropani (596.17 sq. m) to Bigha (7500.68 sq. m) when district changes from Kathmandu to Rautahat", () => {
    const sample = getDemoSample("lalpurja");
    let fields = applyFieldNormalization(sample.fields, "district", "काठमाडौं");
    fields = applyFieldNormalization(fields, "area", "१-२-३");

    const beforeArea = fields.find((f) => f.key === "area")!;
    expect(beforeArea.english).toContain("596.17 sq. m");

    // Path A: applyFieldNormalization (OCR line assignment)
    const assignedRautahat = applyFieldNormalization(fields, "district", "रौतहट");
    const assignedArea = assignedRautahat.find((f) => f.key === "area")!;
    expect(assignedArea.nepali).toBe("१-२-३");
    expect(assignedArea.english).toContain("7500.68 sq. m");
    expect(assignedArea.badge).toBe("Area Converted");

    // Path B: FieldEditor live edit (even before blur)
    const distField = fields.find((f) => f.key === "district")!;
    const liveUpdates = buildNepaliEditUpdates(fields, distField, "रौतहट", "live");
    const areaUpdate = liveUpdates.find((u) => u.key === "area");
    expect(areaUpdate).toBeDefined();
    expect(areaUpdate?.patch.nepali).toBeUndefined();

    const editedRautahat = applyUpdates(fields, liveUpdates);
    const editedArea = editedRautahat.find((f) => f.key === "area")!;
    expect(editedArea.nepali).toBe("१-२-३");
    expect(editedArea.english).toContain("7500.68 sq. m");
  });

  it("re-disambiguates municipality and birthMunicipality without modifying dependent nepali strings", () => {
    const sample = getDemoSample("citizenship");
    let fields = applyFieldNormalization(sample.fields, "district", "ललितपुर");
    fields = applyFieldNormalization(fields, "birthDistrict", "");
    fields = applyFieldNormalization(fields, "municipality", "गोदावरी नगरपालिका");
    fields = applyFieldNormalization(fields, "birthMunicipality", "गोदावरी नगरपालिका");

    expect(fields.find((f) => f.key === "municipality")?.badge).toBe("Lalitpur");
    expect(fields.find((f) => f.key === "birthMunicipality")?.badge).toBe("Lalitpur");

    // Changing district to Kailali updates both municipality and birthMunicipality (since birthDistrict is empty)
    const depPatches = getDependentFieldPatches(fields, "district", {
      nepali: "कैलाली",
      english: "Kailali",
    });
    expect(depPatches.municipality?.badge).toBe("Kailali");
    expect(depPatches.municipality?.nepali).toBeUndefined();
    expect(depPatches.birthMunicipality?.badge).toBe("Kailali");
    expect(depPatches.birthMunicipality?.nepali).toBeUndefined();

    const afterKailali = applyFieldNormalization(fields, "district", "कैलाली");
    expect(afterKailali.find((f) => f.key === "municipality")?.badge).toBe("Kailali");
    expect(afterKailali.find((f) => f.key === "birthMunicipality")?.badge).toBe("Kailali");

    // Setting birthDistrict to Lalitpur re-disambiguates birthMunicipality only
    const afterBirthLalitpur = applyFieldNormalization(afterKailali, "birthDistrict", "ललितपुर");
    expect(afterBirthLalitpur.find((f) => f.key === "birthMunicipality")?.badge).toBe("Lalitpur");
    expect(afterBirthLalitpur.find((f) => f.key === "municipality")?.badge).toBe("Kailali");

    // With birthDistrict populated, changing district does NOT touch birthMunicipality
    const depWithBirthDist = getDependentFieldPatches(afterBirthLalitpur, "district", {
      nepali: "काठमाडौं",
      english: "Kathmandu",
    });
    expect(depWithBirthDist.birthMunicipality).toBeUndefined();

    // Clearing birthDistrict falls back to permanent district (Kailali)
    const afterClearBirthDist = applyFieldNormalization(afterBirthLalitpur, "birthDistrict", "");
    expect(afterClearBirthDist.find((f) => f.key === "birthMunicipality")?.badge).toBe("Kailali");
  });

  it("skips empty dependent fields and re-normalizes non-empty office/issuingOffice fields", () => {
    const sample = getDemoSample("lalpurja");
    const fields = sample.fields.map((f) => {
      if (f.key === "municipality") return { ...f, nepali: "", english: "" };
      if (f.key === "area") return { ...f, nepali: "", english: "" };
      if (f.key === "office") return { ...f, nepali: "आन्तरिक राजस्व कार्यालय, गोदावरी", english: "" };
      return f;
    });

    const depPatches = getDependentFieldPatches(fields, "district", {
      nepali: "कैलाली",
      english: "Kailali",
    });
    expect(depPatches.municipality).toBeUndefined();
    expect(depPatches.area).toBeUndefined();
    expect(depPatches.office?.english).toBe("Inland Revenue Office, Godawari Municipality");
    expect(depPatches.office?.nepali).toBeUndefined();
  });

  it("preserves and converts all parcels on multi-parcel Terai, Hill, and comma-formatted metric edits", () => {
    // 2-parcel Jhapa Terai (both semicolon- and comma-delimited)
    const jhapaSemi = normalizeFieldValue("area", "०-१०-५; ०-५-०", { district: "Jhapa" }).patch;
    expect(jhapaSemi.english).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft)); 0-5-0 (1693.15 sq. m (18224.9 sq. ft))"
    );
    expect(jhapaSemi.badge).toBe("Area Converted");

    const jhapaComma = normalizeFieldValue("area", "०-१०-५, ०-५-०", { district: "Jhapa" }).patch;
    expect(jhapaComma.english).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft)); 0-5-0 (1693.15 sq. m (18224.9 sq. ft))"
    );
    expect(jhapaComma.badge).toBe("Area Converted");

    // 2-parcel Kathmandu Hill
    const ktmHill = normalizeFieldValue("area", "0-4-2-0, 0-2-1-0", { district: "Kathmandu" }).patch;
    expect(ktmHill.english).toBe(
      "0-4-2-0 (143.10 sq. m (1540.3 sq. ft)); 0-2-1-0 (71.55 sq. m (770.2 sq. ft))"
    );
    expect(ktmHill.badge).toBe("Area Converted");

    // District change via getDependentFieldPatches recalculates both parcels with Terai math
    const sample = getDemoSample("lalpurja");
    let fields = applyFieldNormalization(sample.fields, "district", "काठमाडौं");
    fields = applyFieldNormalization(fields, "area", "०-१०-५; ०-५-०");
    const depToJhapa = getDependentFieldPatches(fields, "district", {
      nepali: "झापा",
      english: "Jhapa",
    });
    expect(depToJhapa.area?.english).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft)); 0-5-0 (1693.15 sq. m (18224.9 sq. ft))"
    );
    expect(depToJhapa.area?.badge).toBe("Area Converted");

    // Comma-delimited multi-parcel field also recalculates cleanly on district change
    const commaFields = applyFieldNormalization(fields, "area", "०-१०-५, ०-५-०");
    const depCommaToJhapa = getDependentFieldPatches(commaFields, "district", {
      nepali: "झापा",
      english: "Jhapa",
    });
    expect(depCommaToJhapa.area?.english).toBe(
      "0-10-5 (3470.95 sq. m (37361.0 sq. ft)); 0-5-0 (1693.15 sq. m (18224.9 sq. ft))"
    );

    // Multi-parcel metric with thousands commas survives district edits without digit loss
    const metricFields = applyFieldNormalization(fields, "area", "१,२५०.५० वर्ग मिटर; ५०० वर्ग मिटर");
    expect(metricFields.find((f) => f.key === "area")?.english).toBe(
      "1250.50 sq. m (13460.3 sq. ft); 500.00 sq. m (5381.9 sq. ft)"
    );
    const depMetric = getDependentFieldPatches(metricFields, "district", {
      nepali: "झापा",
      english: "Jhapa",
    });
    expect(depMetric.area?.english).toBe(
      "1250.50 sq. m (13460.3 sq. ft); 500.00 sq. m (5381.9 sq. ft)"
    );
  });
});
