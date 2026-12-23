import React, { useEffect, useState } from "react";
import {
  COMMERCIAL_ALLOWLIST_LICENSES,
  DEFAULT_EXPORT_LICENSE_STATUS,
  EXPORT_CONSENT_OPTIONS,
  createDefaultExportSelection,
  isCommercialConsentStatus,
  validateExportSelection,
  type CommercialAllowlistLicense,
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

export const COMMERCIAL_LICENSE_LABELS: Record<CommercialAllowlistLicense, string> = {
  "LicenseRef-FirstParty-ClientData": "First-party client data",
  "LicenseRef-FirstParty-Synthetic": "First-party synthetic data",
  "CC0-1.0": "Public domain dedication",
  MIT: "MIT license",
  "BSD-2-Clause": "2-Clause BSD license",
  "BSD-3-Clause": "3-Clause BSD license",
  "Apache-2.0": "Apache License 2.0",
  "CC-BY-4.0": "Creative Commons Attribution 4.0",
  "OFL-1.1": "SIL Open Font License 1.1",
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
                {COMMERCIAL_ALLOWLIST_LICENSES.map((lic) => (
                  <option key={lic} value={lic}>
                    {lic} — {COMMERCIAL_LICENSE_LABELS[lic]}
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
