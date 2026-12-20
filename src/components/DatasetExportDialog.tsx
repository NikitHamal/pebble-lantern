import React, { useEffect, useState } from "react";
import { Archive, ShieldCheck, X } from "lucide-react";
import {
  COMMERCIAL_ALLOWLIST_LICENSES,
  DEFAULT_EXPORT_LICENSE_STATUS,
  EXPORT_CONSENT_OPTIONS,
  createDefaultExportSelection,
  isCommercialConsentStatus,
  validateExportSelection,
  type DatasetExportSelection,
  type ExportPageFailure,
  type SelectableConsentStatus,
} from "../lib/datasetExport";

const CONSENT_LABELS: Record<
  SelectableConsentStatus,
  { title: string; description: string }
> = {
  internal_only: {
    title: "Internal only (non-commercial default)",
    description: "For private evaluation or internal debugging. Rejected by commercial ingestion.",
  },
  user_consented: {
    title: "User consented",
    description: "Operator or document owner consented to OCR retraining under an allowlisted license.",
  },
  commercial_approved: {
    title: "Commercial approved",
    description: "Cleared for commercial OCR model training under an allowlisted license.",
  },
};

export interface DatasetExportDialogProps {
  open: boolean;
  verifiedCount: number;
  hardCropCount: number;
  isExporting: boolean;
  failedPages: ExportPageFailure[];
  onClose: () => void;
  onConfirm: (selection: DatasetExportSelection) => void;
}

