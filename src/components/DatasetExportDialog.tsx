import React, { useEffect, useState } from "react";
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
import { Button, Checkbox, Dialog } from "./ui";

const CONSENT_LABELS: Record<SelectableConsentStatus, string> = {
  internal_only: "Internal testing only",
  user_consented: "Document owner agreed to training",
  commercial_approved: "Approved for commercial training",
};

const PREFERRED_COMMERCIAL_LICENSE_ORDER = [
  "LicenseRef-FirstParty-ClientData",
  "LicenseRef-FirstParty-Synthetic",
  "CC-BY-4.0",
  "CC0-1.0",
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "OFL-1.1",
] as const;

const COMMERCIAL_LICENSE_LABELS: Record<string, string> = {
  "LicenseRef-FirstParty-ClientData": "Client data",
  "LicenseRef-FirstParty-Synthetic": "Synthetic data",
  "CC-BY-4.0": "Attribution 4.0",
  "CC0-1.0": "Public domain",
  MIT: "MIT License",
  "Apache-2.0": "Apache 2.0",
  "BSD-2-Clause": "BSD 2-Clause",
  "BSD-3-Clause": "BSD 3-Clause",
  "OFL-1.1": "Open Font License 1.1",
};

export interface CommercialLicenseOption {
  spdx: string;
  label: string;
}

export function formatCommercialLicenseOption(spdx: string): string {
  const description = COMMERCIAL_LICENSE_LABELS[spdx];
  return description ? `${spdx} — ${description}` : spdx;
}

export function getCommercialLicenseOptions(
  allowlist: readonly string[] = COMMERCIAL_ALLOWLIST_LICENSES
): CommercialLicenseOption[] {
  const allowlistSet = new Set(allowlist);
  const ordered: string[] = [];
  for (const spdx of PREFERRED_COMMERCIAL_LICENSE_ORDER) {
    if (allowlistSet.has(spdx)) {
      ordered.push(spdx);
    }
  }
  for (const spdx of allowlist) {
    if (!ordered.includes(spdx)) {
      ordered.push(spdx);
    }
  }
  return ordered.map((spdx) => ({
    spdx,
    label: formatCommercialLicenseOption(spdx),
  }));
}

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
    <Dialog
      title="Export training data"
      busy={isExporting}
      onClose={onClose}
      footer={
        <>
          <Button disabled={isExporting} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={isExporting || !validation.valid}
            onClick={() => onConfirm(selection)}
          >
            {isExporting ? "Exporting…" : "Download ZIP"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p>
          {verifiedCount} corrected, {hardCropCount} uncertain
        </p>

        <fieldset>
          <legend className="mb-1 font-semibold">Permission</legend>
          {EXPORT_CONSENT_OPTIONS.map((option) => (
            <label key={option} className="flex min-h-9 cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="dataset-consent-status"
                value={option}
                checked={selection.consentStatus === option}
                disabled={isExporting}
                onChange={() => handleConsentChange(option)}
                className="size-4 accent-action"
              />
              {CONSENT_LABELS[option]}
            </label>
          ))}
        </fieldset>

        {isCommercial && (
          <>
            <label className="block font-semibold">
              License
              <select
                value={selection.licenseStatus}
                disabled={isExporting}
                onChange={(e) => setSelection((prev) => ({ ...prev, licenseStatus: e.target.value }))}
                className="control-input mt-1 font-normal"
              >
                <option value={DEFAULT_EXPORT_LICENSE_STATUS}>Choose a license</option>
                {getCommercialLicenseOptions().map(({ spdx, label }) => (
                  <option key={spdx} value={spdx}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <Checkbox
              checked={selection.commercialConsentConfirmed}
              disabled={isExporting}
              onChange={(checked) =>
                setSelection((prev) => ({ ...prev, commercialConsentConfirmed: checked }))
              }
            >
              I have the rights and consent to export these samples for commercial OCR training under this
              license.
            </Checkbox>
          </>
        )}

        {failedPages.length > 0 && (
          <div role="alert" className="text-danger">
            <p className="font-medium">
              {failedPages.length === 1 ? "1 page was" : `${failedPages.length} pages were`} left out
            </p>
            <ul className="list-disc pl-5">
              {failedPages.map((fp) => (
                <li key={`${fp.docId}:${fp.pageNumber}`}>
                  {fp.docName}, page {fp.pageNumber}: {fp.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
