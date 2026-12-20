import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../../..");
const SCRIPT = resolve(ROOT, "scripts/setup-assets.mjs");
const setupAssetsMod = (await import(pathToFileURL(SCRIPT).href)) as {
  parseOnnxMetadataProps: (buf: Buffer) => Record<string, string>;
};
const { parseOnnxMetadataProps } = setupAssetsMod;

function encodeVarint(value: number | bigint): Buffer {
  let v = BigInt(value);
  const bytes: number[] = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeLengthDelimited(fieldNumber: number, payload: Buffer): Buffer {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

function buildStubOnnxBuffer(metadataProps: Record<string, string>): Buffer {
  const parts: Buffer[] = [
    // field 1: ir_version = 8 (varint)
    encodeVarint((1 << 3) | 0),
    encodeVarint(8),
    // field 2: producer_name = "glyph-ocr"
    encodeLengthDelimited(2, Buffer.from("glyph-ocr", "utf8")),
    // field 7: minimal empty GraphProto
    encodeLengthDelimited(7, Buffer.alloc(0)),
  ];
  for (const [k, v] of Object.entries(metadataProps)) {
    const entry = Buffer.concat([
      encodeLengthDelimited(1, Buffer.from(k, "utf8")),
      encodeLengthDelimited(2, Buffer.from(v, "utf8")),
    ]);
    parts.push(encodeLengthDelimited(14, entry));
  }
  return Buffer.concat(parts);
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFixture({
  onnxProps,
  charsetObj,
  lockCommercial = true,
  lockSummary = { cleared_sources: ["synth", "ne_hw_lines"], manifest_schema_version: "1.0" },
}: {
  onnxProps: Record<string, string>;
  charsetObj: Record<string, unknown>;
  lockCommercial?: boolean;
  lockSummary?: Record<string, unknown>;
}) {
  const dir = mkdtempSync(join(tmpdir(), "pebble-prov-"));
  tempDirs.push(dir);

  const onnxBuf = buildStubOnnxBuffer(onnxProps);
  const charsetBuf = Buffer.from(JSON.stringify(charsetObj), "utf8");
  const detBuf = buildStubOnnxBuffer({});

  writeFileSync(join(dir, "glyph-core.int8.onnx"), onnxBuf);
  writeFileSync(join(dir, "charset.json"), charsetBuf);
  writeFileSync(join(dir, "det.onnx"), detBuf);

  const lock = {
    release: "v2.0.0-commercial",
    assets: [
      {
        name: "glyph-core.int8.onnx",
        url: "https://github.com/NikitHamal/pebble-lantern/releases/download/v2.0.0-commercial/glyph-core.int8.onnx",
        bytes: onnxBuf.length,
        sha256: sha256(onnxBuf),
        commercial_eligible: lockCommercial,
        provenance_summary: lockSummary,
      },
      {
        name: "charset.json",
        url: "https://github.com/NikitHamal/pebble-lantern/releases/download/v2.0.0-commercial/charset.json",
        bytes: charsetBuf.length,
        sha256: sha256(charsetBuf),
        commercial_eligible: lockCommercial,
        provenance_summary: lockSummary,
      },
      {
        name: "det.onnx",
        url: "https://github.com/prashantchataut/ocr/releases/download/v1.0.0-preview/det.onnx",
        bytes: detBuf.length,
        sha256: sha256(detBuf),
      },
    ],
  };

  const lockPath = join(dir, "models.lock.json");
  writeFileSync(lockPath, JSON.stringify(lock, null, 2), "utf8");
  return { dir, lockPath };
}

function runVerify(lockPath: string, modelsDir: string, extraArgs: string[] = []) {
  return spawnSync(
    process.execPath,
    [SCRIPT, "--verify", "--lockfile", lockPath, "--dir", modelsDir, ...extraArgs],
    { encoding: "utf8" }
  );
}

describe("setup-assets.mjs ONNX protobuf provenance verification", () => {
  it("parses ONNX ModelProto field 14 metadata_props without native dependencies", () => {
    const prov = { commercial_eligible: true, cleared_sources: ["synth", "ne_hw_lines"] };
    const buf = buildStubOnnxBuffer({
      commercial_eligible: "true",
      license_provenance: JSON.stringify(prov),
    });
    const props = parseOnnxMetadataProps(buf);
    expect(props.commercial_eligible).toBe("true");
    expect(JSON.parse(props.license_provenance)).toEqual(prov);
  });

  it("passes --verify for verified commercial ONNX and matching charset.json", () => {
    const prov = {
      commercial_eligible: true,
      manifest_schema_version: "1.0",
      cleared_sources: ["synth", "ne_hw_lines"],
    };
    const { dir, lockPath } = makeFixture({
      onnxProps: {
        commercial_eligible: "true",
        license_provenance: JSON.stringify(prov),
      },
      charsetObj: {
        blank: 0,
        chars: "abc",
        commercial_eligible: true,
        license_provenance: prov,
      },
    });
    const res = runVerify(lockPath, dir);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("Verified glyph-core.int8.onnx");
    expect(res.stdout).toContain("Verified charset.json");
  });

  it("fails closed when ONNX commercial_eligible is missing or 'false'", () => {
    const prov = {
      commercial_eligible: true,
      manifest_schema_version: "1.0",
      cleared_sources: ["synth", "ne_hw_lines"],
    };
    const missingFixture = makeFixture({
      onnxProps: {},
      charsetObj: { blank: 0, chars: "abc", commercial_eligible: true, license_provenance: prov },
    });
    const resMissing = runVerify(missingFixture.lockPath, missingFixture.dir);
    expect(resMissing.status).not.toBe(0);
    expect(resMissing.stderr).toContain('lacks commercial_eligible="true"');

    const falseFixture = makeFixture({
      onnxProps: {
        commercial_eligible: "false",
        license_provenance: JSON.stringify({ commercial_eligible: false, status: "unverified" }),
      },
      charsetObj: { blank: 0, chars: "abc", commercial_eligible: true, license_provenance: prov },
    });
    const resFalse = runVerify(falseFixture.lockPath, falseFixture.dir);
    expect(resFalse.status).not.toBe(0);
    expect(resFalse.stderr).toContain('lacks commercial_eligible="true"');
  });

  it("fails closed when sibling charset.json omits provenance or contradicts ONNX", () => {
    const prov = {
      commercial_eligible: true,
      manifest_schema_version: "1.0",
      cleared_sources: ["synth", "ne_hw_lines"],
    };
    const omitCs = makeFixture({
      onnxProps: {
        commercial_eligible: "true",
        license_provenance: JSON.stringify(prov),
      },
      charsetObj: { blank: 0, chars: "abc" },
    });
    const resOmit = runVerify(omitCs.lockPath, omitCs.dir);
    expect(resOmit.status).not.toBe(0);
    expect(resOmit.stderr).toContain("charset.json lacks commercial_eligible=true");

    const falseCs = makeFixture({
      onnxProps: {
        commercial_eligible: "true",
        license_provenance: JSON.stringify(prov),
      },
      charsetObj: {
        blank: 0,
        chars: "abc",
        commercial_eligible: false,
        license_provenance: { commercial_eligible: false },
      },
    });
    const resFalseCs = runVerify(falseCs.lockPath, falseCs.dir);
    expect(resFalseCs.status).not.toBe(0);
    expect(resFalseCs.stderr).toContain("charset.json lacks commercial_eligible=true");
  });

  it("fails closed when provenance mismatches models.lock.json or lockfile marks commercial_eligible=false", () => {
    const prov = {
      commercial_eligible: true,
      manifest_schema_version: "1.0",
      cleared_sources: ["synth"],
    };
    const mismatch = makeFixture({
      onnxProps: {
        commercial_eligible: "true",
        license_provenance: JSON.stringify(prov),
      },
      charsetObj: { blank: 0, chars: "abc", commercial_eligible: true, license_provenance: prov },
      lockSummary: { cleared_sources: ["synth", "ne_hw_lines"], manifest_schema_version: "1.0" },
    });
    const resMismatch = runVerify(mismatch.lockPath, mismatch.dir);
    expect(resMismatch.status).not.toBe(0);
    expect(resMismatch.stderr).toContain("cleared_sources mismatch");

    const nonCommLock = makeFixture({
      onnxProps: {
        commercial_eligible: "true",
        license_provenance: JSON.stringify(prov),
      },
      charsetObj: { blank: 0, chars: "abc", commercial_eligible: true, license_provenance: prov },
      lockCommercial: false,
      lockSummary: { cleared_sources: ["synth"], manifest_schema_version: "1.0" },
    });
    const resNonCommLock = runVerify(nonCommLock.lockPath, nonCommLock.dir);
    expect(resNonCommLock.status).not.toBe(0);
    expect(resNonCommLock.stderr).toContain("models.lock.json must set commercial_eligible=true");
  });

  it("allows legacy commercial_eligible=false assets only with --allow-non-commercial and still rejects contradictions", () => {
    const legacyFixture = makeFixture({
      onnxProps: {},
      charsetObj: { blank: 0, chars: "abc" },
      lockCommercial: false,
      lockSummary: {
        status: "legacy_unverified_pending_commercial_reexport",
        source_run: "n041",
        cleared_sources: [],
      },
    });
    const resDefault = runVerify(legacyFixture.lockPath, legacyFixture.dir);
    expect(resDefault.status).not.toBe(0);
    expect(resDefault.stderr).toContain("models.lock.json must set commercial_eligible=true");

    const resAllowed = runVerify(legacyFixture.lockPath, legacyFixture.dir, [
      "--allow-non-commercial",
    ]);
    expect(resAllowed.status, resAllowed.stderr).toBe(0);
    expect(resAllowed.stdout).toContain("Verified glyph-core.int8.onnx");
    expect(resAllowed.stdout).toContain("Verified charset.json");
    expect(resAllowed.stderr).toContain("--allow-non-commercial");

    const claimedCommercialWithMissingProps = makeFixture({
      onnxProps: {},
      charsetObj: { blank: 0, chars: "abc" },
      lockCommercial: true,
      lockSummary: { cleared_sources: ["synth"], manifest_schema_version: "1.0" },
    });
    const resBypassAttempt = runVerify(
      claimedCommercialWithMissingProps.lockPath,
      claimedCommercialWithMissingProps.dir,
      ["--allow-non-commercial"]
    );
    expect(resBypassAttempt.status).not.toBe(0);
    expect(resBypassAttempt.stderr).toContain('lacks commercial_eligible="true"');

    const contradictoryOnnx = makeFixture({
      onnxProps: { commercial_eligible: "true" },
      charsetObj: { blank: 0, chars: "abc" },
      lockCommercial: false,
      lockSummary: { status: "legacy_unverified_pending_commercial_reexport" },
    });
    const resContradiction = runVerify(contradictoryOnnx.lockPath, contradictoryOnnx.dir, [
      "--allow-non-commercial",
    ]);
    expect(resContradiction.status).not.toBe(0);
    expect(resContradiction.stderr).toContain('claims commercial_eligible="true"');
  });
});
