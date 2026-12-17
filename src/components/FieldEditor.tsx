import React from "react";
import { CheckCircle2, RotateCcw, ShieldCheck, Sparkles } from "lucide-react";
import type { ExtractedField } from "../lib/docParsers";
import {
  bsToAd,
  convertNepalArea,
  neDigitsToAscii,
  NEPAL_DISTRICTS,
  nprToWords,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  transliterateDeva,
} from "../lib/nepaliGazetteer";

interface FieldEditorProps {
  fields: ExtractedField[];
  snappedCount: number;
  avgConfidence: number;
  onChangeField: (key: string, patch: Partial<ExtractedField>) => void;
}

const GROUP_LABELS: Record<ExtractedField["group"], string> = {
  identity: "Holder & Identity",
  address: "Jurisdiction & Address",
  family: "Family Details",
  property: "Land & Parcel Record",
  financial: "Valuation & Tax Summary",
  office: "Issuing Authority",
};

export const FieldEditor: React.FC<FieldEditorProps> = ({
  fields,
  snappedCount,
  avgConfidence,
  onChangeField,
}) => {
  const groups = Array.from(new Set(fields.map((f) => f.group)));

  const handleNepaliEdit = (f: ExtractedField, val: string) => {
    const patch: Partial<ExtractedField> = { nepali: val, snapped: false };
    if (f.key === "district") {
      const s = snapDistrict(val);
      patch.english = s.english;
      patch.badge = s.meta;
    } else if (f.key === "municipality") {
      const s = snapMunicipality(val);
      patch.english = s.english;
    } else if (["fullName", "fatherName", "motherName", "spouseName", "ownerName", "taxpayerName", "applicantName"].includes(f.key)) {
      const s = snapPersonName(val);
      patch.english = s.english;
    } else if (["dateOfBirth", "issueDate", "paymentDate"].includes(f.key)) {
      const ad = bsToAd(val);
      patch.english = ad ? `${neDigitsToAscii(val)} B.S. (${ad})` : neDigitsToAscii(val);
      patch.badge = ad ? "B.S. → A.D." : undefined;
    } else if (f.key === "area") {
      const conv = convertNepalArea(val);
      patch.english = conv ? `${neDigitsToAscii(val)} (${conv})` : neDigitsToAscii(val);
      patch.badge = conv ? "Area Converted" : undefined;
    } else if (f.key === "totalPaid") {
      patch.english = val ? `NPR ${neDigitsToAscii(val)}` : "";
      const w = nprToWords(val);
      if (w) onChangeField("amountWords", { english: w, badge: "Auto-Words" });
    } else if (["citizenshipNo", "wardNo", "sheetNo", "kittaNo", "receiptNo", "fiscalYear", "refNo", "dispatchNo", "panNo"].includes(f.key)) {
      patch.english = neDigitsToAscii(val);
    } else {
      patch.english = transliterateDeva(val);
    }
    onChangeField(f.key, patch);
  };

  return (
    <div className="flex flex-col h-full bg-white rounded-[28px] border border-[#E6DFD3] shadow-[0_2px_16px_rgba(29,53,87,0.05)] overflow-hidden">
      {/* Header */}
      <div className="px-5 py-3.5 bg-[#F4F0E8]/70 border-b border-[#EAE3D7] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#D5F3E3] text-[#177245]">
            <ShieldCheck className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-[#1D3557] leading-tight">Verified Fields</h2>
            <p className="text-[11px] text-[#666A73] leading-tight">
              Nepali Gazetteer (77 Districts · 150+ Castes · B.S.→A.D.)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {snappedCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#D5F3E3] text-[#0C5132] text-[11px] font-semibold">
              <Sparkles className="w-3 h-3" />
              {snappedCount} auto-fixed
            </span>
          )}
          {avgConfidence > 0 && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#D8E4F8] text-[#0D213F] text-[11px] font-semibold">
              <CheckCircle2 className="w-3 h-3" />
              {avgConfidence}% OCR
            </span>
          )}
        </div>
      </div>

      {/* Scrollable Fields */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        <datalist id="nepal-districts-list">
          {NEPAL_DISTRICTS.map((d) => (
            <option key={d.ne} value={d.ne}>
              {d.en} ({d.province})
            </option>
          ))}
        </datalist>

        {groups.map((grp) => (
          <div key={grp} className="space-y-2.5">
            <div className="flex items-center gap-2 px-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[#C84B31]" />
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#666B75]">
                {GROUP_LABELS[grp]}
              </h3>
            </div>

            <div className="space-y-2.5">
              {fields
                .filter((f) => f.group === grp)
                .map((f) => (
                  <div
                    key={f.key}
                    className="m3-spring rounded-[20px] bg-[#FAF8F4] border border-[#EAE3D7] p-3 focus-within:border-[#1D3557] focus-within:bg-white focus-within:shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 mb-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-[#1D3557]">{f.label}</span>
                        <span className="font-ne text-[11px] text-[#7A7E87]">({f.labelNe})</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {f.badge && (
                          <span className="px-2 py-0.5 rounded-full bg-[#D8E4F8] text-[#0D213F] text-[10px] font-semibold">
                            {f.badge}
                          </span>
                        )}
                        {f.snapped && f.rawOcr && (
                          <button
                            type="button"
                            onClick={() => handleNepaliEdit(f, f.rawOcr || "")}
                            title={`Auto-corrected from "${f.rawOcr}". Click to revert.`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#D5F3E3] text-[#0C5132] text-[10px] font-semibold hover:bg-[#BDEBD2] cursor-pointer"
                          >
                            <Sparkles className="w-2.5 h-2.5" />
                            <span>Snapped</span>
                            <RotateCcw className="w-2.5 h-2.5 ml-0.5 opacity-70" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {f.key !== "amountWords" && (
                        <div>
                          <label className="block text-[10px] font-medium text-[#7A7E87] mb-0.5">
                            Nepali (Devanagari)
                          </label>
                          <input
                            type="text"
                            list={f.key === "district" ? "nepal-districts-list" : undefined}
                            value={f.nepali}
                            onChange={(e) => handleNepaliEdit(f, e.target.value)}
                            placeholder={f.labelNe}
                            className="font-ne w-full px-3 py-1.5 rounded-xl bg-white border border-[#E2DACD] text-xs text-[#1A1C1E] focus:outline-none focus:border-[#1D3557]"
                          />
                        </div>
                      )}
                      <div className={f.key === "amountWords" ? "sm:col-span-2" : ""}>
                        <label className="block text-[10px] font-medium text-[#7A7E87] mb-0.5">
                          Official English Translation
                        </label>
                        <input
                          type="text"
                          value={f.english}
                          onChange={(e) => onChangeField(f.key, { english: e.target.value })}
                          placeholder={f.label}
                          className="w-full px-3 py-1.5 rounded-xl bg-white border border-[#E2DACD] text-xs font-medium text-[#1D3557] focus:outline-none focus:border-[#1D3557]"
                        />
                      </div>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
