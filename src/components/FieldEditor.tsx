import React, { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import type { ExtractedField } from "../lib/docMeta";
import { findConfirmedOtherPage, findDoubts } from "../lib/fieldDoubts";
import type { CertificatePageInput } from "../lib/fieldMerge";
import { Button } from "./ui";
import type { DistrictEntry } from "../lib/nepalDistricts";
import type { FieldUpdateEntry, NepaliEditMode } from "../lib/fieldNormalizer";
export type { FieldUpdateEntry, NepaliEditMode } from "../lib/fieldNormalizer";

type FieldNormalizerModule = typeof import("../lib/fieldNormalizer");
let cachedFieldNormalizer: FieldNormalizerModule | null = null;
let fieldNormalizerPromise: Promise<FieldNormalizerModule> | null = null;
let cachedDistricts: readonly DistrictEntry[] | null = null;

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
  /** The page these fields are from, and every page of the document read so far. */
  page: number;
  pages: readonly CertificatePageInput[];
  pageCount: number;
  /** A field to go to when the list opens. Cleared once used. */
  startKeyRef: React.RefObject<string | null>;
  onChangeField: (key: string, patch: Partial<ExtractedField>) => void;
  onFocusField: (key: string) => void;
  /** Uses one page's reading of a field for the whole document. */
  onConfirmField: (key: string, page: number) => void;
}

const ROW_GRID = "grid grid-cols-2 gap-x-2 @xl:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,1fr)]";

/** Names and offices can be longer than a button. */
const CHOICE = "h-auto! min-h-9 max-w-full shrink! py-1 text-left whitespace-normal!";

const GROUP_LABELS: Record<ExtractedField["group"], string> = {
  identity: "Identity",
  address: "Address",
  family: "Family",
  property: "Property",
  financial: "Tax",
  office: "Authority",
};

