import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertAssetSizeLimit,
  MAX_GLYPH_CORE_BYTES,
  runSetupAssets,
} from "../../../scripts/setup-assets.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");

const encoder = new TextEncoder();

function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Uint8Array.from(bytes);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function encodeLengthDelimited(fieldNumber: number, payload: Uint8Array): Uint8Array {
  return concatBytes([
    encodeVarint((fieldNumber << 3) | 2),
    encodeVarint(payload.byteLength),
    payload,
  ]);
}

function encodeString(fieldNumber: number, value: string): Uint8Array {
  return encodeLengthDelimited(fieldNumber, encoder.encode(value));
}

function buildMinimalOnnx(metadataProps?: Record<string, string>): Buffer {
  const graph = concatBytes([
    encodeLengthDelimited(1, encodeString(4, "Conv")),
    encodeLengthDelimited(11, encodeString(1, "image")),
    encodeLengthDelimited(11, encodeString(1, "widths")),
    encodeLengthDelimited(12, encodeString(1, "logits")),
  ]);
  const fields: Uint8Array[] = [
    concatBytes([encodeVarint((1 << 3) | 0), encodeVarint(9)]),
    encodeLengthDelimited(7, graph),
  ];
  for (const [k, v] of Object.entries(metadataProps ?? {})) {
    fields.push(encodeLengthDelimited(14, concatBytes([encodeString(1, k), encodeString(2, v)])));
  }
  return Buffer.from(concatBytes(fields));
}

