import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COMMERCIAL_LICENSE_LABELS, DatasetExportDialog } from "../DatasetExportDialog";
import { COMMERCIAL_ALLOWLIST_LICENSES } from "../../lib/datasetExport";

describe("DatasetExportDialog commercial license options", () => {
  it("lists all nine Glyph OCR registry identifiers with LicenseRef-FirstParty-ClientData first", () => {
    expect(COMMERCIAL_ALLOWLIST_LICENSES[0]).toBe("LicenseRef-FirstParty-ClientData");
    expect(Object.keys(COMMERCIAL_LICENSE_LABELS)).toEqual([...COMMERCIAL_ALLOWLIST_LICENSES]);

    for (const lic of COMMERCIAL_ALLOWLIST_LICENSES) {
      const label = COMMERCIAL_LICENSE_LABELS[lic];
      expect(typeof label).toBe("string");
      expect(label.trim().length).toBeGreaterThan(0);
    }

    for (const omitted of ["proprietary-consented", "CC-BY-3.0", "ISC", "Unlicense"]) {
      expect(COMMERCIAL_ALLOWLIST_LICENSES).not.toContain(omitted);
      expect(Object.prototype.hasOwnProperty.call(COMMERCIAL_LICENSE_LABELS, omitted)).toBe(false);
    }
  });

  it("renders permission controls and defaults to internal_only", () => {
    const html = renderToStaticMarkup(
      React.createElement(DatasetExportDialog, {
        open: true,
        verifiedCount: 3,
        hardCropCount: 1,
        isExporting: false,
        failedPages: [],
        onClose: () => {},
        onConfirm: () => {},
      })
    );

    expect(html).toContain("Export training data");
    expect(html).toContain("3 corrected, 1 uncertain");
    expect(html).toContain("Internal testing only");
    expect(html).toContain("Document owner agreed to training");
    expect(html).toContain("Approved for commercial training");
  });
});
