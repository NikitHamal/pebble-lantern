import React, { useRef } from "react";
import { RotateCcw } from "lucide-react";
import type { ExtractedField } from "../lib/docParsers";
import { NEPAL_DISTRICTS } from "../lib/nepaliGazetteer";
import {
  getDependentFieldPatches,
  getDistrictContextForField,
  normalizeFieldValue,
} from "../lib/fieldNormalizer";

interface FieldEditorProps {
  fields: ExtractedField[];
  onChangeField: (key: string, patch: Partial<ExtractedField>) => void;
}

export type NepaliEditMode = "live" | "commit" | "revert";

export interface FieldUpdateEntry {
  key: string;
  patch: Partial<ExtractedField>;
}

/**
 * Computes the field updates to dispatch for a Nepali input edit, commit (blur/Enter), or revert.
 * - "live": keeps raw `val` in `nepali` (preserving trailing spaces and partial prefixes) while
 *   updating live `english`, `badge`, `derivedPatches`, and dependent district fields.
 * - "commit": applies canonical trimmed/snapped `patch.nepali` and `patch.snapped` once editing ends.
 * - "revert": restores raw OCR text with `snapped: false` and updates derived/dependent fields.
 */
export function buildNepaliEditUpdates(
  fields: readonly ExtractedField[],
  field: ExtractedField,
  val: string,
  mode: NepaliEditMode
): FieldUpdateEntry[] {
  const initialRawOcr = field.initialRawOcr ?? field.rawOcr ?? field.nepali;
  const ctx = getDistrictContextForField(fields, field.key);
  const { patch, derivedPatches } = normalizeFieldValue(field.key, val, ctx);
  const updates: FieldUpdateEntry[] = [];

  if (mode === "commit") {
    const primaryChanged =
      patch.nepali !== field.nepali ||
      patch.english !== field.english ||
      patch.snapped !== Boolean(field.snapped) ||
      patch.badge !== field.badge;
    if (primaryChanged) {
      updates.push({
        key: field.key,
        patch: { ...patch, userEdited: true, ...(initialRawOcr ? { initialRawOcr } : {}) },
      });
    }
  } else {
    updates.push({
      key: field.key,
      patch: {
        ...patch,
        nepali: val,
        snapped: false,
        userEdited: true,
        ...(initialRawOcr ? { initialRawOcr } : {}),
      },
    });
  }

  if (derivedPatches) {
    for (const [derivedKey, derivedPatch] of Object.entries(derivedPatches)) {
      updates.push({ key: derivedKey, patch: derivedPatch });
    }
  }

  const dependentPatches = getDependentFieldPatches(fields, field.key, patch);
  for (const [depKey, depPatch] of Object.entries(dependentPatches)) {
    updates.push({ key: depKey, patch: depPatch });
  }

  return updates;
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
  const dirtyFieldsRef = useRef<Set<string>>(new Set());

  const dispatchUpdates = (updates: FieldUpdateEntry[]) => {
    for (const update of updates) {
      onChangeField(update.key, update.patch);
    }
  };

  const handleNepaliEdit = (f: ExtractedField, val: string, isRevert = false) => {
    if (isRevert) {
      dirtyFieldsRef.current.delete(f.key);
    } else {
      dirtyFieldsRef.current.add(f.key);
    }
    dispatchUpdates(buildNepaliEditUpdates(fields, f, val, isRevert ? "revert" : "live"));
  };

  const handleNepaliCommit = (f: ExtractedField) => {
    if (!dirtyFieldsRef.current.has(f.key)) return;
    dirtyFieldsRef.current.delete(f.key);
    dispatchUpdates(buildNepaliEditUpdates(fields, f, f.nepali, "commit"));
  };

  const handleEnglishEdit = (f: ExtractedField, val: string) => {
    onChangeField(f.key, { english: val });
    const dependentPatches = getDependentFieldPatches(fields, f.key, {
      nepali: f.nepali,
      english: val,
    });
    for (const [depKey, depPatch] of Object.entries(dependentPatches)) {
      onChangeField(depKey, depPatch);
    }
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
                        onMouseDown={() => dirtyFieldsRef.current.delete(f.key)}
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
                      onBlur={() => handleNepaliCommit(f)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          handleNepaliCommit(f);
                        }
                      }}
                      placeholder={f.labelNe}
                      className="col-span-4 font-ne px-2 py-1 rounded-lg bg-white border border-[#DED7CC] text-xs text-[#191C20] focus:outline-none focus:border-[#1B365D]"
                    />
                  ) : (
                    <div className="col-span-4" />
                  )}

                  <input
                    type="text"
                    value={f.english}
                    onChange={(e) => handleEnglishEdit(f, e.target.value)}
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