describe("models.lock.json and setup-assets.mjs guardrails", () => {
  it("pins glyph-core.int8.onnx (<= 20.0 MB), charset.json, and det.onnx with exact byte length and SHA-256", () => {
    const lock = JSON.parse(readFileSync(resolve(ROOT, "models.lock.json"), "utf8"));
    expect(typeof lock.release).toBe("string");
    expect(lock.release.length).toBeGreaterThan(0);
    expect(Array.isArray(lock.assets)).toBe(true);

    const byName = new Map(lock.assets.map((a: Record<string, unknown>) => [a.name, a]));
    for (const required of ["glyph-core.int8.onnx", "charset.json", "det.onnx"]) {
      const entry = byName.get(required) as
        | {
            name: string;
            url: string;
            bytes: number;
            sha256: string;
            graphSignature?: { requiredInputs: string[]; minFp32ConvOps: number };
          }
        | undefined;
      expect(entry, `Missing ${required} in models.lock.json`).toBeDefined();
      // A release asset, or a file in this repository at one exact commit: neither can change later.
      expect(entry!.url).toMatch(
        /^https:\/\/(github\.com\/.+\/releases\/download\/.+|raw\.githubusercontent\.com\/NikitHamal\/pebble-lantern\/[0-9a-f]{40}\/models\/.+)/
      );
      expect(Number.isInteger(entry!.bytes) && entry!.bytes > 0).toBe(true);
      expect(entry!.sha256).toMatch(/^[0-9a-f]{64}$/);
    }

    const glyphCore = byName.get("glyph-core.int8.onnx") as {
      bytes: number;
      graphSignature?: { requiredInputs: string[]; minFp32ConvOps: number };
    };
    expect(glyphCore.bytes).toBeLessThanOrEqual(MAX_GLYPH_CORE_BYTES);
    expect(MAX_GLYPH_CORE_BYTES).toBe(20_000_000);
    expect(glyphCore.graphSignature?.requiredInputs).toEqual(["image", "widths"]);
    expect(glyphCore.graphSignature?.minFp32ConvOps).toBeGreaterThanOrEqual(1);

    const det = byName.get("det.onnx") as {
      graphSignature?: { requiredInputs: string[]; minFp32ConvOps: number };
    };
    expect(det.graphSignature?.requiredInputs).toEqual(["x"]);
    expect(det.graphSignature?.minFp32ConvOps).toBeGreaterThanOrEqual(1);
  });

  it("preserves strict byte-length, SHA-256, 20.0 MB cap, commercial provenance, and ONNX graph-signature verification in scripts/setup-assets.mjs", () => {
    const script = readFileSync(resolve(ROOT, "scripts/setup-assets.mjs"), "utf8");
    expect(script).toContain('createHash("sha256")');
    expect(script).toContain("buffer?.length === asset.bytes");
    expect(script).toContain("--verify");
    expect(script).toContain("assertOnnxGraphSignature");
    expect(script).toContain("assertOnnxCommercialProvenance");
    expect(script).toContain("MAX_GLYPH_CORE_BYTES");
    expect(script).toContain("DEFAULT_DET_SIGNATURE");
  });

  it("rejects a glyph-core.int8.onnx fixture exceeding 20.0 MB without an explicit override", async () => {
    expect(() =>
      assertAssetSizeLimit({ name: "glyph-core.int8.onnx", bytes: 30_547_431 })
    ).toThrow(/exceeds maximum size limit.*20\.0 MB max/);

    // Explicit override allows oversize
    expect(() =>
      assertAssetSizeLimit({ name: "glyph-core.int8.onnx", bytes: 30_547_431 }, null, { allowOversize: true })
    ).not.toThrow();

    const dir = mkdtempSync(join(tmpdir(), "pebble-oversize-"));
    try {
      const manifestPath = join(dir, "models.lock.json");
      writeFileSync(
        manifestPath,
        JSON.stringify({
          release: "v1.0.0",
          assets: [
            {
              name: "glyph-core.int8.onnx",
              url: "https://example.invalid/glyph-core.int8.onnx",
              bytes: 20_000_001,
              sha256: "0".repeat(64),
            },
          ],
        })
      );
      await expect(
        runSetupAssets(["--verify", "--manifest", manifestPath, "--target", dir])
      ).rejects.toThrow(/exceeds maximum size limit.*20\.0 MB max/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("verifies valid ONNX fixtures and enforces commercial metadata_props when --require-commercial is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pebble-prov-"));
    try {
      mkdirSync(join(dir, "models"), { recursive: true });

      const unverifiedBytes = buildMinimalOnnx();
      const unverifiedSha = createHash("sha256").update(unverifiedBytes).digest("hex");
      writeFileSync(join(dir, "models", "glyph-core.int8.onnx"), unverifiedBytes);
      const unverifiedManifest = join(dir, "unverified.lock.json");
      writeFileSync(
        unverifiedManifest,
        JSON.stringify({
          release: "v1.0.0",
          assets: [
            {
              name: "glyph-core.int8.onnx",
              url: "https://example.invalid/glyph-core.int8.onnx",
              bytes: unverifiedBytes.length,
              sha256: unverifiedSha,
              graphSignature: { requiredInputs: ["image", "widths"], minFp32ConvOps: 1 },
            },
          ],
        })
      );

      // Default verify passes for <=20MB dual-input model
      await expect(
        runSetupAssets(["--verify", "--manifest", unverifiedManifest, "--target", dir])
      ).resolves.toBeUndefined();

      // Commercial mode rejects unverified ONNX missing metadata_props
      await expect(
        runSetupAssets(["--verify", "--require-commercial", "--manifest", unverifiedManifest, "--target", dir])
      ).rejects.toThrow(/ONNX commercial provenance check failed/);

      // Verified commercial ONNX passes with --require-commercial
      const verifiedBytes = buildMinimalOnnx({
        commercial_eligible: "true",
        license_provenance: JSON.stringify({
          commercial_eligible: true,
          cleared_sources: ["synth", "ne_hw_lines"],
        }),
      });
      const verifiedSha = createHash("sha256").update(verifiedBytes).digest("hex");
      writeFileSync(join(dir, "models", "glyph-core.int8.onnx"), verifiedBytes);
      const verifiedManifest = join(dir, "verified.lock.json");
      writeFileSync(
        verifiedManifest,
        JSON.stringify({
          release: "v1.0.0",
          assets: [
            {
              name: "glyph-core.int8.onnx",
              url: "https://example.invalid/glyph-core.int8.onnx",
              bytes: verifiedBytes.length,
              sha256: verifiedSha,
              graphSignature: { requiredInputs: ["image", "widths"], minFp32ConvOps: 1 },
            },
          ],
        })
      );

      await expect(
        runSetupAssets(["--verify", "--require-commercial", "--manifest", verifiedManifest, "--target", dir])
      ).resolves.toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not claim Apache-2.0 Commercial-Safe Training Mix for pre-commercial glyph-core.int8.onnx in NOTICE", () => {
    const notice = readFileSync(resolve(ROOT, "NOTICE"), "utf8");
    expect(notice).not.toContain("Commercial-Safe Training Mix Dataset Attribution");
    expect(notice).toMatch(/glyph-core\.int8\.onnx.*6\.44 MB/);
    expect(notice).toMatch(/Pre-commercial \/ research-only checkpoint/);
  });
});
