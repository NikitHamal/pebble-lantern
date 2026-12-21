#!/usr/bin/env node
/**
 * Production npm dependency license allowlist gate for Pebble Lantern.
 *
 * Audits all non-dev packages in package-lock.json against a permissive SPDX
 * allowlist and fails with exit code 1 if any copyleft or unverified license
 * is detected.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWED_SPDX_LICENSES = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  "OFL-1.1",
  "Unlicense",
  "Zlib",
]);

/**
 * Evaluate whether an SPDX license expression is satisfied exclusively by
 * licenses in the allowlist. Supports parenthesized expressions with AND / OR.
 */
export function isSpdxAllowed(expression, allowlist = ALLOWED_SPDX_LICENSES) {
  if (typeof expression !== "string") return false;
  const trimmed = expression.trim();
  if (!trimmed) return false;

  const tokens = trimmed.match(/\(|\)|\bAND\b|\bOR\b|[^\s()]+/g);
  if (!tokens || tokens.length === 0) return false;

  let pos = 0;

  function parseOr() {
    let val = parseAnd();
    while (pos < tokens.length && tokens[pos] === "OR") {
      pos += 1;
      const rhs = parseAnd();
      val = val || rhs;
    }
    return val;
  }

  function parseAnd() {
    let val = parsePrimary();
    while (pos < tokens.length && tokens[pos] === "AND") {
      pos += 1;
      const rhs = parsePrimary();
      val = val && rhs;
    }
    return val;
  }

  function parsePrimary() {
    if (pos >= tokens.length) return false;
    const tok = tokens[pos];
    if (tok === "(") {
      pos += 1;
      const val = parseOr();
      if (pos >= tokens.length || tokens[pos] !== ")") {
        throw new Error(`Unmatched '(' in SPDX expression: ${expression}`);
      }
      pos += 1;
      return val;
    }
    if (tok === ")" || tok === "AND" || tok === "OR") {
      throw new Error(`Unexpected token '${tok}' in SPDX expression: ${expression}`);
    }
    pos += 1;
    return allowlist.has(tok);
  }

  try {
    const result = parseOr();
    if (pos !== tokens.length) return false;
    return result;
  } catch {
    return false;
  }
}

/**
 * Audit a parsed package-lock.json object and return a list of violation strings.
 */
export function auditLockfileObject(lockfile, allowlist = ALLOWED_SPDX_LICENSES) {
  const errors = [];
  const packages = lockfile?.packages;
  if (!packages || typeof packages !== "object") {
    return ["package-lock.json is missing a valid 'packages' map"];
  }

  for (const [pkgPath, meta] of Object.entries(packages)) {
    if (!pkgPath) continue; // root project entry
    if (!meta || typeof meta !== "object") continue;
    if (meta.dev === true) continue;

    const license = meta.license;
    if (!license || typeof license !== "string") {
      errors.push(`${pkgPath}: missing or unverified production license (${String(license)})`);
      continue;
    }
    if (!isSpdxAllowed(license, allowlist)) {
      errors.push(`${pkgPath}: disallowed production license '${license}'`);
    }
  }
  return errors;
}

export function auditLockfilePath(lockfilePath, allowlist = ALLOWED_SPDX_LICENSES) {
  const raw = fs.readFileSync(lockfilePath, "utf8");
  const parsed = JSON.parse(raw);
  return auditLockfileObject(parsed, allowlist);
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const target = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "package-lock.json");

  const errors = auditLockfilePath(target);
  if (errors.length > 0) {
    console.error(`[license-check] FAILED with ${errors.length} violation(s) in ${target}:`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`[license-check] PASSED: all production npm dependencies in ${path.basename(target)} are allowlisted.`);
}
