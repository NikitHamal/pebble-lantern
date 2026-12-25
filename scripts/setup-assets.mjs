import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertOnnxCommercialProvenance,
  assertOnnxGraphSignature,
  DEFAULT_DET_SIGNATURE,
  DEFAULT_GLYPH_CORE_SIGNATURE,
} from "./onnx-signature.mjs";

// Aligned with MAX_DEPLOY_MB = 20.0 in glyph-ocr/scripts/sync_pebble_lantern.py
export const MAX_GLYPH_CORE_BYTES = 20_000_000;

export function getSignatureRequirements(asset) {
  if (asset.graphSignature) return asset.graphSignature;
  if (asset.name === "glyph-core.int8.onnx") return DEFAULT_GLYPH_CORE_SIGNATURE;
  if (asset.name === "det.onnx") return DEFAULT_DET_SIGNATURE;
  return null;
}

export function getMaxBytesLimit(asset) {
  if (typeof asset.maxBytes === "number" && asset.maxBytes > 0) return asset.maxBytes;
  if (asset.name === "glyph-core.int8.onnx") return MAX_GLYPH_CORE_BYTES;
  return null;
}

export function assertAssetSizeLimit(asset, buffer = null, { allowOversize = false } = {}) {
  const maxBytes = getMaxBytesLimit(asset);
  if (maxBytes === null || allowOversize) return;
  const maxMb = (maxBytes / 1e6).toFixed(1);
  if (typeof asset.bytes === "number" && asset.bytes > maxBytes) {
    throw new Error(
      `Asset ${asset.name} exceeds maximum size limit: lockfile declares ${asset.bytes} bytes (${(asset.bytes / 1e6).toFixed(2)} MB > ${maxMb} MB max). Pass --allow-oversize to override.`
    );
  }
  if (buffer && buffer.length > maxBytes) {
    throw new Error(
      `Asset ${asset.name} exceeds maximum size limit: file is ${buffer.length} bytes (${(buffer.length / 1e6).toFixed(2)} MB > ${maxMb} MB max). Pass --allow-oversize to override.`
    );
  }
}

export function shouldEnforceCommercialProvenance(asset, { requireCommercial = false, allowNonCommercial = false } = {}) {
  if (allowNonCommercial) return false;
  if (asset.name !== "glyph-core.int8.onnx") return false;
  return Boolean(requireCommercial || asset.requireCommercialProvenance === true);
}

function getArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < argv.length) return argv[idx + 1];
  const prefix = `${flag}=`;
  const found = argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}

export async function runSetupAssets(argv = process.argv.slice(2)) {
  const manifestArg = getArgValue(argv, "--manifest");
  const manifestPath = manifestArg
    ? resolve(manifestArg)
    : new URL("../models.lock.json", import.meta.url);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const target = getArgValue(argv, "--target") ?? (argv.includes("--dist") ? "dist" : "public");
  const verifyOnly = argv.includes("--verify");
  const allowOversize = argv.includes("--allow-oversize");
  const allowNonCommercial = argv.includes("--allow-non-commercial");
  const requireCommercial =
    argv.includes("--require-commercial") || process.env.PEBBLE_REQUIRE_COMMERCIAL === "1";

  for (const asset of manifest.assets) {
    assertAssetSizeLimit(asset, null, { allowOversize });

    const path = `${target}/models/${asset.name}`;
    let bytes;
    try {
      bytes = await readFile(path);
    } catch {
      if (verifyOnly) {
        if (asset.optional) {
          console.warn(`Optional asset not present: ${path}`);
          continue;
        }
        throw new Error(`Missing ${path}. Run npm run assets:setup.`);
      }
    }

    const valid = (buffer) =>
      buffer?.length === asset.bytes &&
      createHash("sha256").update(buffer).digest("hex") === asset.sha256;

    const signatureRequirements = getSignatureRequirements(asset);
    const enforceCommercial = shouldEnforceCommercialProvenance(asset, {
      requireCommercial,
      allowNonCommercial,
    });
    let signature = null;

    if (!valid(bytes)) {
      if (verifyOnly) {
        if (bytes) assertAssetSizeLimit(asset, bytes, { allowOversize });
        throw new Error(`Checksum mismatch: ${path}`);
      }
      console.log(`Downloading ${asset.name}`);
      let response;
      try {
        response = await fetch(asset.url, { signal: AbortSignal.timeout(120000) });
      } catch (err) {
        if (asset.optional) {
          console.warn(`Skipping optional asset ${asset.name}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        throw err;
      }
      if (!response.ok) {
        if (asset.optional) {
          console.warn(`Skipping optional asset ${asset.name}: HTTP ${response.status}`);
          continue;
        }
        throw new Error(`${asset.name}: HTTP ${response.status}`);
      }
      bytes = Buffer.from(await response.arrayBuffer());
      assertAssetSizeLimit(asset, bytes, { allowOversize });
      if (!valid(bytes)) {
        throw new Error(
          `Release asset changed: ${asset.name}. Verify the new release before updating models.lock.json.`
        );
      }
      if (signatureRequirements) {
        signature = assertOnnxGraphSignature(bytes, signatureRequirements, asset.name);
      }
      if (enforceCommercial) {
        assertOnnxCommercialProvenance(signature ?? bytes, asset.name);
      }
      await mkdir(`${target}/models`, { recursive: true });
      await writeFile(path, bytes);
    } else {
      assertAssetSizeLimit(asset, bytes, { allowOversize });
      if (signatureRequirements) {
        signature = assertOnnxGraphSignature(bytes, signatureRequirements, asset.name);
      }
      if (enforceCommercial) {
        assertOnnxCommercialProvenance(signature ?? bytes, asset.name);
      }
    }

    if (signature) {
      const commercialTag = signature.metadataProps?.commercial_eligible ?? "unverified";
      console.log(
        `Verified ${asset.name} (inputs=[${signature.inputs.join(", ")}], Conv=${signature.opCounts.Conv ?? 0}, ConvInteger=${signature.opCounts.ConvInteger ?? 0}, commercial_eligible=${commercialTag})`
      );
    } else {
      console.log(`Verified ${asset.name}`);
    }
  }

  // The OCR worker loads ONNX Runtime from <base>/ort/, so local dev needs the same files as Pages.
  if (!verifyOnly) {
    await mkdir(`${target}/ort`, { recursive: true });
    for (const name of ["ort.wasm.min.js", "ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) {
      await copyFile(new URL(`../node_modules/onnxruntime-web/dist/${name}`, import.meta.url), `${target}/ort/${name}`);
    }
    console.log("Copied ONNX Runtime");
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  await runSetupAssets(process.argv.slice(2));
}
