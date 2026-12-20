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
            commercial_eligible?: boolean;
            provenance_summary?: Record<string, unknown>;
          }
        | undefined;
      expect(entry, `Missing ${required} in models.lock.json`).toBeDefined();
      expect(entry!.url).toMatch(/^https:\/\/github\.com\/.+\/releases\/download\/.+/);
      expect(Number.isInteger(entry!.bytes) && entry!.bytes > 0).toBe(true);
      expect(entry!.sha256).toMatch(/^[0-9a-f]{64}$/);
      if (required === "glyph-core.int8.onnx" || required === "charset.json") {
        expect(typeof entry!.commercial_eligible).toBe("boolean");
        expect(entry!.provenance_summary).toBeDefined();
        expect(typeof entry!.provenance_summary).toBe("object");
        expect(Object.keys(entry!.provenance_summary!).length).toBeGreaterThan(0);
      }
    }
  });

  it("preserves strict byte-length and SHA-256 verification in scripts/setup-assets.mjs", () => {
    const script = readFileSync(resolve(ROOT, "scripts/setup-assets.mjs"), "utf8");
    expect(script).toContain('createHash("sha256")');
    expect(script).toContain("buffer?.length === asset.bytes");
    expect(script).toContain("--verify");
  });
});