export function DatasetExportDialog({
  open,
  verifiedCount,
  hardCropCount,
  isExporting,
  failedPages,
  onClose,
  onConfirm,
}: DatasetExportDialogProps) {
  const [selection, setSelection] = useState<DatasetExportSelection>(createDefaultExportSelection);

  useEffect(() => {
    if (open) {
      setSelection(createDefaultExportSelection());
    }
  }, [open]);

  if (!open) return null;

  const isCommercial = isCommercialConsentStatus(selection.consentStatus);
  const validation = validateExportSelection(selection);

  const handleConsentChange = (nextStatus: SelectableConsentStatus) => {
    setSelection((prev) => ({
      consentStatus: nextStatus,
      licenseStatus: isCommercialConsentStatus(nextStatus)
        ? prev.licenseStatus
        : DEFAULT_EXPORT_LICENSE_STATUS,
      commercialConsentConfirmed: isCommercialConsentStatus(nextStatus)
        ? prev.commercialConsentConfirmed
        : false,
    }));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="dataset-export-dialog-title"
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
    >
      <div className="w-full max-w-lg rounded-xl bg-[#FAF8F5] border border-[#DFD8CC] text-[#191C20] overflow-hidden">
        <div className="px-4 py-3 bg-[#F3EFE8] border-b border-[#DFD8CC] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Archive className="w-4 h-4 text-[#1B365D]" />
            <h2 id="dataset-export-dialog-title" className="text-sm font-bold text-[#1B365D]">
              Export Active-Learning Dataset
            </h2>
          </div>
          <button
            type="button"
            disabled={isExporting}
            onClick={onClose}
            aria-label="Close export dialog"
            className="p-1 rounded-md text-[#5C6370] hover:bg-[#E7E1D6] disabled:opacity-45 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 text-xs">
          <div className="rounded-lg bg-[#F3EFE8] border border-[#DFD8CC] px-3 py-2 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1B365D] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold text-[#1B365D]">
                100% on-device ZIP export · Zero network uploads
              </div>
              <div className="text-[#5C6370]">
                {verifiedCount} verified edit{verifiedCount === 1 ? "" : "s"} and {hardCropCount} dropped
                line{hardCropCount === 1 ? "" : "s"} will be packaged locally. Evicted pages are
                re-rendered one at a time and disposed immediately.
              </div>
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="font-semibold text-[#1B365D] mb-1">Consent status</legend>
            {EXPORT_CONSENT_OPTIONS.map((option) => {
              const copy = CONSENT_LABELS[option];
              const checked = selection.consentStatus === option;
              return (
                <label
                  key={option}
                  className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 cursor-pointer ${
                    checked
                      ? "border-[#1B365D] bg-[#DCE5F2]/35"
                      : "border-[#DFD8CC] bg-white hover:bg-[#F3EFE8]/60"
                  }`}
                >
                  <input
                    type="radio"
                    name="dataset-consent-status"
                    value={option}
                    checked={checked}
                    disabled={isExporting}
                    onChange={() => handleConsentChange(option)}
                    className="mt-0.5 accent-[#1B365D]"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-semibold text-[#191C20]">
                      {copy.title}{" "}
                      <code className="text-[11px] font-mono text-[#5C6370]">({option})</code>
                    </span>
                    <span className="block text-[11px] text-[#5C6370]">{copy.description}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          <div className="space-y-1.5">
            <label htmlFor="dataset-license-select" className="block font-semibold text-[#1B365D]">
              License status
            </label>
            <select
              id="dataset-license-select"
              value={selection.licenseStatus}
              disabled={isExporting || !isCommercial}
              onChange={(e) =>
                setSelection((prev) => ({ ...prev, licenseStatus: e.target.value }))
              }
              className="w-full rounded-lg border border-[#D8D0C5] bg-white px-2.5 py-1.5 text-xs text-[#191C20] disabled:bg-[#F3EFE8] disabled:text-[#5C6370]"
            >
              <option value={DEFAULT_EXPORT_LICENSE_STATUS}>
                unspecified (non-commercial default)
              </option>
              {COMMERCIAL_ALLOWLIST_LICENSES.map((lic) => (
                <option key={lic} value={lic}>
                  {lic}
                </option>
              ))}
            </select>
            {!isCommercial && (
              <p className="text-[11px] text-[#5C6370]">
                Select <code>user_consented</code> or <code>commercial_approved</code> to attach an
                allowlisted commercial license.
              </p>
            )}
          </div>

          {isCommercial && (
            <label className="flex items-start gap-2 rounded-lg border border-[#D8D0C5] bg-white px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={selection.commercialConsentConfirmed}
                disabled={isExporting}
                onChange={(e) =>
                  setSelection((prev) => ({
                    ...prev,
                    commercialConsentConfirmed: e.target.checked,
                  }))
                }
                className="mt-0.5 accent-[#1B365D]"
              />
              <span className="text-[11px] text-[#191C20]">
                I confirm that I have explicit rights and consent to export these crops under{" "}
                <code>{selection.consentStatus}</code> and <code>{selection.licenseStatus}</code>{" "}
                for commercial OCR training.
              </span>
            </label>
          )}

          {!validation.valid && validation.error && (
            <div className="rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] px-3 py-2 text-[11px] text-[#8B1E1E]">
              {validation.error}
            </div>
          )}

          {failedPages.length > 0 && (
            <div className="rounded-lg bg-[#FFF8E7] border border-[#E6C77A] px-3 py-2 text-[11px] text-[#6B4E00] space-y-1">
              <div className="font-semibold">
                {failedPages.length} page{failedPages.length === 1 ? "" : "s"} could not be rendered
                during the last export:
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                {failedPages.map((fp) => (
                  <li key={`${fp.docId}:${fp.pageNumber}`}>
                    {fp.docName} (p.{fp.pageNumber}): {fp.reason} ({fp.skippedVerifiedCount} verified,{" "}
                    {fp.skippedHardCropCount} dropped)
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="px-4 py-3 bg-[#F3EFE8] border-t border-[#DFD8CC] flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isExporting}
            onClick={onClose}
            className="px-3 py-1.5 rounded-full border border-[#D8D0C5] bg-white text-xs font-semibold text-[#191C20] hover:bg-[#FAF8F5] disabled:opacity-45 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isExporting || !validation.valid}
            onClick={() => onConfirm(selection)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1B365D] text-xs font-semibold text-white hover:bg-[#142A49] disabled:opacity-45 cursor-pointer"
          >
            <Archive className="w-3.5 h-3.5" />
            <span>{isExporting ? "Exporting…" : "Download ZIP"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
