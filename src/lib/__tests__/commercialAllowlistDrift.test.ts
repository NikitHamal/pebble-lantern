import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GLYPH_REGISTRY_PATH,
  DEFAULT_PEBBLE_ALLOWLIST_PATH,
  compareCommercialAllowlists,
  verifyCommercialAllowlistPaths,
} from "../../../scripts/check-commercial-allowlist.mjs";
import { getCommercialLicenseOptions } from "../../components/DatasetExportDialog";
import { COMMERCIAL_ALLOWLIST_LICENSES } from "../datasetExport";

const EXPECTED_SPDX = [
  "CC0-1.0",
  "MIT",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "CC-BY-4.0",
  "OFL-1.1",
  "LicenseRef-FirstParty-ClientData",
  "LicenseRef-FirstParty-Synthetic",
];

describe("commercial license allowlist drift gate", () => {
  it("passes when Pebble Lantern and Glyph OCR allowlists match", () => {
    const result = compareCommercialAllowlists(COMMERCIAL_ALLOWLIST_LICENSES, EXPECTED_SPDX);
    expect(result.ok).toBe(true);
    expect(result.count).toBe(9);
    expect(result.missingInPebble).toEqual([]);
    expect(result.extraInPebble).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it("fails when a license is added to Glyph OCR or removed from Pebble Lantern", () => {
    const result = compareCommercialAllowlists(
      EXPECTED_SPDX.filter((lic) => lic !== "OFL-1.1"),
      [...EXPECTED_SPDX, "0BSD"]
    );
    expect(result.ok).toBe(false);
    expect(result.missingInPebble).toEqual(["OFL-1.1", "0BSD"]);
    expect(result.errors.some((e) => e.includes("OFL-1.1") && e.includes("0BSD"))).toBe(true);
  });

  it("fails when an unlisted license is added to Pebble Lantern or removed from Glyph OCR", () => {
    const result = compareCommercialAllowlists(
      [...EXPECTED_SPDX, "proprietary-consented"],
      EXPECTED_SPDX.filter((lic) => lic !== "MIT")
    );
    expect(result.ok).toBe(false);
    expect(result.extraInPebble).toEqual(["MIT", "proprietary-consented"]);
    expect(result.errors.some((e) => e.includes("proprietary-consented"))).toBe(true);
  });

  it("fails on duplicate or malformed entries", () => {
    const dupResult = compareCommercialAllowlists([...EXPECTED_SPDX, "MIT"], EXPECTED_SPDX);
    expect(dupResult.ok).toBe(false);
    expect(dupResult.errors.some((e) => e.includes("duplicate"))).toBe(true);

    const emptyResult = compareCommercialAllowlists([], EXPECTED_SPDX);
    expect(emptyResult.ok).toBe(false);
  });

  it("verifies allowlist JSON files on disk and fails closed when registry is missing or drifted", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pebble-allowlist-drift-"));
    try {
      const matchingRegistry = path.join(tmpDir, "matching_registry.json");
      fs.writeFileSync(
        matchingRegistry,
        JSON.stringify({ commercial_allowlist_spdx: EXPECTED_SPDX }, null, 2),
        "utf8"
      );
      expect(verifyCommercialAllowlistPaths(DEFAULT_PEBBLE_ALLOWLIST_PATH, matchingRegistry).ok).toBe(true);

      const driftedRegistry = path.join(tmpDir, "drifted_registry.json");
      fs.writeFileSync(
        driftedRegistry,
        JSON.stringify({ commercial_allowlist_spdx: [...EXPECTED_SPDX, "MIT-0"] }, null, 2),
        "utf8"
      );
      const drifted = verifyCommercialAllowlistPaths(DEFAULT_PEBBLE_ALLOWLIST_PATH, driftedRegistry);
      expect(drifted.ok).toBe(false);
      expect(drifted.missingInPebble).toEqual(["MIT-0"]);

      const missing = verifyCommercialAllowlistPaths(
        DEFAULT_PEBBLE_ALLOWLIST_PATH,
        path.join(tmpDir, "nonexistent.json")
      );
      expect(missing.ok).toBe(false);
      expect(missing.errors[0]).toContain("not found");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("matches sibling glyph-ocr/config/dataset_registry.json when present", () => {
    if (!fs.existsSync(DEFAULT_GLYPH_REGISTRY_PATH)) {
      return;
    }
    const result = verifyCommercialAllowlistPaths(
      DEFAULT_PEBBLE_ALLOWLIST_PATH,
      DEFAULT_GLYPH_REGISTRY_PATH
    );
    expect(result.ok).toBe(true);
    expect(result.count).toBe(9);
  });

  it("orders LicenseRef-FirstParty-ClientData first in DatasetExportDialog with clear labels", () => {
    const options = getCommercialLicenseOptions();
    expect(options).toHaveLength(9);
    expect(options[0].spdx).toBe("LicenseRef-FirstParty-ClientData");
    expect(options[0].label).toContain("LicenseRef-FirstParty-ClientData");
    expect(options[0].label.length).toBeGreaterThan("LicenseRef-FirstParty-ClientData".length);

    const spdxSet = new Set(options.map((o) => o.spdx));
    expect(spdxSet).toEqual(new Set(EXPECTED_SPDX));
    for (const option of options) {
      expect(option.label).toContain(option.spdx);
      expect(option.label.length).toBeGreaterThan(option.spdx.length);
    }
  });
});
