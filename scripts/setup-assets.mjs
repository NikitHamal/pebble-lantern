import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (true) {
    if (pos >= buf.length) {
      throw new Error("Malformed ONNX protobuf: truncated varint");
    }
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7n;
    if (shift > 63n) {
      throw new Error("Malformed ONNX protobuf: varint exceeds 64 bits");
    }
  }
}

function iterProtobufFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.nextOffset;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (wireType === 0) {
      const val = readVarint(buf, pos);
      pos = val.nextOffset;
      fields.push({ fieldNumber, wireType, value: val.value });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) {
        throw new Error("Malformed ONNX protobuf: truncated 64-bit field");
      }
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      const lenVar = readVarint(buf, pos);
      pos = lenVar.nextOffset;
      const len = Number(lenVar.value);
      if (!Number.isSafeInteger(len) || len < 0 || pos + len > buf.length) {
        throw new Error("Malformed ONNX protobuf: truncated length-delimited field");
      }
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) {
        throw new Error("Malformed ONNX protobuf: truncated 32-bit field");
      }
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`Malformed ONNX protobuf: unsupported wire type ${wireType}`);
    }
  }
  return fields;
}

/**
 * Parse ONNX ModelProto.metadata_props (protobuf field 14, repeated StringStringEntryProto).
 * Runs purely in Node.js with zero native or third-party dependencies.
 */
export function parseOnnxMetadataProps(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const props = {};
  for (const field of iterProtobufFields(buf)) {
    if (field.fieldNumber !== 14 || field.wireType !== 2) {
      continue;
    }
    let key = "";
    let value = "";
    for (const entryField of iterProtobufFields(field.value)) {
      if (entryField.fieldNumber === 1 && entryField.wireType === 2) {
        key = entryField.value.toString("utf8");
      } else if (entryField.fieldNumber === 2 && entryField.wireType === 2) {
        value = entryField.value.toString("utf8");
      }
    }
    if (key) {
      props[key] = value;
    }
  }
  return props;
}

export function isOcrProvenanceAsset(asset) {
  if (!asset || typeof asset.name !== "string") {
    return false;
  }
  if (asset.provenance_required === false) {
    return false;
  }
  return asset.name === "charset.json" || (asset.name.endsWith(".onnx") && asset.name !== "det.onnx");
}

function normalizeSources(sources) {
  return [...sources].map((s) => String(s).trim().toLowerCase()).sort();
}

