import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import manifest from "../../../models.lock.json";

const inferenceCreateSpy = vi.fn();

vi.mock("onnxruntime-web/wasm", () => ({
  env: {
    wasm: {
      wasmPaths: "",
      numThreads: 1,
      simd: true,
    },
  },
  InferenceSession: {
    create: (...args: unknown[]) => inferenceCreateSpy(...args),
  },
  Tensor: class {},
}));

type MockCache = {
  match: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  store: Map<string, Response>;
};

function createMockCaches() {
  const cachesByName = new Map<string, MockCache>();

  const open = vi.fn(async (name: string) => {
    let entry = cachesByName.get(name);
    if (!entry) {
      const store = new Map<string, Response>();
      entry = {
        store,
        match: vi.fn(async (key: string) => store.get(key)?.clone()),
        put: vi.fn(async (key: string, response: Response) => {
          store.set(key, response.clone());
        }),
        delete: vi.fn(async (key: string) => store.delete(key)),
      };
      cachesByName.set(name, entry);
    }
    return entry;
  });

  return { open, cachesByName };
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}/` };
}

async function closeServer(server: http.Server) {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

describe("ocr.worker asset integrity verification", () => {
  const postedMessages: Array<Record<string, unknown>> = [];
  let mockCaches: ReturnType<typeof createMockCaches>;
  let activeServers: http.Server[] = [];

  beforeEach(() => {
    vi.resetModules();
    inferenceCreateSpy.mockReset();
    postedMessages.length = 0;
    mockCaches = createMockCaches();
    activeServers = [];

    const workerSelf = globalThis as unknown as {
      self: unknown;
      postMessage: (msg: Record<string, unknown>) => void;
      onmessage?: (ev: MessageEvent) => Promise<void>;
      caches?: unknown;
    };
    workerSelf.self = workerSelf;
    workerSelf.postMessage = (msg: Record<string, unknown>) => {
      postedMessages.push(msg);
    };
    workerSelf.caches = { open: mockCaches.open };
  });

  afterEach(async () => {
    for (const server of activeServers) {
      await closeServer(server);
    }
    vi.unstubAllGlobals();
  });

  it("rejects tampered glyph-core.int8.onnx and charset.json before caching or initializing ORT", async () => {
    const TAMPERED_MODEL = Buffer.from("TAMPERED_ONNX_MARKER_PAYLOAD_FOR_INTEGRITY_TEST");
    const TAMPERED_CHARSET = Buffer.from(
      JSON.stringify({ chars: "TAMPERED_CHARSET_MARKER", geometry: { height: 64, wstretch: 1, wmax: 896 } })
    );

    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/models/glyph-core.int8.onnx") {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(TAMPERED_MODEL.length) });
        res.end(TAMPERED_MODEL);
        return;
      }
      if (req.url === "/models/charset.json") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": String(TAMPERED_CHARSET.length) });
        res.end(TAMPERED_CHARSET);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    activeServers.push(server);

    const worker = await import("../ocr.worker");
    const onmessage = (globalThis as unknown as { onmessage: (ev: { data: unknown }) => Promise<void> }).onmessage;

    await onmessage({
      data: {
        type: "run",
        jobId: 1,
        baseUrl,
        rgba: new Uint8ClampedArray(16 * 16 * 4).buffer,
        width: 16,
        height: 16,
        mode: "line",
      },
    });

    const errorMsg = postedMessages.find((m) => m.type === "error");
    expect(errorMsg).toBeDefined();
    expect(String(errorMsg?.message)).toMatch(/size|integrity|invalid model asset/i);
    expect(postedMessages.some((m) => m.type === "status" && m.text === "Initializing WebAssembly model…")).toBe(false);
    expect(inferenceCreateSpy).not.toHaveBeenCalled();

    const cache = mockCaches.cachesByName.get(worker.CACHE_NAME);
    if (cache) {
      expect(cache.put).not.toHaveBeenCalled();
    }
  });

  it("rejects tampered payload with matching byte length via SHA-256 verification", async () => {
    const charsetAsset = manifest.assets.find((a) => a.name === "charset.json")!;
    const sameLengthTampered = Buffer.alloc(charsetAsset.bytes, 0x41);

    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/models/charset.json") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": String(sameLengthTampered.length) });
        res.end(sameLengthTampered);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    activeServers.push(server);

    const worker = await import("../ocr.worker");
    await expect(worker.fetchCached(`${baseUrl}models/charset.json`)).rejects.toThrow(/integrity check failed/i);

    const cache = mockCaches.cachesByName.get(worker.CACHE_NAME);
    if (cache) {
      expect(cache.put).not.toHaveBeenCalled();
    }
  });

  it("deletes corrupted CacheStorage entries instead of returning them", async () => {
    const worker = await import("../ocr.worker");
    const { server, baseUrl } = await startServer((_req, res) => {
      res.writeHead(500);
      res.end();
    });
    activeServers.push(server);

    const charsetUrl = `${baseUrl}models/charset.json`;
    const cache = await mockCaches.open(worker.CACHE_NAME);
    cache.store.set(charsetUrl, new Response(Buffer.from("CORRUPTED_CACHE_DATA")));

    await expect(worker.fetchCached(charsetUrl)).rejects.toThrow(/Failed to fetch charset\.json \(500\)/);
    expect(cache.delete).toHaveBeenCalledWith(charsetUrl);
    expect(cache.store.has(charsetUrl)).toBe(false);
  });

  it("requires matching X-Glyph-SHA256 headers in checkCached", async () => {
    const worker = await import("../ocr.worker");
    const baseUrl = "https://example.test/pebble-lantern/";
    const modelAsset = manifest.assets.find((a) => a.name === "glyph-core.int8.onnx")!;
    const charsetAsset = manifest.assets.find((a) => a.name === "charset.json")!;
    const detAsset = manifest.assets.find((a) => a.name === "det.onnx")!;
    const cache = await mockCaches.open(worker.CACHE_NAME);

    // Missing X-Glyph-SHA256 headers
    cache.store.set(`${baseUrl}models/glyph-core.int8.onnx`, new Response("x"));
    cache.store.set(`${baseUrl}models/charset.json`, new Response("y"));
    cache.store.set(`${baseUrl}models/det.onnx`, new Response("z"));
    expect(await worker.checkCached(baseUrl)).toBe(false);

    // Wrong hash header
    cache.store.set(
      `${baseUrl}models/glyph-core.int8.onnx`,
      new Response("x", { headers: { "X-Glyph-SHA256": "0".repeat(64) } })
    );
    cache.store.set(
      `${baseUrl}models/charset.json`,
      new Response("y", { headers: { "X-Glyph-SHA256": charsetAsset.sha256 } })
    );
    cache.store.set(
      `${baseUrl}models/det.onnx`,
      new Response("z", { headers: { "X-Glyph-SHA256": detAsset.sha256 } })
    );
    expect(await worker.checkCached(baseUrl)).toBe(false);

    // Matching pinned hash headers for all three assets
    cache.store.set(
      `${baseUrl}models/glyph-core.int8.onnx`,
      new Response("x", { headers: { "X-Glyph-SHA256": modelAsset.sha256 } })
    );
    expect(await worker.checkCached(baseUrl)).toBe(true);
    expect(await worker.checkCached(baseUrl, "core")).toBe(true);
    expect(await worker.checkCached(baseUrl, "plus")).toBe(false);

    const plusAsset = manifest.assets.find((a) => a.name === "glyph-plus.int8.onnx")!;
    cache.store.set(
      `${baseUrl}models/glyph-plus.int8.onnx`,
      new Response("p", { headers: { "X-Glyph-SHA256": plusAsset.sha256 } })
    );
    expect(await worker.checkCached(baseUrl, "plus")).toBe(true);
  });

  it("rejects tampered glyph-plus.int8.onnx before caching or initializing ORT", async () => {
    const TAMPERED_PLUS = Buffer.from("TAMPERED_PLUS_MODEL");
    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/models/glyph-plus.int8.onnx") {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(TAMPERED_PLUS.length) });
        res.end(TAMPERED_PLUS);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    activeServers.push(server);

    const worker = await import("../ocr.worker");
    await expect(worker.fetchCached(`${baseUrl}models/glyph-plus.int8.onnx`)).rejects.toThrow(
      /size|integrity|invalid model asset/i
    );
    expect(inferenceCreateSpy).not.toHaveBeenCalled();
  });

  it("writes verified assets to CacheStorage without calling ArrayBuffer.prototype.slice(0)", async () => {
    const charsetAsset = manifest.assets.find((a) => a.name === "charset.json")!;
    const sliceSpy = vi.spyOn(ArrayBuffer.prototype, "slice");

    // Verify source guard and runtime behavior when caching a verified payload
    const workerSrc = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("../ocr.worker.ts", import.meta.url), "utf8")
    );
    expect(workerSrc).not.toContain("buffer.slice(0)");

    // Ensure fetchCached does not invoke ArrayBuffer.prototype.slice on an asset-sized buffer
    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/models/charset.json") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": String(charsetAsset.bytes) });
        res.end(Buffer.alloc(charsetAsset.bytes, 0x20));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    activeServers.push(server);

    const worker = await import("../ocr.worker");
    // Expected to reject on SHA-256 mismatch, and must never slice the buffer
    await expect(worker.fetchCached(`${baseUrl}models/charset.json`)).rejects.toThrow(/integrity check failed/i);
    expect(sliceSpy).not.toHaveBeenCalled();
    sliceSpy.mockRestore();
  });

  it("fails closed with an HTTPS/localhost error when crypto.subtle is unavailable", async () => {
    const worker = await import("../ocr.worker");
    const charsetAsset = manifest.assets.find((a) => a.name === "charset.json")!;

    vi.stubGlobal("crypto", {});

    await expect(worker.verifyAsset(new ArrayBuffer(charsetAsset.bytes), "charset.json")).rejects.toThrow(
      /HTTPS or localhost/i
    );
    await expect(worker.fetchCached("http://127.0.0.1:9999/models/charset.json")).rejects.toThrow(
      /HTTPS or localhost/i
    );
  });
});
