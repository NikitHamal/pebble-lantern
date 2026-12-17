import React, { useMemo, useState } from "react";
import { ArrowRight, CheckCircle2, RotateCcw, Search, ShieldCheck, Sparkles } from "lucide-react";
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
  onOpenStudio?: () => void;
}

const GROUP_META: Record<ExtractedField["group"], { title: string; accent: string }> = {
  identity: { title: "Holder & Identity", accent: "bg-[#1B365D]" },
  address: { title: "Birth Place & Permanent Address", accent: "bg-[#C4492D]" },
  family: { title: "Family & Lineage", accent: "bg-[#146C43]" },
  property: { title: "Land & Parcel Record", accent: "bg-[#7A4E1D]" },
  financial: { title: "Valuation & Tax Summary", accent: "bg-[#146C43]" },
  office: { title: "Issuing Authority & Officer", accent: "bg-[#515D76]" },
};

export const FieldEditor: React.FC<FieldEditorProps> = ({
  fields,
  snappedCount,
  avgConfidence,
  onChangeField,
  onOpenStudio,
}) => {
  const [query, setQuery] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);

  const filledCount = useMemo(
    () => fields.filter((f) => f.english.trim().length > 0).length,
    [fields]
  );
  const pct = fields.length ? Math.round((filledCount / fields.length) * 100) : 0;

  const visibleFields = useMemo(() => {
    const q = query.trim().toLowerCase();
    return fields.filter((f) => {
      if (onlyMissing && f.english.trim().length > 0) return false;
      if (!q) return true;
      return (
        f.label.toLowerCase().includes(q) ||
        f.labelNe.toLowerCase().includes(q) ||
        f.english.toLowerCase().includes(q) ||
        f.nepali.toLowerCase().includes(q)
      );
    });
  }, [fields, query, onlyMissing]);

  const groups = useMemo(
    () => Array.from(new Set(visibleFields.map((f) => f.group))),
    [visibleFields]
  );

  const handleNepaliEdit = (f: ExtractedField, val: string) => {
    const patch: Partial<ExtractedField> = { nepali: val, snapped: false };
    if (f.key === "district" || f.key === "birthDistrict") {
      const s = snapDistrict(val);
      patch.english = s.english;
      patch.badge = s.meta;
    } else if (f.key === "municipality" || f.key === "birthMunicipality") {
      const s = snapMunicipality(val);
      patch.english = s.english;
    } else if (
      ["fullName", "fatherName", "motherName", "spouseName", "issuingOfficer", "ownerName", "taxpayerName", "applicantName"].includes(f.key)
    ) {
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
    } else if (
      ["citizenshipNo", "fatherCitizenshipNo", "wardNo", "birthWardNo", "sheetNo", "kittaNo", "receiptNo", "fiscalYear", "refNo", "dispatchNo", "panNo"].includes(f.key)
    ) {
      patch.english = neDigitsToAscii(val);
    } else {
      patch.english = transliterateDeva(val);
    }
    onChangeField(f.key, patch);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-10">
      <datalist id="nepal-districts-list">
        {NEPAL_DISTRICTS.map((d) => (
          <option key={d.ne} value={d.ne}>
            {d.en} ({d.province})
          </option>
        ))}
      </datalist>

      {/* Expressive Summary & Filter Header Card */}
      <div className="rounded-[32px] bg-[#F6F2EA] border border-[#E7E0D4] p-5 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="h-12 w-12 rounded-[20px] bg-[#D1F4E0] text-[#146C43] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-[#1B365D]">
                Structured Field Review
              </h2>
              <p className="text-xs sm:text-sm text-[#5A606D]">
                Live Nepali Gazetteer snapping · 77 Districts · Castes · B.S. → A.D.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E4DDD0] text-xs font-semibold text-[#1B365D]">
              {filledCount}/{fields.length} filled ({pct}%)
            </span>
            {snappedCount > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#D1F4E0] text-[#0B5330] text-xs font-semibold">
                <Sparkles className="w-3.5 h-3.5" />
                {snappedCount} auto-snapped
              </span>
            )}
            {avgConfidence > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#D6E3FF] text-[#071E3F] text-xs font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {avgConfidence}% OCR
              </span>
            )}
          </div>
        </div>

        {/* Completion Bar */}
        <div className="h-2 w-full rounded-full bg-[#E8E1D5] overflow-hidden">
          <div
            className="h-full rounded-full bg-[#1B365D] transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Search + Filter + Studio CTA */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#737885] absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search any field, Nepali text, or English value…"
              className="w-full pl-11 pr-4 py-2.5 rounded-full bg-white border border-[#DED6C8] text-sm text-[#191C20] placeholder:text-[#8A8F9B] focus:outline-none focus:border-[#1B365D]"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOnlyMissing((v) => !v)}
              className={`m3-spring px-4 py-2.5 rounded-full text-xs font-semibold cursor-pointer ${
                onlyMissing
                  ? "bg-[#FFDAD1] text-[#3B0902]"
                  : "bg-white border border-[#DED6C8] text-[#454A54] hover:bg-[#EFEAE0]"
              }`}
            >
              {onlyMissing ? "Showing Empty Only" : "Filter Empty"}
            </button>
            {onOpenStudio && (
              <button
                type="button"
                onClick={onOpenStudio}
                className="m3-spring inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[#1B365D] text-white text-xs sm:text-sm font-semibold hover:bg-[#142847] shadow-sm cursor-pointer"
              >
                <span>Open Studio</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Grouped Spacious M3X Field Sections */}
      {groups.map((grp) => {
        const gMeta = GROUP_META[grp];
        const grpFields = visibleFields.filter((f) => f.group === grp);
        return (
          <section
            key={grp}
            className="rounded-[32px] bg-white border border-[#E7E0D4] shadow-[0_2px_18px_rgba(27,54,93,0.04)] p-5 sm:p-7 space-y-5"
          >
            <div className="flex items-center gap-2.5">
              <span className={`h-2.5 w-2.5 rounded-full ${gMeta.accent}`} />
              <h3 className="text-sm font-bold uppercase tracking-wider text-[#4E5563]">
                {gMeta.title}
              </h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {grpFields.map((f) => (
                <div
                  key={f.key}
                  className="m3-spring rounded-[24px] bg-[#FAF7F2] border border-[#EAE3D7] p-4 space-y-3 focus-within:border-[#1B365D] focus-within:bg-white focus-within:shadow-md"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[#1B365D]">{f.label}</div>
                      <div className="font-ne text-xs text-[#727782]">{f.labelNe}</div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {f.badge && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#D6E3FF] text-[#071E3F] text-[11px] font-semibold">
                          {f.badge}
                        </span>
                      )}
                      {f.snapped && f.rawOcr && (
                        <button
                          type="button"
                          onClick={() => handleNepaliEdit(f, f.rawOcr || "")}
                          title={`Auto-corrected from "${f.rawOcr}". Click to revert.`}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#D1F4E0] text-[#0B5330] text-[11px] font-semibold hover:bg-[#BBEAD0] cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>Snapped</span>
                          <RotateCcw className="w-3 h-3 ml-0.5 opacity-70" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {f.key !== "amountWords" && (
                      <div>
                        <label className="block text-[11px] font-medium text-[#6C717D] mb-1">
                          Nepali (Devanagari)
                        </label>
                        <input
                          type="text"
                          list={f.key === "district" || f.key === "birthDistrict" ? "nepal-districts-list" : undefined}
                          value={f.nepali}
                          onChange={(e) => handleNepaliEdit(f, e.target.value)}
                          placeholder={f.labelNe}
                          className="font-ne w-full px-3.5 py-2.5 rounded-2xl bg-white border border-[#E2DACD] text-sm text-[#191C20] focus:outline-none focus:border-[#1B365D]"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-[11px] font-medium text-[#6C717D] mb-1">
                        Official English Translation
                      </label>
                      <input
                        type="text"
                        value={f.english}
                        onChange={(e) => onChangeField(f.key, { english: e.target.value })}
                        placeholder={f.label}
                        className="w-full px-3.5 py-2.5 rounded-2xl bg-white border border-[#E2DACD] text-sm font-semibold text-[#1B365D] focus:outline-none focus:border-[#1B365D]"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
};
