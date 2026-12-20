import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendVersionQuery,
  areAllModelsCached,
  CACHE_NAME,
  CHARSET_FILE,
  DET_FILE,
  fetchVersionedAsset,
  loadModelManifest,
  MODEL_FILE,
  type ModelManifest,
} from "../modelCache";

class MemoryCache {
  readonly store = new Map<string, Response>();

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
    const res = this.store.get(key);
    return res ? res.clone() : undefined;
  }

  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
    this.store.set(key, response.clone());
  }

  async delete(request: RequestInfo | URL): Promise<boolean> {
    const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
    return this.store.delete(key);
  }

  async keys(): Promise<readonly Request[]> {
    return Array.from(this.store.keys(), (url) => new Request(url));
  }
}

class MemoryCacheStorage {
  readonly buckets = new Map<string, MemoryCache>();

  async open(name: string): Promise<Cache> {
    let bucket = this.buckets.get(name);
    if (!bucket) {
      bucket = new MemoryCache();
      this.buckets.set(name, bucket);
    }
    return bucket as unknown as Cache;
  }
}

const BASE_URL = "https://example.github.io/pebble-lantern/";
const MODELS_BASE = "https://example.github.io/pebble-lantern/models/";

const MANIFEST_V1: ModelManifest = {
  version: "v1.0.0",
  assets: {
    [MODEL_FILE]: "aaa111",
    [CHARSET_FILE]: "bbb222",
    [DET_FILE]: "ccc333",
  },
};

const MANIFEST_V2: ModelManifest = {
  version: "v1.1.0",
  assets: {
    [MODEL_FILE]: "ddd444",
    [CHARSET_FILE]: "bbb222",
    [DET_FILE]: "ccc333",
  },
};

describe("modelCache", () => {
  let cacheStorage: MemoryCacheStorage;

  beforeEach(() => {
    cacheStorage = new MemoryCacheStorage();
    vi.stubGlobal("caches", cacheStorage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches models/manifest.json with cache: 'no-cache'", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(MANIFEST_V1), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const manifest = await loadModelManifest(BASE_URL);
    expect(manifest).toEqual(MANIFEST_V1);
    expect(fetchMock).toHaveBeenCalledWith(MODELS_BASE + "manifest.json", { cache: "no-cache" });
  });

  it("caches assets under versioned query URLs and serves subsequent hits from cache", async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const fetchMock = vi.fn(async () => new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await fetchVersionedAsset(BASE_URL, MODEL_FILE, MANIFEST_V1);
    expect(first.fromCache).toBe(false);
    expect(new Uint8Array(first.buffer)).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledWith(appendVersionQuery(MODELS_BASE + MODEL_FILE, "aaa111"));

    const second = await fetchVersionedAsset(BASE_URL, MODEL_FILE, MANIFEST_V1);
    expect(second.fromCache).toBe(true);
    expect(new Uint8Array(second.buffer)).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("downloads updated weights and deletes stale versioned and legacy cache entries on digest change", async () => {
    const bucket = (await cacheStorage.open(CACHE_NAME)) as unknown as MemoryCache;
    const legacyUrl = MODELS_BASE + MODEL_FILE;
    const v1Url = appendVersionQuery(MODELS_BASE + MODEL_FILE, "aaa111");
    const charsetV1Url = appendVersionQuery(MODELS_BASE + CHARSET_FILE, "bbb222");

    await bucket.put(legacyUrl, new Response(new Uint8Array([0])));
    await bucket.put(v1Url, new Response(new Uint8Array([1])));
    await bucket.put(charsetV1Url, new Response(JSON.stringify({ chars: "abc" })));

    const v2Payload = new Uint8Array([9, 8, 7]);
    const fetchMock = vi.fn(async () => new Response(v2Payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await fetchVersionedAsset(BASE_URL, MODEL_FILE, MANIFEST_V2);
    expect(res.fromCache).toBe(false);
    expect(new Uint8Array(res.buffer)).toEqual(v2Payload);

    const keys = Array.from(bucket.store.keys());
    expect(keys).toContain(appendVersionQuery(MODELS_BASE + MODEL_FILE, "ddd444"));
    expect(keys).toContain(charsetV1Url);
    expect(keys).not.toContain(legacyUrl);
    expect(keys).not.toContain(v1Url);
  });

  it("areAllModelsCached returns true only when recognizer, charset, and detector match active manifest digests", async () => {
    const bucket = (await cacheStorage.open(CACHE_NAME)) as unknown as MemoryCache;

    await bucket.put(appendVersionQuery(MODELS_BASE + MODEL_FILE, "aaa111"), new Response("m"));
    await bucket.put(appendVersionQuery(MODELS_BASE + CHARSET_FILE, "bbb222"), new Response("c"));

    // Missing det.onnx must return false
    expect(await areAllModelsCached(BASE_URL, MANIFEST_V1)).toBe(false);

    // Adding det.onnx makes all three match manifest v1
    await bucket.put(appendVersionQuery(MODELS_BASE + DET_FILE, "ccc333"), new Response("d"));
    expect(await areAllModelsCached(BASE_URL, MANIFEST_V1)).toBe(true);

    // When manifest updates to v2 (new MODEL_FILE digest), checkCached must return false
    expect(await areAllModelsCached(BASE_URL, MANIFEST_V2)).toBe(false);
  });

  it("falls back to network without failing when Cache API is unavailable", async () => {
    vi.stubGlobal("caches", undefined);
    const payload = new Uint8Array([42, 43]);
    const fetchMock = vi.fn(async () => new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await areAllModelsCached(BASE_URL, MANIFEST_V1)).toBe(false);
    const res = await fetchVersionedAsset(BASE_URL, MODEL_FILE, MANIFEST_V1);
    expect(res.fromCache).toBe(false);
    expect(new Uint8Array(res.buffer)).toEqual(payload);
  });

  it("falls back to network without failing when Cache API throws in private mode", async () => {
    vi.stubGlobal("caches", {
      open: async () => {
        throw new Error("SecurityError: CacheStorage disabled");
      },
    });
    const payload = new Uint8Array([7, 8]);
    const fetchMock = vi.fn(async () => new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await areAllModelsCached(BASE_URL, MANIFEST_V1)).toBe(false);
    const res = await fetchVersionedAsset(BASE_URL, MODEL_FILE, MANIFEST_V1);
    expect(res.fromCache).toBe(false);
    expect(new Uint8Array(res.buffer)).toEqual(payload);
  });
});