export const FieldEditor: React.FC<FieldEditorProps> = ({
  fields,
  page,
  pages,
  pageCount,
  startKeyRef,
  onChangeField,
  onFocusField,
  onConfirmField,
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const doubts = useMemo(
    () => findDoubts(fields, pages, pages.length >= pageCount),
    [fields, pages, pageCount]
  );
  useEffect(() => {
    const key = startKeyRef.current;
    startKeyRef.current = null;
    if (key) rootRef.current?.querySelector<HTMLElement>(`[data-field="${key}"] :is(input, textarea)`)?.focus();
  }, [startKeyRef]);
  const groups = Array.from(new Set(fields.map((f) => f.group)));
  const editSeqRef = useRef<Map<string, number>>(new Map());
  const dirtyFieldsRef = useRef<Set<string>>(new Set());
  const [districts, setDistricts] = useState<readonly DistrictEntry[]>(() => cachedDistricts ?? []);

  const ensureDistrictsLoaded = () => {
    if (cachedDistricts) {
      if (districts.length === 0) setDistricts(cachedDistricts);
      return;
    }
    void import("../lib/nepalDistricts").then((mod) => {
      cachedDistricts = mod.NEPAL_DISTRICTS;
      setDistricts(mod.NEPAL_DISTRICTS);
    });
  };

  const dispatchUpdates = (updates: FieldUpdateEntry[]) => {
    for (const update of updates) {
      onChangeField(update.key, update.patch);
    }
  };

  const runWithNormalizer = (key: string, fn: (mod: FieldNormalizerModule) => void) => {
    const nextSeq = (editSeqRef.current.get(key) ?? 0) + 1;
    editSeqRef.current.set(key, nextSeq);
    if (cachedFieldNormalizer) {
      fn(cachedFieldNormalizer);
      return;
    }
    void loadFieldNormalizer().then((mod) => {
      if (editSeqRef.current.get(key) !== nextSeq) return;
      fn(mod);
    });
  };

  const handleNepaliEdit = (f: ExtractedField, val: string, isRevert = false) => {
    if (isRevert) {
      dirtyFieldsRef.current.delete(f.key);
    } else {
      dirtyFieldsRef.current.add(f.key);
    }

    const mode: NepaliEditMode = isRevert ? "revert" : "live";
    if (!cachedFieldNormalizer) {
      const initialRawOcr = f.initialRawOcr ?? f.rawOcr ?? f.nepali;
      // Apply raw value synchronously so controlled input stays responsive while the normalizer chunk loads.
      onChangeField(f.key, {
        nepali: val,
        snapped: false,
        userEdited: true,
        ...(initialRawOcr ? { initialRawOcr } : {}),
      });
    }

    runWithNormalizer(f.key, (mod) => {
      dispatchUpdates(mod.buildNepaliEditUpdates(fields, f, val, mode));
    });
  };

  const handleNepaliCommit = (f: ExtractedField) => {
    if (!dirtyFieldsRef.current.has(f.key)) return;
    dirtyFieldsRef.current.delete(f.key);
    runWithNormalizer(f.key, (mod) => {
      dispatchUpdates(mod.buildNepaliEditUpdates(fields, f, f.nepali, "commit"));
    });
  };

  const handleEnglishEdit = (f: ExtractedField, val: string) => {
    onChangeField(f.key, { english: val });
    if (f.key !== "district" && f.key !== "birthDistrict") return;
    runWithNormalizer(f.key, (mod) => {
      const dependentPatches = mod.getDependentFieldPatches(fields, f.key, {
        nepali: f.nepali,
        english: val,
      });
      for (const [depKey, depPatch] of Object.entries(dependentPatches)) {
        onChangeField(depKey, depPatch);
      }
    });
  };

  return (
    <div ref={rootRef} className="@container">
      <datalist id="nepal-districts-list">
        {districts.map((d) => (
          <option key={d.ne} value={d.ne}>
            {d.en}
          </option>
        ))}
      </datalist>

      <div className={`${ROW_GRID} sticky top-0 z-10 border-b border-rule bg-paper px-4 py-1.5 text-muted`}>
        <span className="hidden @xl:block" />
        <span>Nepali</span>
        <span>English</span>
      </div>

      {groups.map((group) => (
        <section key={group} className="border-b border-rule px-4 pt-3 pb-4 last:border-b-0">
          <h3 className="mb-1.5 text-base font-semibold">{GROUP_LABELS[group]}</h3>
          <div className="space-y-2.5 @xl:space-y-1.5">
            {fields
              .filter((f) => f.group === group)
              .map((f) => {
                const isDistrict = f.key === "district" || f.key === "birthDistrict";
                const doubt = doubts.get(f.key);
                const confirmedOther = doubt ? null : findConfirmedOtherPage(pages, page, f.key);
                return (
                  <div key={f.key} data-field={f.key} className={`${ROW_GRID} scroll-mt-12 gap-y-0.5`} onFocus={() => onFocusField(f.key)}>
                    <div className="col-span-2 flex min-w-0 items-center gap-1.5 @xl:col-span-1 @xl:min-h-9">
                      <span className="min-w-0 leading-tight">{f.label}</span>
                      {doubt && <span className="shrink-0 font-medium text-review">Check</span>}
                      {f.badge && /mismatch/i.test(f.badge) && (
                        <span
                          title="The converted B.S. date differs from the printed A.D. date"
                          className="shrink-0 font-medium text-danger"
                        >
                          {f.badge}
                        </span>
                      )}
                      {f.snapped && f.rawOcr && (
                        <button
                          type="button"
                          aria-label={`Restore scanned text: ${f.rawOcr}`}
                          title={`Restore scanned text: ${f.rawOcr}`}
                          onMouseDown={() => dirtyFieldsRef.current.delete(f.key)}
                          onClick={() => handleNepaliEdit(f, f.rawOcr || "", true)}
                          className="ml-auto flex size-7 shrink-0 items-center justify-center rounded text-muted hover:bg-tint hover:text-ink"
                        >
                          <RotateCcw className="size-3.5" />
                        </button>
                      )}
                    </div>

                    {f.key !== "amountWords" && (
                      <input
                        type="text"
                        lang="ne"
                        aria-label={`${f.label}, Nepali`}
                        list={isDistrict ? "nepal-districts-list" : undefined}
                        value={f.nepali}
                        onFocus={isDistrict ? ensureDistrictsLoaded : undefined}
                        onChange={(e) => handleNepaliEdit(f, e.target.value)}
                        onBlur={() => handleNepaliCommit(f)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            handleNepaliCommit(f);
                          }
                        }}
                        className={`control-input ${doubt ? "border-review" : ""}`}
                      />
                    )}

                    {/* Grows with long offices, dates and amounts so nothing is hidden while checking. */}
                    <textarea
                      rows={1}
                      aria-label={`${f.label}, English`}
                      value={f.english}
                      onChange={(e) => handleEnglishEdit(f, e.target.value.replace(/\s*\n\s*/g, " "))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.preventDefault();
                      }}
                      className={`control-input field-sizing-content resize-none ${
                        f.key === "amountWords" ? "col-span-2" : ""
                      }`}
                    />

                    {doubt && (
                      <div className="col-span-2 mt-1 flex flex-wrap gap-2 @xl:col-start-2">
                        <Button className={CHOICE} onClick={() => onConfirmField(f.key, page)}>
                          {!f.english.trim() ? "Leave blank" : doubt.kind === "conflict" ? `Keep ${f.english}` : "Keep"}
                        </Button>
                        {doubt.others.map((other) => (
                          <Button
                            key={other.page}
                            className={CHOICE}
                            onClick={() => onConfirmField(f.key, other.page)}
                          >
                            {`Use ${other.english} from page ${other.page}`}
                          </Button>
                        ))}
                      </div>
                    )}

                    {confirmedOther && (
                      <div className="col-span-2 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted @xl:col-start-2">
                        <span className="min-w-0 break-words">
                          {confirmedOther.english
                            ? `Using ${confirmedOther.english} from page ${confirmedOther.page}`
                            : confirmedOther.nepali
                              ? `Using ${confirmedOther.nepali} from page ${confirmedOther.page}`
                              : `Using blank from page ${confirmedOther.page}`}
                        </span>
                        <Button
                          variant="quiet"
                          className="h-auto! min-h-7 px-2 py-0.5 text-sm text-action"
                          onClick={() => onConfirmField(f.key, page)}
                        >
                          {`Use page ${page}`}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </section>
      ))}
    </div>
  );
};
