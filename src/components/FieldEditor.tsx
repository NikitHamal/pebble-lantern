import React, { useRef } from "react";
import { RotateCcw } from "lucide-react";
import type { ExtractedField } from "../lib/docMeta";
import { NEPAL_DISTRICTS } from "../lib/nepalDistricts";

type FieldNormalizerModule = typeof import("../lib/fieldNormalizer");
let cachedFieldNormalizer: FieldNormalizerModule | null = null;
let fieldNormalizerPromise: Promise<FieldNormalizerModule> | null = null;

function loadFieldNormalizer(): Promise<FieldNormalizerModule> {
  if (cachedFieldNormalizer) return Promise.resolve(cachedFieldNormalizer);
  if (!fieldNormalizerPromise) {
    fieldNormalizerPromise = import("../lib/fieldNormalizer").then((mod) => {
      cachedFieldNormalizer = mod;
      return mod;
    });
  }
  return fieldNormalizerPromise;
}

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

export const FieldEditor: React.FC<FieldEditorProps> = ({ fields, onChangeField }) => {
  const groups = Array.from(new Set(fields.map((f) => f.group)));
  const editSeqRef = useRef<Map<string, number>>(new Map());

  const applyNormalized = (
    mod: FieldNormalizerModule,
    f: ExtractedField,
    val: string,
    isRevert: boolean,
    initialRawOcr: string
  ) => {
    const ctx = mod.getDistrictContextForField(fields, f.key);
    const { patch, derivedPatches } = mod.normalizeFieldValue(f.key, val, ctx);
    onChangeField(
      f.key,
      isRevert
        ? { ...patch, nepali: val, snapped: false, userEdited: true, ...(initialRawOcr ? { initialRawOcr } : {}) }
        : { ...patch, userEdited: true, ...(initialRawOcr ? { initialRawOcr } : {}) }
    );
    if (derivedPatches) {
      for (const [derivedKey, derivedPatch] of Object.entries(derivedPatches)) {
        onChangeField(derivedKey, derivedPatch);
      }
    }
  };

  const handleNepaliEdit = (f: ExtractedField, val: string, isRevert = false) => {
    const initialRawOcr = f.initialRawOcr ?? f.rawOcr ?? f.nepali;
    const nextSeq = (editSeqRef.current.get(f.key) ?? 0) + 1;
    editSeqRef.current.set(f.key, nextSeq);

    if (cachedFieldNormalizer) {
      applyNormalized(cachedFieldNormalizer, f, val, isRevert, initialRawOcr);
      return;
    }

    // Apply raw value synchronously so controlled input stays responsive while the normalizer chunk loads.
    onChangeField(f.key, {
      nepali: val,
      ...(isRevert ? { snapped: false } : {}),
      userEdited: true,
      ...(initialRawOcr ? { initialRawOcr } : {}),
    });

    void loadFieldNormalizer().then((mod) => {
      if (editSeqRef.current.get(f.key) !== nextSeq) return;
      applyNormalized(mod, f, val, isRevert, initialRawOcr);
    });
  };

  return (
    <div className="px-3 py-2.5 space-y-3">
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
                        onClick={() => handleNepaliEdit(f, f.rawOcr || "", true)}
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
