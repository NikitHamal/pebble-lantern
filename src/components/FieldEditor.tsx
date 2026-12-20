import React from "react";
import { RotateCcw } from "lucide-react";
import type { ExtractedField } from "../lib/docParsers";
import {
  bsToAd,
  convertNepalArea,
  neDigitsToAscii,
  NEPAL_DISTRICTS,
  nprToWords,
  parseBsDate,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  transliterateDeva,
} from "../lib/nepaliGazetteer";

interface FieldEditorProps {
  fields: ExtractedField[];
  onChangeField: (key: string, patch: Partial<ExtractedField>) => void;
}

const GROUP_LABELS: Record<ExtractedField["group"], string> = {
  identity: "Identity",
  address: "Address",
  family: "Family",
  property: "Property",
  financial: "Tax & Valuation",
  office: "Authority",
};

function toCleanEnglish(val: string): string {
  const ascii = neDigitsToAscii(val)
    .replace(/उ\.?\s*म\.?\s*न\.?\s*पा\.?/g, "Sub-Metropolitan")
    .replace(/म\.?\s*न\.?\s*पा\.?/g, "Metropolitan")
    .replace(/न\.?\s*पा\.?/g, "Municipality")
    .replace(/गा\.?\s*[बव]ि\.?\s*स\.?/g, "V.D.C.")
    .replace(/गा\.?\s*पा\.?/g, "Rural Municipality")
    .replace(/[बव]डा\s*नं?\.?/g, "Ward No.")
    .replace(/जिल्ला/g, "District");
  return /[\u0900-\u097F]/.test(ascii) ? transliterateDeva(ascii) : ascii;
}

export const FieldEditor: React.FC<FieldEditorProps> = ({ fields, onChangeField }) => {
  const groups = Array.from(new Set(fields.map((f) => f.group)));

  const handleNepaliEdit = (f: ExtractedField, val: string) => {
    const initialRawOcr = f.initialRawOcr ?? f.rawOcr ?? f.nepali;
    const patch: Partial<ExtractedField> = {
      nepali: val,
      snapped: false,
      userEdited: true,
      ...(initialRawOcr ? { initialRawOcr } : {}),
    };
    if (f.key === "district" || f.key === "birthDistrict") {
      const s = snapDistrict(val);
      patch.english = s.english || toCleanEnglish(val);
      patch.badge = s.meta;
    } else if (f.key === "municipality" || f.key === "birthMunicipality") {
      const distKey = f.key === "birthMunicipality" ? "birthDistrict" : "district";
      const distField = fields.find((x) => x.key === distKey);
      const s = snapMunicipality(val, distField?.english || distField?.nepali);
      patch.english = s.english || toCleanEnglish(val);
    } else if (
      ["fullName", "fatherName", "motherName", "spouseName", "issuingOfficer", "ownerName", "taxpayerName", "applicantName"].includes(f.key)
    ) {
      const s = snapPersonName(val);
      patch.english = s.english || toCleanEnglish(val);
    } else if (["dateOfBirth", "issueDate", "paymentDate"].includes(f.key)) {
      const parsed = parseBsDate(val);
      const ad = parsed ? bsToAd(val) : "";
      patch.english = parsed && ad
        ? `${parsed.formatted} (${ad})`
        : parsed
        ? parsed.formatted
        : toCleanEnglish(val);
      patch.badge = ad ? "B.S. → A.D." : undefined;
    } else if (f.key === "area") {
      const distField = fields.find((x) => x.key === "district");
      const conv = convertNepalArea(val, distField ? { district: distField.english || distField.nepali } : undefined);
      patch.english = conv ? `${neDigitsToAscii(val)} (${conv})` : toCleanEnglish(val);
    } else if (f.key === "totalPaid") {
      patch.english = val ? `NPR ${neDigitsToAscii(val)}` : "";
      const w = nprToWords(val);
      if (w) onChangeField("amountWords", { english: w });
    } else if (
      ["citizenshipNo", "fatherCitizenshipNo", "wardNo", "birthWardNo", "sheetNo", "kittaNo", "receiptNo", "fiscalYear", "refNo", "dispatchNo", "panNo"].includes(f.key)
    ) {
      patch.english = neDigitsToAscii(val);
    } else {
      patch.english = toCleanEnglish(val);
    }
    onChangeField(f.key, patch);
  };

  return (
    <div className="h-full overflow-y-auto px-3 py-2.5 space-y-3">
      <datalist id="nepal-districts-list">
        {NEPAL_DISTRICTS.map((d) => (
          <option key={d.ne} value={d.ne}>
            {d.en}
          </option>
        ))}
      </datalist>

      {/* Column Headers */}
      <div className="grid grid-cols-12 gap-2 px-2 text-[11px] font-semibold uppercase tracking-wide text-[#6A707C]">
        <div className="col-span-4">Field</div>
        <div className="col-span-4">Nepali</div>
        <div className="col-span-4">English</div>
      </div>

      {groups.map((grp) => (
        <div key={grp} className="space-y-1">
          <div className="px-2 pt-1 text-[10px] font-bold uppercase tracking-wider text-[#B84228]">
            {GROUP_LABELS[grp]}
          </div>

          <div className="rounded-2xl bg-[#F3EFE8] border border-[#E2DBD0] divide-y divide-[#E5DFD5] overflow-hidden">
            {fields
              .filter((f) => f.group === grp)
              .map((f) => (
                <div
                  key={f.key}
                  className="grid grid-cols-12 gap-2 items-center px-2.5 py-1.5 bg-[#FAF8F5] hover:bg-white m3-flat"
                >
                  <div className="col-span-4 min-w-0 flex items-center gap-1">
                    <span className="text-xs font-medium text-[#1B365D] truncate" title={f.label}>
                      {f.label}
                    </span>
                    {f.badge && /mismatch/i.test(f.badge) && (
                      <span
                        title="Converted B.S. date differs from printed English A.D. date"
                        className="shrink-0 px-1.5 py-0.5 rounded-full bg-[#FDE8E8] border border-[#F5B5B5] text-[10px] font-semibold text-[#9B1C1C]"
                      >
                        {f.badge}
                      </span>
                    )}
                    {f.snapped && f.rawOcr && (
                      <button
                        type="button"
                        onClick={() => handleNepaliEdit(f, f.rawOcr || "")}
                        title={`Revert auto-fix (${f.rawOcr})`}
                        className="shrink-0 p-0.5 rounded text-[#146C43] hover:bg-[#DCE5F2] cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {f.key !== "amountWords" ? (
                    <input
                      type="text"
                      list={f.key === "district" || f.key === "birthDistrict" ? "nepal-districts-list" : undefined}
                      value={f.nepali}
                      onChange={(e) => handleNepaliEdit(f, e.target.value)}
                      placeholder={f.labelNe}
                      className="col-span-4 font-ne px-2 py-1 rounded-lg bg-white border border-[#DED7CC] text-xs text-[#191C20] focus:outline-none focus:border-[#1B365D]"
                    />
                  ) : (
                    <div className="col-span-4" />
                  )}

                  <input
                    type="text"
                    value={f.english}
                    onChange={(e) => onChangeField(f.key, { english: e.target.value })}
                    placeholder={f.label}
                    className="col-span-4 px-2 py-1 rounded-lg bg-white border border-[#DED7CC] text-xs font-medium text-[#1B365D] focus:outline-none focus:border-[#1B365D]"
                  />
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
};
