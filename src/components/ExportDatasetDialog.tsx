import React, { useEffect, useState } from "react";
import { Archive, ShieldAlert, ShieldCheck, X } from "lucide-react";
import {
  CONSENT_STATUS_OPTIONS,
  LICENSE_STATUS_OPTIONS,
  isCommercialEligible,
  type ConsentStatus,
  type ExportBundleOptions,
  type LicenseStatus,
} from "../lib/datasetExport";

export interface ExportDatasetDialogProps {
  verifiedCount: number;
  hardCropCount: number;
  isExporting: boolean;
  onConfirm: (options: Pick<ExportBundleOptions, "consentStatus" | "licenseStatus">) => void;
  onCancel: () => void;
}

export const ExportDatasetDialog: React.FC<ExportDatasetDialogProps> = ({
  verifiedCount,
  hardCropCount,
  isExporting,
  onConfirm,
  onCancel,
}) => {
  // Always default to unverified + unspecified so operators must opt in explicitly.
  const [consentStatus, setConsentStatus] = useState<ConsentStatus>("unverified");
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus>("unspecified");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isExporting) {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isExporting, onCancel]);

  const commercialReady = isCommercialEligible(consentStatus, licenseStatus);
  const selectedConsentMeta = CONSENT_STATUS_OPTIONS.find((opt) => opt.value === consentStatus);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isExporting) return;
    onConfirm({ consentStatus, licenseStatus });
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-[#191C20]/45 p-4"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isExporting) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dataset-dialog-title"
        className="w-full max-w-md rounded-2xl bg-[#FAF8F5] border border-[#D8D0C5] text-[#191C20] overflow-hidden"
      >
        <div className="px-4 py-3 bg-[#F3EFE8] border-b border-[#DFD8CC] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Archive className="w-4 h-4 text-[#1B365D] shrink-0" />
            <h2
              id="export-dataset-dialog-title"
              className="text-sm font-bold text-[#1B365D] truncate"
            >
              Export Active-Learning Dataset
            </h2>
          </div>
          <button
            type="button"
            disabled={isExporting}
            onClick={onCancel}
            aria-label="Close export dialog"
            className="p-1 rounded-full text-[#5C6370] hover:bg-[#E7E0D5] disabled:opacity-45 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4 text-xs">
          <div className="rounded-xl bg-[#F3EFE8] border border-[#DFD8CC] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-[#191C20]">
              {verifiedCount} verified {verifiedCount === 1 ? "edit" : "edits"} · {hardCropCount}{" "}
              hard {hardCropCount === 1 ? "crop" : "crops"}
            </span>
            <span className="text-[11px] text-[#5C6370]">
              100% on-device ZIP · zero uploads
            </span>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="export-consent-status"
              className="block font-semibold text-[#1B365D]"
            >
              Consent Status
            </label>
            <select
              id="export-consent-status"
              value={consentStatus}
              disabled={isExporting}
              onChange={(e) => setConsentStatus(e.target.value as ConsentStatus)}
              className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D0C5] text-xs text-[#191C20] focus:outline-none focus:border-[#1B365D]"
            >
              {CONSENT_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} ({opt.value})
                </option>
              ))}
            </select>
            {selectedConsentMeta && (
              <p className="text-[11px] text-[#5C6370] leading-relaxed">
                {selectedConsentMeta.description}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="export-license-status"
              className="block font-semibold text-[#1B365D]"
            >
              License Status
            </label>
            <select
              id="export-license-status"
              value={licenseStatus}
              disabled={isExporting}
              onChange={(e) => setLicenseStatus(e.target.value as LicenseStatus)}
              className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D0C5] text-xs text-[#191C20] focus:outline-none focus:border-[#1B365D]"
            >
              {LICENSE_STATUS_OPTIONS.map((lic) => (
                <option key={lic} value={lic}>
                  {lic === "unspecified" ? "Unspecified (default)" : lic}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-[#5C6370] leading-relaxed">
              Written to every <code className="font-mono">metadata.jsonl</code> entry in the exported ZIP.
            </p>
          </div>

          <div
            className={`rounded-xl px-3 py-2 border flex items-start gap-2 text-[11px] leading-relaxed ${
              commercialReady
                ? "bg-[#E8F5EE] border-[#B7DFC7] text-[#146C43]"
                : "bg-[#FDF3E3] border-[#E8CFA1] text-[#7A4F01]"
            }`}
          >
            {commercialReady ? (
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>
              {commercialReady
                ? "Commercial-eligible: passes glyph-ocr ingest_feedback.py --commercial."
                : "Non-commercial default: select User Consented or Commercial Approved plus an allowlisted license for --commercial ingestion."}
            </span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={isExporting}
              onClick={onCancel}
              className="m3-flat px-3 py-1.5 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-xs font-medium text-[#191C20] hover:bg-white disabled:opacity-45 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isExporting}
              className="m3-flat inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1B365D] text-xs font-semibold text-white hover:bg-[#142847] disabled:opacity-45 cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>{isExporting ? "Exporting…" : "Download ZIP"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
