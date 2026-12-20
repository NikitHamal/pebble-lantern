export const CACHE_NAME = "glyph-ocr-v1-preview-assets";
export const MODEL_FILE = "glyph-core.int8.onnx";
export const CHARSET_FILE = "charset.json";
export const DET_FILE = "det.onnx";
export const MANIFEST_FILE = "manifest.json";
export const REQUIRED_MODEL_FILES = [MODEL_FILE, CHARSET_FILE, DET_FILE] as const;

export type ModelManifest = {
  version: string;
  assets: Record<string, string>;
};

function isValidManifest(value: unknown): value is ModelManifest {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (typeof record.version !== "string" || !record.version) return false;
  if (!record.assets || typeof record.assets !== "object") return false;
  const assets = record.assets as Record<string, unknown>;
  return Object.values(assets).every((digest) => typeof digest === "string" && digest.length > 0);
}

export function appendVersionQuery(assetUrl: string, digest?: string): string {
  if (!digest) return assetUrl;
  const parsed = new URL(assetUrl);
  parsed.searchParams.set("v", digest);
  return parsed.href;
}

export async function loadModelManifest(baseUrl: string): Promise<ModelManifest | null> {
  const modelsBase = new URL("models/", baseUrl).href;
  const manifestUrl = modelsBase + MANIFEST_FILE;
  const hasCache = typeof caches !== "undefined";

  try {
    const res = await fetch(manifestUrl, { cache: "no-cache" });
    if (res.ok) {
      const data = await res.json();
      if (isValidManifest(data)) {
        if (hasCache) {
          try {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(
              manifestUrl,
              new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } })
            );
          } catch {
            // Ignore quota or private-mode cache errors
          }
        }
        return data;
      }
      return null;
    }
    // 404 or other HTTP error means no valid manifest is currently deployed
    return null;
  } catch {
    // Offline/network error: fall back to cached manifest if available
    if (hasCache) {
      try {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(manifestUrl);
        if (hit) {
          const data = await hit.json();
          if (isValidManifest(data)) return data;
        }
      } catch {
        // CacheStorage disabled in private mode
      }
    }
    return null;
  }
}

export async function pruneStaleAssetEntries(
  cache: Cache,
  baseAssetUrl: string,
  activeUrl: string
): Promise<void> {
  const target = new URL(baseAssetUrl);
  const keys = await cache.keys();
  await Promise.all(
    keys
      .filter((req) => {
        if (req.url === activeUrl) return false;
        try {
          const parsed = new URL(req.url);
          return parsed.origin === target.origin && parsed.pathname === target.pathname;
        } catch {
          return false;
        }
      })
      .map((req) => cache.delete(req))
  );
}

export async function fetchVersionedAsset(
  baseUrl: string,
  fileName: string,
  manifest: ModelManifest | null,
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const modelsBase = new URL("models/", baseUrl).href;
  const baseAssetUrl = modelsBase + fileName;
  const digest = manifest?.assets[fileName];
  const versionedUrl = appendVersionQuery(baseAssetUrl, digest);
  const hasCache = typeof caches !== "undefined";

  if (hasCache) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(versionedUrl);
      if (hit) {
        return { buffer: await hit.arrayBuffer(), fromCache: true };
      }
    } catch {
      // CacheStorage disabled in private mode; fall through to network
    }
  }

  const res = await fetch(versionedUrl);
  if (!res.ok) throw new Error(`Failed to fetch ${fileName} (${res.status})`);

  const total = Number(res.headers.get("content-length") || 0);
  let buffer: ArrayBuffer;

  if (res.body && total > 0 && onProgress) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    let lastEmit = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        const now = performance.now();
        if (now - lastEmit > 80 || loaded >= total) {
          lastEmit = now;
          onProgress(loaded, total);
        }
      }
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    buffer = merged.buffer;
  } else {
    buffer = await res.arrayBuffer();
  }

  if (hasCache) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const contentType = fileName.endsWith(".json") ? "application/json" : "application/octet-stream";
      await cache.put(versionedUrl, new Response(buffer.slice(0), { headers: { "Content-Type": contentType } }));
      await pruneStaleAssetEntries(cache, baseAssetUrl, versionedUrl);
    } catch {
      // Ignore quota or private-mode cache errors
    }
  }

  return { buffer, fromCache: false };
}

export async function areAllModelsCached(baseUrl: string, manifest: ModelManifest | null): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    const cache = await caches.open(CACHE_NAME);
    const modelsBase = new URL("models/", baseUrl).href;
    const urls: string[] = [];
    for (const fileName of REQUIRED_MODEL_FILES) {
      if (manifest) {
        const digest = manifest.assets[fileName];
        if (!digest) return false;
        urls.push(appendVersionQuery(modelsBase + fileName, digest));
      } else {
        urls.push(modelsBase + fileName);
      }
    }
    const hits = await Promise.all(urls.map((url) => cache.match(url)));
    return hits.every(Boolean);
  } catch {
    return false;
  }
}
