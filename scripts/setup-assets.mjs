import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  assertOnnxGraphSignature,
  DEFAULT_DET_SIGNATURE,
  DEFAULT_GLYPH_CORE_SIGNATURE,
  DEFAULT_GLYPH_PLUS_SIGNATURE,
} from "./onnx-signature.mjs";

const manifest = JSON.parse(await readFile(new URL("../models.lock.json", import.meta.url), "utf8"));
const target = process.argv.includes("--dist") ? "dist" : "public";
const verifyOnly = process.argv.includes("--verify");

function getSignatureRequirements(asset) {
  if (asset.graphSignature) return asset.graphSignature;
  if (asset.name === "glyph-core.int8.onnx") return DEFAULT_GLYPH_CORE_SIGNATURE;
  if (asset.name === "glyph-plus.int8.onnx") return DEFAULT_GLYPH_PLUS_SIGNATURE;
  if (asset.name === "det.onnx") return DEFAULT_DET_SIGNATURE;
  return null;
}

for (const asset of manifest.assets) {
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
  let signature = null;

  if (!valid(bytes)) {
    if (verifyOnly) {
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
    if (!valid(bytes)) {
      throw new Error(
        `Release asset changed: ${asset.name}. Verify the new release before updating models.lock.json.`
      );
    }
    if (signatureRequirements) {
      signature = assertOnnxGraphSignature(bytes, signatureRequirements, asset.name);
    }
    await mkdir(`${target}/models`, { recursive: true });
    await writeFile(path, bytes);
  } else if (signatureRequirements) {
    signature = assertOnnxGraphSignature(bytes, signatureRequirements, asset.name);
  }

  if (signature) {
    console.log(
      `Verified ${asset.name} (inputs=[${signature.inputs.join(", ")}], Conv=${signature.opCounts.Conv ?? 0}, ConvInteger=${signature.opCounts.ConvInteger ?? 0})`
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