function arraysEqual(a, b) {
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

export function verifyLockfileEntryProvenance(asset, { allowNonCommercial = false } = {}) {
  if (
    !asset.provenance_summary ||
    typeof asset.provenance_summary !== "object" ||
    Array.isArray(asset.provenance_summary) ||
    Object.keys(asset.provenance_summary).length === 0
  ) {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: models.lock.json missing non-empty provenance_summary`
    );
  }
  if (asset.commercial_eligible === true) {
    return { commercial: true };
  }
  if (allowNonCommercial && asset.commercial_eligible === false) {
    return { commercial: false };
  }
  throw new Error(
    `Commercial provenance gate blocked ${asset.name}: models.lock.json must set commercial_eligible=true (got ${JSON.stringify(asset.commercial_eligible)})`
  );
}

function verifyProvenanceSummaryMatch(assetName, lockSummary, actualProv) {
  if (Array.isArray(lockSummary.cleared_sources)) {
    if (!Array.isArray(actualProv.cleared_sources)) {
      throw new Error(
        `Commercial provenance gate blocked ${assetName}: artifact license_provenance missing cleared_sources expected by models.lock.json`
      );
    }
    const expected = normalizeSources(lockSummary.cleared_sources);
    const actual = normalizeSources(actualProv.cleared_sources);
    if (!arraysEqual(expected, actual)) {
      throw new Error(
        `Commercial provenance gate blocked ${assetName}: cleared_sources mismatch with models.lock.json (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`
      );
    }
  }
  for (const key of ["manifest_schema_version", "manifest_audit_date", "status"]) {
    if (lockSummary[key] !== undefined && actualProv[key] !== lockSummary[key]) {
      throw new Error(
        `Commercial provenance gate blocked ${assetName}: license_provenance.${key} mismatch with models.lock.json (expected ${JSON.stringify(lockSummary[key])}, got ${JSON.stringify(actualProv[key])})`
      );
    }
  }
}

export function verifyOnnxAssetProvenance(asset, buffer, { allowNonCommercial = false } = {}) {
  const lockStatus = verifyLockfileEntryProvenance(asset, { allowNonCommercial });
  const props = parseOnnxMetadataProps(buffer);
  if (!lockStatus.commercial) {
    if (props.commercial_eligible === "true") {
      throw new Error(
        `Commercial provenance gate blocked ${asset.name}: ONNX metadata_props claims commercial_eligible="true" but models.lock.json marks commercial_eligible=false`
      );
    }
    console.warn(
      `WARN: Skipping commercial provenance gate for legacy non-commercial asset ${asset.name} (--allow-non-commercial)`
    );
    return null;
  }
  if (props.commercial_eligible !== "true") {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: ONNX metadata_props lacks commercial_eligible="true" (got ${JSON.stringify(props.commercial_eligible)})`
    );
  }
  if (!props.license_provenance) {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: ONNX metadata_props missing license_provenance`
    );
  }
  let prov;
  try {
    prov = JSON.parse(props.license_provenance);
  } catch (err) {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: malformed ONNX license_provenance JSON (${err instanceof Error ? err.message : String(err)})`
    );
  }
  if (!prov || typeof prov !== "object" || Array.isArray(prov) || prov.commercial_eligible !== true) {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: ONNX license_provenance does not mark commercial_eligible=true`
    );
  }
  verifyProvenanceSummaryMatch(asset.name, asset.provenance_summary, prov);
  return { commercial_eligible: true, license_provenance: prov };
}

export function verifyCharsetAssetProvenance(asset, buffer, { allowNonCommercial = false } = {}) {
  const lockStatus = verifyLockfileEntryProvenance(asset, { allowNonCommercial });
  let cs;
  try {
    cs = JSON.parse(Buffer.from(buffer).toString("utf8"));
  } catch (err) {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: malformed JSON (${err instanceof Error ? err.message : String(err)})`
    );
  }
  if (!cs || typeof cs !== "object" || Array.isArray(cs)) {
    throw new Error(`Commercial provenance gate blocked ${asset.name}: charset.json must be a JSON object`);
  }
  if (!lockStatus.commercial) {
    if (cs.commercial_eligible === true) {
      throw new Error(
        `Commercial provenance gate blocked ${asset.name}: charset.json claims commercial_eligible=true but models.lock.json marks commercial_eligible=false`
      );
    }
    console.warn(
      `WARN: Skipping commercial provenance gate for legacy non-commercial asset ${asset.name} (--allow-non-commercial)`
    );
    return null;
  }
  if (cs.commercial_eligible !== true) {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: charset.json lacks commercial_eligible=true (got ${JSON.stringify(cs.commercial_eligible)})`
    );
  }
  const prov = cs.license_provenance;
  if (!prov || typeof prov !== "object" || Array.isArray(prov) || prov.commercial_eligible !== true) {
    throw new Error(
      `Commercial provenance gate blocked ${asset.name}: charset.json lacks valid license_provenance with commercial_eligible=true`
    );
  }
  verifyProvenanceSummaryMatch(asset.name, asset.provenance_summary, prov);
  return { commercial_eligible: true, license_provenance: prov };
}

export function crossCheckOcrProvenance(onnxProvenanceMap, charsetProvenance) {
  if (onnxProvenanceMap.size === 0) {
    return;
  }
  if (!charsetProvenance) {
    throw new Error(
      "Commercial provenance gate blocked OCR assets: sibling charset.json provenance is missing"
    );
  }
  const csSources = Array.isArray(charsetProvenance.license_provenance?.cleared_sources)
    ? normalizeSources(charsetProvenance.license_provenance.cleared_sources)
    : null;
  for (const [name, info] of onnxProvenanceMap.entries()) {
    const onnxSources = Array.isArray(info.license_provenance?.cleared_sources)
      ? normalizeSources(info.license_provenance.cleared_sources)
      : null;
    if (onnxSources && csSources && !arraysEqual(onnxSources, csSources)) {
      throw new Error(
        `Commercial provenance gate blocked ${name}: cleared_sources mismatch between ONNX metadata (${JSON.stringify(onnxSources)}) and charset.json (${JSON.stringify(csSources)})`
      );
    }
  }
}

export async function runSetupAssets({
  lockfilePath = fileURLToPath(new URL("../models.lock.json", import.meta.url)),
  modelsDir,
  target = "public",
  verifyOnly = false,
  allowNonCommercial = false,
} = {}) {
  const manifest = JSON.parse(await readFile(lockfilePath, "utf8"));
  const outDir = modelsDir ?? `${target}/models`;
  const onnxProvenanceMap = new Map();
  let charsetProvenance = null;

  for (const asset of manifest.assets) {
    const path = `${outDir}/${asset.name}`;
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
      if (isOcrProvenanceAsset(asset)) {
        if (asset.name.endsWith(".onnx")) {
          const verified = verifyOnnxAssetProvenance(asset, bytes, { allowNonCommercial });
          if (verified) {
            onnxProvenanceMap.set(asset.name, verified);
          }
        } else if (asset.name === "charset.json") {
          const verified = verifyCharsetAssetProvenance(asset, bytes, { allowNonCommercial });
          if (verified) {
            charsetProvenance = verified;
          }
        }
      }
      await mkdir(outDir, { recursive: true });
      await writeFile(path, bytes);
    } else if (isOcrProvenanceAsset(asset)) {
      if (asset.name.endsWith(".onnx")) {
        const verified = verifyOnnxAssetProvenance(asset, bytes, { allowNonCommercial });
        if (verified) {
          onnxProvenanceMap.set(asset.name, verified);
        }
      } else if (asset.name === "charset.json") {
        const verified = verifyCharsetAssetProvenance(asset, bytes, { allowNonCommercial });
        if (verified) {
          charsetProvenance = verified;
        }
      }
    }

    console.log(`Verified ${asset.name}`);
  }

  crossCheckOcrProvenance(onnxProvenanceMap, charsetProvenance);
}

function getArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < argv.length) {
    return argv[idx + 1];
  }
  return undefined;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const target = process.argv.includes("--dist") ? "dist" : "public";
  const verifyOnly = process.argv.includes("--verify");
  const allowNonCommercial = process.argv.includes("--allow-non-commercial");
  const lockfilePath = getArgValue(process.argv, "--lockfile");
  const modelsDir = getArgValue(process.argv, "--dir");
  await runSetupAssets({ lockfilePath, modelsDir, target, verifyOnly, allowNonCommercial });
}
