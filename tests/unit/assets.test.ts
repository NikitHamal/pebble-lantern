import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CACHE_NAME, checkCached, fetchCached, verifyAsset } from "../../src/lib/assets";
import manifest from "../../models.lock.json";

afterEach(() => vi.unstubAllGlobals());

describe("assets SHA-256 verification and caching", () => {
  it("derives CACHE_NAME from the SHA-256 prefixes in models.lock.json", () => {
    const expected =
      "glyph-ocr-" + manifest.assets.map((asset) => asset.sha256.slice(0, 12)).join("-");
    expect(CACHE_NAME).toBe(expected);
  });

  it("rejects truncated assets", async () => {
    await expect(verifyAsset(new ArrayBuffer(1), "charset.json")).rejects.toThrow("Invalid model asset");
  });

  it("rejects tampered assets with the correct byte count", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const item = manifest.assets.find((a) => a.name === "charset.json")!;
    await expect(verifyAsset(new ArrayBuffer(item.bytes), item.name)).rejects.toThrow("integrity");
  });

  it("surfaces an HTTPS error when crypto.subtle is unavailable", async () => {
    vi.stubGlobal("crypto", {});
    const item = manifest.assets.find((a) => a.name === "charset.json")!;
    await expect(verifyAsset(new ArrayBuffer(item.bytes), item.name)).rejects.toThrow(
      "requires HTTPS or localhost"
    );
  });

  it("verifies all three assets in checkCached and returns false when det.onnx is missing", async () => {
    const byUrl = new Map<string, Response>();
    for (const asset of manifest.assets) {
      if (asset.name === "det.onnx") continue;
      byUrl.set(
        "https://example.test/models/" + asset.name,
        new Response("", { headers: { "X-Glyph-SHA256": asset.sha256 } })
      );
    }
    vi.stubGlobal("caches", {
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => byUrl.get(url)),
      })),
    });
    expect(await checkCached("https://example.test/")).toBe(false);

    const det = manifest.assets.find((a) => a.name === "det.onnx")!;
    byUrl.set(
      "https://example.test/models/det.onnx",
      new Response("", { headers: { "X-Glyph-SHA256": det.sha256 } })
    );
    expect(await checkCached("https://example.test/")).toBe(true);
  });

  it("does not claim cache availability when storage is blocked or caches is undefined", async () => {
    vi.stubGlobal("caches", { open: () => Promise.reject(new Error("blocked")) });
    expect(await checkCached("https://example.test/")).toBe(false);

    vi.stubGlobal("caches", undefined);
    expect(await checkCached("https://example.test/")).toBe(false);
  });

  it("handles failed downloads with an actionable error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("missing", { status: 404 }))
    );
    await expect(fetchCached("https://example.test/models/charset.json")).rejects.toThrow(
      "Check your connection"
    );
  });

  it("rejects corrupt cache entries and replaces them with a verified download", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const bytes = new Uint8Array(readFileSync("tests/fixtures/charset.preview.json"));
    const cache = {
      match: vi.fn(async () => new Response("corrupt")),
      delete: vi.fn(async () => true),
      put: vi.fn(async () => {}),
    };
    vi.stubGlobal("caches", { open: vi.fn(async () => cache) });
    const download = vi.fn(async () => new Response(bytes));
    vi.stubGlobal("fetch", download);

    const result = await fetchCached("https://example.test/models/charset.json");
    expect(cache.delete).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledOnce();
    expect(cache.put).toHaveBeenCalledOnce();
    expect(result.fromCache).toBe(false);
    await expect(verifyAsset(result.buffer, "charset.json")).resolves.toBeDefined();
  });

  it("permits verified inference when quota prevents a cache write", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const bytes = new Uint8Array(readFileSync("tests/fixtures/charset.preview.json"));
    vi.stubGlobal("caches", {
      open: async () => ({
        match: async () => undefined,
        put: async () => {
          throw new Error("quota");
        },
      }),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(bytes))
    );
    await expect(fetchCached("https://example.test/models/charset.json")).resolves.toMatchObject({
      fromCache: false,
    });
    expect(await checkCached("https://example.test/")).toBe(false);
  });

  it("falls back to verified network fetch when caches API is unavailable", async () => {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("caches", undefined);
    const bytes = new Uint8Array(readFileSync("tests/fixtures/charset.preview.json"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(bytes))
    );
    const result = await fetchCached("https://example.test/models/charset.json");
    expect(result.fromCache).toBe(false);
    expect(result.buffer.byteLength).toBe(bytes.byteLength);
  });
});
