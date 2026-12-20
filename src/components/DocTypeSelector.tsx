import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { DOC_CATEGORY_GROUPS, DOC_META, type DocType } from "../lib/docRegistry";

interface DocTypeSelectorProps {
  value: DocType;
  detectedAuto: boolean;
  onChange: (next: DocType) => void;
}

export const DocTypeSelector: React.FC<DocTypeSelectorProps> = ({
  value,
  detectedAuto,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const activeMeta = DOC_META[value];
  const isGenericAuto = detectedAuto && value === "generic";

  return (
    <div ref={containerRef} className="relative" data-purpose="document-type-dropdown">
      <button
        type="button"
        id="doc-selector-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Document type: ${activeMeta.short}${detectedAuto ? " (Auto-detected)" : ""}`}
        onClick={() => setOpen((prev) => !prev)}
        className="m3-flat h-8 px-3.5 rounded-full bg-[#1B365D] hover:bg-[#142847] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
      >
        <span className="truncate max-w-[160px] sm:max-w-[220px]">
          {activeMeta.short}
          {detectedAuto ? " · Auto" : ""}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`w-3.5 h-3.5 text-white/80 shrink-0 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          id="doc-selector-menu"
          role="listbox"
          aria-label="Document Type"
          className="absolute right-0 mt-1.5 w-60 max-h-[75vh] overflow-y-auto bg-white rounded-xl border border-[#DFD8CC] shadow-lg py-1.5 z-50 text-left"
        >
          {isGenericAuto && (
            <div className="mx-2 mb-1.5 px-2.5 py-1.5 rounded-lg bg-[#FAF8F5] border border-[#E5DFD5] text-[11px] text-[#4E5563] leading-snug">
              Low-confidence match — using <strong className="text-[#1B365D]">Generic</strong> fallback. Choose a
              specific type below if needed.
            </div>
          )}

          {DOC_CATEGORY_GROUPS.map((group, groupIdx) => (
            <div
              key={group.id}
              className={groupIdx > 0 ? "border-t border-[#F0EBE2] mt-1 pt-1" : ""}
            >
              <div className="px-3.5 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#8A8F99]">
                {group.label}
              </div>
              {group.types.map((dt) => {
                const meta = DOC_META[dt];
                const selected = dt === value;
                return (
                  <button
                    key={dt}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onChange(dt);
                      setOpen(false);
                    }}
                    className={`w-full px-3.5 py-1.5 text-[13px] flex items-center justify-between cursor-pointer m3-flat ${
                      selected
                        ? "font-semibold text-[#1B365D] bg-[#EEF3F9]"
                        : "text-[#334155] hover:bg-[#F6F3EC]"
                    }`}
                  >
                    <span>{meta.short}</span>
                    {selected && <Check aria-hidden="true" className="w-4 h-4 text-[#1B365D] shrink-0" />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
