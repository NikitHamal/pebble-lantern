import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { auditLockfileObject, auditLockfilePath, isSpdxAllowed } from "../../../scripts/check-licenses.mjs";
import {
  auditExportAllowlist,
  parseCommercialAllowlistFromSource,
  verifyAllowlistMatch,
} from "../../../scripts/check-export-allowlist.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("commercial export allowlist drift gate", () => {
  it("passes on the repository datasetExport.ts and committed Glyph OCR snapshot", () => {
    expect(auditExportAllowlist()).toEqual([]);
  });

  it("extracts identifiers from COMMERCIAL_ALLOWLIST_LICENSES source", () => {
    const parsed = parseCommercialAllowlistFromSource(`
      export const COMMERCIAL_ALLOWLIST_LICENSES = [
        "LicenseRef-FirstParty-ClientData",
        // comment with "ignored"
        "CC-BY-4.0",
      ] as const;
    `);
    expect(parsed).toEqual(["LicenseRef-FirstParty-ClientData", "CC-BY-4.0"]);
  });

  it("reports missing, extra, and duplicate identifiers", () => {
    const errors = verifyAllowlistMatch(
      ["MIT", "MIT", "proprietary-consented"],
      ["MIT", "CC0-1.0"]
    );
    expect(errors).toHaveLength(3);
    expect(errors.some((e) => e.includes("Duplicate") && e.includes("MIT"))).toBe(true);
    expect(errors.some((e) => e.includes("Missing") && e.includes("CC0-1.0"))).toBe(true);
    expect(errors.some((e) => e.includes("Disallowed") && e.includes("proprietary-consented"))).toBe(true);
  });
});

describe("npm production license allowlist gate", () => {
  it("passes on the repository package-lock.json", () => {
    const errors = auditLockfilePath(path.join(REPO_ROOT, "package-lock.json"));
    expect(errors).toEqual([]);
  });

  it("evaluates compound SPDX expressions accurately", () => {
    expect(isSpdxAllowed("MIT")).toBe(true);
    expect(isSpdxAllowed("OFL-1.1")).toBe(true);
    expect(isSpdxAllowed("(MIT OR GPL-3.0-only)")).toBe(true);
    expect(isSpdxAllowed("(MIT AND LGPL-3.0-or-later)")).toBe(false);
    expect(isSpdxAllowed("GPL-3.0-only")).toBe(false);
    expect(isSpdxAllowed("AGPL-3.0-or-later")).toBe(false);
    expect(isSpdxAllowed("")).toBe(false);
  });

  it("fails when a copyleft or unverified production package is injected", () => {
    const lockfile = {
      packages: {
        "": { name: "test-app" },
        "node_modules/good-pkg": { license: "MIT" },
        "node_modules/dev-gpl-tool": { license: "GPL-3.0-only", dev: true },
        "node_modules/bad-copyleft-pkg": { license: "GPL-3.0-only" },
        "node_modules/bad-lgpl-pkg": { license: "Apache-2.0 AND LGPL-3.0-or-later" },
        "node_modules/unverified-pkg": {},
      },
    };
    const errors = auditLockfileObject(lockfile);
    expect(errors).toHaveLength(3);
    expect(errors.some((e) => e.includes("bad-copyleft-pkg") && e.includes("GPL-3.0-only"))).toBe(true);
    expect(errors.some((e) => e.includes("bad-lgpl-pkg") && e.includes("LGPL-3.0-or-later"))).toBe(true);
    expect(errors.some((e) => e.includes("unverified-pkg"))).toBe(true);
    expect(errors.some((e) => e.includes("dev-gpl-tool"))).toBe(false);
  });
});
