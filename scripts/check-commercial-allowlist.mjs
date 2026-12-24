#!/usr/bin/env node
/**
 * Cross-repo drift gate for Pebble Lantern's commercial dataset export license allowlist.
 *
 * Compares config/commercial-license-allowlist.json against Glyph OCR's authoritative
 * config/dataset_registry.json (commercial_allowlist_spdx) and exits non-zero on any
 * difference, duplicate, missing file, or malformed schema.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const DEFAULT_PEBBLE_ALLOWLIST_PATH = path.join(
  REPO_ROOT,
  "config",
  "commercial-license-allowlist.json"
);
export const DEFAULT_GLYPH_REGISTRY_PATH = path.resolve(
  REPO_ROOT,
  "..",
  "glyph-ocr",
  "config",
  "dataset_registry.json"
);

function parseSpdxArray(raw, label) {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      values: [],
      errors: [`${label} must define a non-empty commercial_allowlist_spdx array.`],
    };
  }
  const errors = [];
  const seen = new Set();
  const values = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim() === "") {
      errors.push(`${label} contains a non-string or empty SPDX entry: ${JSON.stringify(item)}`);
      continue;
    }
    if (item !== item.trim()) {
      errors.push(`${label} contains untrimmed SPDX entry: ${JSON.stringify(item)}`);
      continue;
    }
    if (seen.has(item)) {
      errors.push(`${label} contains duplicate SPDX entry: ${item}`);
      continue;
    }
    seen.add(item);
    values.push(item);
  }
  return { values, errors };
}

/**
 * Compare Pebble Lantern's commercial_allowlist_spdx against Glyph OCR's authoritative list.
 */
export function compareCommercialAllowlists(pebbleRaw, glyphRaw) {
  const pebble = parseSpdxArray(pebbleRaw, "Pebble Lantern allowlist");
  const glyph = parseSpdxArray(glyphRaw, "Glyph OCR dataset_registry.json");

  const pebbleSet = new Set(pebble.values);
  const glyphSet = new Set(glyph.values);

  const missingInPebble = glyph.values.filter((lic) => !pebbleSet.has(lic));
  const extraInPebble = pebble.values.filter((lic) => !glyphSet.has(lic));

  const errors = [...pebble.errors, ...glyph.errors];
  if (missingInPebble.length > 0) {
    errors.push(
      `Missing from Pebble Lantern commercial allowlist (present in Glyph OCR): ${missingInPebble.join(", ")}`
    );
  }
  if (extraInPebble.length > 0) {
    errors.push(
      `Extra in Pebble Lantern commercial allowlist (not in Glyph OCR): ${extraInPebble.join(", ")}`
    );
  }

  return {
    ok: errors.length === 0,
    count: glyph.values.length,
    missingInPebble,
    extraInPebble,
    errors,
  };
}

function readJsonFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} not found at ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new Error(
      `Failed to parse ${label} at ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`${label} at ${filePath} must be a JSON object`);
  }
  return parsed;
}

/**
 * Load and compare the Pebble Lantern allowlist JSON and Glyph OCR dataset_registry.json on disk.
 */
export function verifyCommercialAllowlistPaths(
  pebbleAllowlistPath = DEFAULT_PEBBLE_ALLOWLIST_PATH,
  glyphRegistryPath = DEFAULT_GLYPH_REGISTRY_PATH
) {
  let pebbleDoc;
  let glyphDoc;
  try {
    pebbleDoc = readJsonFile(pebbleAllowlistPath, "Pebble Lantern allowlist");
    glyphDoc = readJsonFile(glyphRegistryPath, "Glyph OCR dataset_registry.json");
  } catch (err) {
    return {
      ok: false,
      count: 0,
      missingInPebble: [],
      extraInPebble: [],
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
  return compareCommercialAllowlists(
    pebbleDoc.commercial_allowlist_spdx,
    glyphDoc.commercial_allowlist_spdx
  );
}

function parseCliArgs(argv) {
  let allowlistPath = DEFAULT_PEBBLE_ALLOWLIST_PATH;
  let registryPath = process.env.GLYPH_OCR_REGISTRY_PATH || DEFAULT_GLYPH_REGISTRY_PATH;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--registry" && i + 1 < argv.length) {
      registryPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--registry=")) {
      registryPath = path.resolve(arg.slice("--registry=".length));
    } else if (arg === "--allowlist" && i + 1 < argv.length) {
      allowlistPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--allowlist=")) {
      allowlistPath = path.resolve(arg.slice("--allowlist=".length));
    } else if (!arg.startsWith("-")) {
      registryPath = path.resolve(arg);
    }
  }

  return { allowlistPath, registryPath };
}

function main() {
  const { allowlistPath, registryPath } = parseCliArgs(process.argv.slice(2));
  const result = verifyCommercialAllowlistPaths(allowlistPath, registryPath);

  if (!result.ok) {
    console.error("Commercial license allowlist drift detected:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    console.error(
      "Sync pebble-lantern/config/commercial-license-allowlist.json with glyph-ocr/config/dataset_registry.json (or pass --registry <path> / set GLYPH_OCR_REGISTRY_PATH)."
    );
    process.exit(1);
  }

  console.log(
    `OK: Pebble Lantern commercial allowlist matches Glyph OCR dataset_registry.json (${result.count} SPDX identifiers).`
  );
}

const isEntrypoint =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main();
}
