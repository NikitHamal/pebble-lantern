import { describe, expect, it } from "vitest";
import { getDemoSample } from "../docParsers";
import {
  applyFieldNormalization,
  getDistrictContextForField,
  normalizeFieldValue,
  toCleanEnglish,
} from "../fieldNormalizer";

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
});
