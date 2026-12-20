import { describe, expect, it } from "vitest";
import { boundedSize, LIMITS, validateFile } from "../limits";

describe("resource limits", () => {
  describe("validateFile", () => {
    it("rejects empty files", () => {
      expect(() => validateFile({ size: 0 })).toThrow(/empty/i);
    });

    it("accepts files up to the fileBytes limit", () => {
      expect(() => validateFile({ size: 1 })).not.toThrow();
      expect(() => validateFile({ size: LIMITS.fileBytes })).not.toThrow();
    });

    it("rejects files larger than fileBytes", () => {
      expect(() => validateFile({ size: LIMITS.fileBytes + 1 })).toThrow(/50 MB/i);
    });
  });

  describe("boundedSize", () => {
    it("preserves dimensions already within side and pixel limits", () => {
      expect(boundedSize(1309, 1852)).toEqual({ width: 1309, height: 1852 });
    });

    it("clamps oversized square dimensions by maxPixels and maxSide", () => {
      const size = boundedSize(22000, 22000);
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(LIMITS.renderSide);
      expect(size.width * size.height).toBeLessThanOrEqual(LIMITS.renderPixels);
      expect(size).toEqual({ width: 2000, height: 2000 });
    });

    it("clamps long aspect ratios by maxSide", () => {
      const size = boundedSize(10000, 100);
      expect(size.width).toBeLessThanOrEqual(LIMITS.renderSide);
      expect(size.width * size.height).toBeLessThanOrEqual(LIMITS.renderPixels);
      expect(size.width).toBe(2400);
      expect(size.height).toBe(24);
    });

    it("rejects zero, negative, NaN, and infinite dimensions", () => {
      expect(() => boundedSize(0, 100)).toThrow(/Invalid image dimensions/i);
      expect(() => boundedSize(100, 0)).toThrow(/Invalid image dimensions/i);
      expect(() => boundedSize(-10, 100)).toThrow(/Invalid image dimensions/i);
      expect(() => boundedSize(Number.NaN, 100)).toThrow(/Invalid image dimensions/i);
      expect(() => boundedSize(Number.POSITIVE_INFINITY, 100)).toThrow(/Invalid image dimensions/i);
    });
  });
});
