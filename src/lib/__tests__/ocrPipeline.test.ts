import { afterEach, describe, expect, it, vi } from "vitest";
import { applyContrastBoost, suppressRedMarks } from "../detect";
import { canvasToBlobUrl, collectBlobUrls, revokeRemovedBlobUrls, type BlobUrlOwner } from "../blobPreview";
import { OcrClient } from "../ocrClient";

/** Reference implementation of the original main-thread contrast loop from App.tsx. */
function baselineContrastLoop(src: Uint8ClampedArray): Uint8ClampedArray {
  const d = new Uint8ClampedArray(src);
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = (d[i + c] - 128) * 1.32 + 132;
      d[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return d;
}

describe("applyContrastBoost", () => {
  it("produces bit-identical RGBA output to the baseline main-thread loop across all 256 values", () => {
    const pixelCount = 256;
    const input = new Uint8ClampedArray(pixelCount * 4);
    for (let i = 0; i < pixelCount; i++) {
      input[i * 4] = i;
      input[i * 4 + 1] = 255 - i;
      input[i * 4 + 2] = (i * 37) & 255;
      input[i * 4 + 3] = (i * 13) & 255; // varied alpha values
    }

    const expected = baselineContrastLoop(input);
    const actual = new Uint8ClampedArray(input);
    applyContrastBoost(actual);

    expect(Array.from(actual)).toEqual(Array.from(expected));
    // Verify alpha channel is completely untouched
    for (let i = 0; i < pixelCount; i++) {
      expect(actual[i * 4 + 3]).toBe(input[i * 4 + 3]);
    }
  });

  it("feeds bit-identical luminance into suppressRedMarks for both blurBoost states", () => {
    const w = 16;
    const h = 16;
    const input = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      input[i * 4] = (i * 19) & 255;
      input[i * 4 + 1] = (i * 43 + 17) & 255;
      input[i * 4 + 2] = (i * 71 + 91) & 255;
      input[i * 4 + 3] = 255;
    }

    const baselineBoosted = baselineContrastLoop(input);
    const workerBoosted = applyContrastBoost(new Uint8ClampedArray(input));

    expect(Array.from(suppressRedMarks(workerBoosted, w, h, false))).toEqual(
      Array.from(suppressRedMarks(baselineBoosted, w, h, false))
    );
    expect(Array.from(suppressRedMarks(workerBoosted, w, h, true))).toEqual(
      Array.from(suppressRedMarks(baselineBoosted, w, h, true))
    );
  });
});

describe("OcrClient.run zero-copy transfer", () => {
  const originalWorker = globalThis.Worker;

  afterEach(() => {
    globalThis.Worker = originalWorker;
    vi.restoreAllMocks();
  });

  it("transfers caller-provided ArrayBuffer directly without slice(0) or getImageData and forwards blurBoost", () => {
    const posted: Array<{ message: unknown; transfer?: Transferable[] }> = [];

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage(message: unknown, transfer?: Transferable[]) {
        posted.push({ message, transfer });
      }
    }

    globalThis.Worker = MockWorker as unknown as typeof Worker;

    const client = new OcrClient();
    const buf = new ArrayBuffer(4 * 4 * 4);
    const sliceSpy = vi.spyOn(buf, "slice");

    const callbacks = {
      onStatus: vi.fn(),
      onLine: vi.fn(),
      onTable: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    };

    client.run({ rgba: buf, width: 4, height: 4, blurBoost: true }, "auto", callbacks, {
      denoise: true,
      suppressStamps: false,
      suppressRed: false,
      deskew: true,
    });

    expect(sliceSpy).not.toHaveBeenCalled();

    const runCall = posted.find(
      (entry) => (entry.message as { type?: string }).type === "run"
    );
    expect(runCall).toBeDefined();
    const msg = runCall!.message as {
      rgba: ArrayBuffer;
      width: number;
      height: number;
      blurBoost: boolean;
      mode: string;
      options?: { suppressStamps?: boolean; suppressRed?: boolean };
    };
    expect(msg.rgba).toBe(buf);
    expect(msg.width).toBe(4);
    expect(msg.height).toBe(4);
    expect(msg.blurBoost).toBe(true);
    expect(msg.options?.suppressStamps).toBe(false);
    expect(runCall!.transfer).toEqual([buf]);

    const buf2 = new ArrayBuffer(4 * 4 * 4);
    client.run({ rgba: buf2, width: 4, height: 4, blurBoost: false }, "auto", callbacks, {
      suppressStamps: true,
    });
    const runCalls = posted.filter(
      (entry) => (entry.message as { type?: string }).type === "run"
    );
    expect((runCalls[1].message as { blurBoost: boolean }).blurBoost).toBe(false);
    expect(
      (runCalls[1].message as { options?: { suppressStamps?: boolean } }).options?.suppressStamps
    ).toBe(true);
    expect(runCalls[1].transfer).toEqual([buf2]);
  });
});

