import manifest from "../../models.lock.json";

export const CACHE_NAME =
  "glyph-ocr-" + manifest.assets.map((asset) => asset.sha256.slice(0, 12)).join("-");

export async function verifyAsset(buffer: ArrayBuffer, name: string) {
  const asset = manifest.assets.find((asset) => asset.name === name);
  if (!asset || buffer.byteLength !== asset.bytes)
    throw new Error("Invalid model asset: " + name + ". Run asset setup or reload to retry.");
  if (!crypto.subtle)
    throw new Error("Model verification requires HTTPS or localhost. Open the secure version of this site.");
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buffer)))
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  if (hash !== asset.sha256)
    throw new Error("Model integrity check failed: " + name + ". Reload to download a verified copy.");
  return asset;
}

export async function fetchCached(
  url: string,
  onProgress?: (loaded: number, total: number) => void
): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const name = new URL(url).pathname.split("/").pop()!;
  const asset = manifest.assets.find((asset) => asset.name === name);
  if (!asset) throw new Error("Unknown model asset.");
  let cache: Cache | undefined;
  try {
    cache = typeof caches !== "undefined" ? await caches.open(CACHE_NAME) : undefined;
    const hit = await cache?.match(url);
    if (hit) {
      const buffer = await hit.arrayBuffer();
      try {
        await verifyAsset(buffer, name);
        return { buffer, fromCache: true };
      } catch {
        await cache?.delete(url);
      }
    }
  } catch {
    /* Storage can be unavailable; verified network inference still works. */
  }
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  } catch (cause) {
    throw new Error("Could not download " + name + ". Check your connection and retry.", { cause });
  }
  if (!response.ok)
    throw new Error(
      "Could not download " + name + " (" + response.status + "). Check your connection and retry."
    );
  const buffer = new Uint8Array(asset.bytes);
  let loaded = 0,
    last = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (loaded + value.length > asset.bytes) throw new Error("Model download exceeds its expected size.");
        buffer.set(value, loaded);
        loaded += value.length;
        if (performance.now() - last > 100 || loaded === asset.bytes) {
          onProgress?.(loaded, asset.bytes);
          last = performance.now();
        }
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > asset.bytes) throw new Error("Model download exceeds its expected size.");
    buffer.set(bytes);
    loaded = bytes.length;
  }
  if (loaded !== asset.bytes)
    throw new Error("The model download was interrupted. Check your connection and retry.");
  await verifyAsset(buffer.buffer, name);
  try {
    await cache?.put(
      url,
      new Response(buffer, {
        headers: {
          "Content-Type": name.endsWith("json") ? "application/json" : "application/octet-stream",
          "X-Glyph-SHA256": asset.sha256,
        },
      })
    );
  } catch {
    /* Quota failures do not stop OCR or claim successful caching. */
  }
  return { buffer: buffer.buffer, fromCache: false };
}

export async function checkCached(baseUrl: string) {
  try {
    if (typeof caches === "undefined") return false;
    const cache = await caches.open(CACHE_NAME);
    const matches = await Promise.all(
      manifest.assets.map(async (asset) => {
        const hit = await cache.match(new URL("models/" + asset.name, baseUrl).href);
        return hit?.headers.get("X-Glyph-SHA256") === asset.sha256;
      })
    );
    return matches.every(Boolean);
  } catch {
    return false;
  }
}
