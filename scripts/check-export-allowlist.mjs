#!/usr/bin/env node
/**
 * Commercial export license allowlist drift check for Pebble Lantern.
 *
 * Verifies that COMMERCIAL_ALLOWLIST_LICENSES in src/lib/datasetExport.ts
 * matches the committed snapshot of commercial_allowlist_spdx from
 * glyph-ocr/config/dataset_registry.json.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_EXPORT_MODULE = path.join(REPO_ROOT, "src", "lib", "datasetExport.ts");
const DEFAULT_SNAPSHOT_PATH = path.join(REPO_ROOT, "config", "glyph-ocr-commercial-allowlist.json");

/**
 * Extract the string literals in COMMERCIAL_ALLOWLIST_LICENSES from datasetExport.ts source.
 */
export function parseCommercialAllowlistFromSource(source) {
  const match = source.match(
    /export\s+const\s+COMMERCIAL_ALLOWLIST_LICENSES\s*=\s*\[([\s\S]*?)\]\s*(?:as\s+const)?\s*;/
  );
  if (!match) {
    throw new Error("Could not find COMMERCIAL_ALLOWLIST_LICENSES array declaration");
  }

  const body = match[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const values = [];
  const literalRe = /(["'])([^"']+)\1/g;
  let m;
  while ((m = literalRe.exec(body)) !== null) {
    values.push(m[2]);
  }
  return values;
}

/**
 * Compare exported allowlist identifiers against expected registry identifiers.
 * Returns an array of error strings (empty when aligned).
 */
export function verifyAllowlistMatch(actualList, expectedList) {
  const errors = [];

  if (!Array.isArray(expectedList) || expectedList.length === 0) {
    return ["Snapshot commercial_allowlist_spdx must be a non-empty array of SPDX identifiers"];
  }
  if (!Array.isArray(actualList) || actualList.length === 0) {
    return ["COMMERCIAL_ALLOWLIST_LICENSES must be a non-empty array of SPDX identifiers"];
  }

  const actualSeen = new Set();
  const actualDuplicates = new Set();
  for (const item of actualList) {
    if (actualSeen.has(item)) actualDuplicates.add(item);
    actualSeen.add(item);
  }
  if (actualDuplicates.size > 0) {
    errors.push(
      `Duplicate identifier(s) in COMMERCIAL_ALLOWLIST_LICENSES: ${[...actualDuplicates].sort().join(", ")}`
    );
  }

  const expectedSet = new Set(expectedList);
  const missing = [...expectedSet].filter((id) => !actualSeen.has(id)).sort();
  const extra = [...actualSeen].filter((id) => !expectedSet.has(id)).sort();

  if (missing.length > 0) {
    errors.push(`Missing Glyph OCR registry identifier(s): ${missing.join(", ")}`);
  }
  if (extra.length > 0) {
    errors.push(`Disallowed or unregistered identifier(s) in COMMERCIAL_ALLOWLIST_LICENSES: ${extra.join(", ")}`);
  }

  return errors;
}

export function auditExportAllowlist(
  exportModulePath = DEFAULT_EXPORT_MODULE,
  snapshotPath = DEFAULT_SNAPSHOT_PATH
) {
  const source = fs.readFileSync(exportModulePath, "utf8");
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
  const actual = parseCommercialAllowlistFromSource(source);
  const expected = snapshot?.commercial_allowlist_spdx;
  return verifyAllowlistMatch(actual, expected);
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const exportPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_EXPORT_MODULE;
  const snapshotPath = process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_SNAPSHOT_PATH;

  const errors = auditExportAllowlist(exportPath, snapshotPath);
  if (errors.length > 0) {
    console.error(`[allowlist-check] FAILED with ${errors.length} violation(s):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `[allowlist-check] PASSED: COMMERCIAL_ALLOWLIST_LICENSES matches ${path.relative(REPO_ROOT, snapshotPath)}.`
  );
}