describe("canvasToBlobUrl", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("encodes asynchronously via toBlob and creates an object URL without calling toDataURL", async () => {
    const fakeBlob = new Blob(["jpeg-bytes"], { type: "image/jpeg" });
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:http://localhost/page-1");
    const toDataURL = vi.fn();
    const toBlob = vi.fn((cb: BlobCallback, type?: string, quality?: number) => {
      expect(type).toBe("image/jpeg");
      expect(quality).toBe(0.9);
      queueMicrotask(() => cb(fakeBlob));
    });

    const fakeCanvas = { toBlob, toDataURL } as unknown as HTMLCanvasElement;
    const url = await canvasToBlobUrl(fakeCanvas);

    expect(url).toBe("blob:http://localhost/page-1");
    expect(toBlob).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledWith(fakeBlob);
    expect(toDataURL).not.toHaveBeenCalled();
  });

  it("rejects with a clear error when toBlob returns null", async () => {
    const toBlob = vi.fn((cb: BlobCallback) => {
      queueMicrotask(() => cb(null));
    });
    const fakeCanvas = { toBlob } as unknown as HTMLCanvasElement;

    await expect(canvasToBlobUrl(fakeCanvas)).rejects.toThrow("Failed to encode page preview image.");
  });
});

describe("blob URL lifecycle revocation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("revokes superseded URLs on rescan, removed documents, and unmount while preserving active pages", () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    // Initial state: doc1 has page 1 & page 2 cached, doc2 has page 1 cached
    const state1: BlobUrlOwner[] = [
      {
        liveImageUrl: "blob:http://localhost/doc1-p2",
        pages: {
          1: { imageUrl: "blob:http://localhost/doc1-p1" },
          2: { imageUrl: "blob:http://localhost/doc1-p2" },
        },
      },
      {
        liveImageUrl: "blob:http://localhost/doc2-p1",
        pages: {
          1: { imageUrl: "blob:http://localhost/doc2-p1" },
        },
      },
    ];
    let tracked = collectBlobUrls(state1);
    expect(tracked.size).toBe(3);

    // Rescan doc1 page 1 -> new URL replaces old doc1-p1, doc1-p2 remains valid
    const state2: BlobUrlOwner[] = [
      {
        liveImageUrl: "blob:http://localhost/doc1-p1-rescan",
        pages: {
          1: { imageUrl: "blob:http://localhost/doc1-p1-rescan" },
          2: { imageUrl: "blob:http://localhost/doc1-p2" },
        },
      },
      state1[1],
    ];
    const urls2 = collectBlobUrls(state2);
    const revokedOnRescan = revokeRemovedBlobUrls(tracked, urls2);
    expect(revokedOnRescan).toEqual(["blob:http://localhost/doc1-p1"]);
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/doc1-p1");
    tracked = urls2;

    // Delete doc1 -> both doc1-p1-rescan and doc1-p2 are revoked; doc2-p1 remains valid
    const state3: BlobUrlOwner[] = [state1[1]];
    const urls3 = collectBlobUrls(state3);
    const revokedOnDelete = revokeRemovedBlobUrls(tracked, urls3);
    expect(new Set(revokedOnDelete)).toEqual(
      new Set(["blob:http://localhost/doc1-p1-rescan", "blob:http://localhost/doc1-p2"])
    );
    tracked = urls3;

    // Unmount -> remaining doc2-p1 is revoked
    const revokedOnUnmount = revokeRemovedBlobUrls(tracked, new Set());
    expect(revokedOnUnmount).toEqual(["blob:http://localhost/doc2-p1"]);
    expect(revokeSpy).toHaveBeenCalledTimes(4);
  });
});
