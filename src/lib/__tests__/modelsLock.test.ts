import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");

describe("models.lock.json and setup-assets.mjs guardrails", () => {
  it("pins glyph-core.int8.onnx, charset.json, and det.onnx with exact byte length and SHA-256", () => {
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
      sha256: string;
      optional?: boolean;
      graphSignature?: { requiredInputs: string[]; minFp32ConvOps: number };
    };
    expect(glyphCore.bytes).toBe(6_437_634);
    expect(glyphCore.sha256).toBe("4d0b1e8254117014b688d7f7d37089146d6cbc6fc7696e0dc1fde301c31cfec1");
    expect(glyphCore.optional).not.toBe(true);
    expect(glyphCore.graphSignature?.requiredInputs).toEqual(["image", "widths"]);
    expect(glyphCore.graphSignature?.minFp32ConvOps).toBeGreaterThanOrEqual(1);

    const glyphPlus = byName.get("glyph-plus.int8.onnx") as
      | {
          url: string;
          bytes: number;
          sha256: string;
          optional?: boolean;
          graphSignature?: { requiredInputs: string[]; minFp32ConvOps: number };
        }
      | undefined;
    expect(glyphPlus, "Missing glyph-plus.int8.onnx in models.lock.json").toBeDefined();
    expect(glyphPlus!.url).toMatch(
      /^https:\/\/(github\.com\/.+\/releases\/download\/.+|raw\.githubusercontent\.com\/NikitHamal\/pebble-lantern\/[0-9a-f]{40}\/models\/.+)/
    );
    expect(glyphPlus!.bytes).toBe(30_547_261);
    expect(glyphPlus!.sha256).toBe("9ad9d81fd0fd3ac291fcce2980324169bd82ddda4975733dcb1ed613ebbdceec");
    expect(glyphPlus!.optional).toBe(true);
    expect(glyphPlus!.graphSignature?.requiredInputs).toEqual(["image", "widths"]);
    expect(glyphPlus!.graphSignature?.minFp32ConvOps).toBeGreaterThanOrEqual(1);

    const det = byName.get("det.onnx") as {
      graphSignature?: { requiredInputs: string[]; minFp32ConvOps: number };
    };
    expect(det.graphSignature?.requiredInputs).toEqual(["x"]);
    expect(det.graphSignature?.minFp32ConvOps).toBeGreaterThanOrEqual(1);
  });

  it("preserves strict byte-length, SHA-256, and ONNX graph-signature verification in scripts/setup-assets.mjs", () => {
    const script = readFileSync(resolve(ROOT, "scripts/setup-assets.mjs"), "utf8");
    expect(script).toContain('createHash("sha256")');
    expect(script).toContain("buffer?.length === asset.bytes");
    expect(script).toContain("--verify");
    expect(script).toContain("assertOnnxGraphSignature");
    expect(script).toContain("DEFAULT_GLYPH_CORE_SIGNATURE");
    expect(script).toContain("DEFAULT_GLYPH_PLUS_SIGNATURE");
    expect(script).toContain("DEFAULT_DET_SIGNATURE");
  });
});
