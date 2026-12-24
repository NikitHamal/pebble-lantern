/// <reference lib="webworker" />

/* Dedicated Web Worker for 100% off-main-thread Glyph OCR inference.
   Handles persistent Cache API storage for model weights, shadow flattening,
   bordered-table detection & gridline erasure, DB text detection, and
   script-aware CTC recognition without ever blocking the browser UI thread. */

import { chain, undoTurn, type Affine } from "./affine";
import * as ort from "onnxruntime-web/wasm";
import manifest from "../../models.lock.json";
import {
  applySoftBlurBoost,
  cropRgba,
  dbBoxes,
  dbInputSize,
  detectSheetCropBox,
  detectTextAxis,
  downsampleRgbaToGray,
  estimateRgbaSkew,
  extractOrientationProbeBoxes,
  flatten,
  mergeBoxes,
  mergeRows,
  readingOrder,
  resizeRegion,
  rotateFloat180,
  rotateGrayOrthogonal,
  rotateRgbaBounded,
  rotateRgbaOrthogonal,
  selectCoarseOrientation,
  shouldSuppressStamps,
  splitTallBoxes,
  splitWideBox,
  suppressChromaticStamps,
  whitenYellowPrint,
  type Box,
  type OrientationProbeScore,
} from "./detect";
import { boundedSize } from "./limits";
import { countTextRows } from "./textRows";
import type { PageRotation } from "./pageRotation";
import { orderRegions } from "./layout";
import { beamDecode, CharLM, ctcAlignSummary, isIllegalDevaTransition } from "./lm";
import {
  borderMedianGrey,
  computeRetryCrop,
  computeSegmentOverlaps,
  decodeAndSummarizeWithProbs,
  DEFAULT_BORDER_FILL,
  DEFAULT_LM_DEVANAGARI_THRESHOLD,
  evaluateDevanagariScriptGate,
  groupWidthBucketsWithPolicy,
  keepLine,
  makeGroups,
  packBatchTensor,
  resolveBatchPolicy,
  REVIEW_CONFIDENCE_THRESHOLD,
  selectRetryResult,
  shouldRetryPadded,
  shouldUseBeamSearch,
  stitchWideSegments,
  UNPADDED_CROP,
  validTimesteps,
  type CropPadding,
  type Groups,
  type LineResult,
} from "./recognition";
import {
  boxInsideTables,
  buildTableDerivedFromCells,
  detectTables,
  type TableCellResult,
  type TableResult,
} from "./table";

export type { LineResult, TableCellResult, TableResult };
export type LayoutMode = "auto" | "notebook" | "line" | "scene";
export type ModelTier = "core" | "plus";
export type RunOptions = {
  denoise?: boolean;
  suppressStamps?: boolean;
  /** @deprecated Legacy alias for stamp/red-margin suppression. */
  suppressRed?: boolean;
  deskew?: boolean;
  autoCrop?: boolean;
  autoOrient?: boolean;
  /** Off for cards: the edges of a plastic sleeve look like the lines of a table. */
  tables?: boolean;
  blurBoost?: boolean;
  useLm?: boolean;
  modelTier?: ModelTier;
};
export type DocBlock = {
  box: Box;
  text: string;
  kind?: "prose" | "table";
};

type Geometry = { height: number; wstretch: number; wmax: number };

type LoadedModel = {
  tier?: ModelTier;
  session: ort.InferenceSession;
  chars: string;
  geo: Geometry;
  groups: Groups;
};

type WorkerIn =
  | { type: "init"; baseUrl: string; modelTier?: ModelTier }
  | { type: "check-tier-cache"; baseUrl: string }
  | { type: "cancel"; jobId: number }
  | {
      type: "run";
      jobId: number;
      baseUrl: string;
      rgba: ArrayBuffer;
      width: number;
      height: number;
      blurBoost?: boolean;
      mode: LayoutMode;
      options?: RunOptions;
    };

type WorkerOut =
  | { type: "cache-status"; cached: boolean }
  | { type: "tier-cache-status"; tiers: Record<ModelTier, boolean> }
  | { type: "status"; jobId: number; text: string; downloadPct?: number | null; cached?: boolean }
  | {
      type: "prepared";
      jobId: number;
      deskewAngle: number;
      width: number;
      height: number;
      rgba: ArrayBuffer;
      cropped?: boolean;
      coarseRotation?: PageRotation;
      toSource: Affine;
    }
  | { type: "line"; jobId: number; line: LineResult }
  | { type: "lines"; jobId: number; lines: LineResult[] }
  | { type: "table"; jobId: number; table: TableResult }
  | { type: "done"; jobId: number; lines: LineResult[]; droppedLines: LineResult[]; tables: TableResult[]; plainText: string; proseText?: string; totalMs: number; cached: boolean }
  | { type: "error"; jobId: number; message: string };

export const CACHE_NAME =
  "glyph-ocr-" + manifest.assets.map((asset) => asset.sha256.slice(0, 12)).join("-");
const CORE_MODEL_FILE = "glyph-core.int8.onnx";
const PLUS_MODEL_FILE = "glyph-plus.int8.onnx";
const CHARSET_FILE = "charset.json";
const DET_FILE = "det.onnx";
const LM_FILE = "ne-char5.lm";
export const LM_BEAM_ALPHA = 0.2;
export const LM_BEAM_BETA = 0.8;
export const LM_BEAM_WIDTH = 10;
export const LM_RETRY_BASE_MS = 5_000;
export const LM_RETRY_MAX_MS = 60_000;
const SHA256_HEADER = "X-Glyph-SHA256";
const MODEL_FILE_BY_TIER: Record<ModelTier, string> = {
  core: CORE_MODEL_FILE,
  plus: PLUS_MODEL_FILE,
};
const MODEL_LABEL_BY_TIER: Record<ModelTier, string> = {
  core: "Glyph Core",
  plus: "Glyph Plus",
};
const DEFAULT_MODEL_BYTES_BY_TIER: Record<ModelTier, number> = {
  core: 6_437_634,
  plus: 30_547_261,
};
const DET_BYTES = manifest.assets.find((entry) => entry.name === DET_FILE)?.bytes ?? 2_429_873;

function normalizeModelTier(tier?: ModelTier): ModelTier {
  return tier === "plus" ? "plus" : "core";
}

export function modelFileForTier(tier?: ModelTier): string {
  return MODEL_FILE_BY_TIER[normalizeModelTier(tier)];
}

function modelBytesForTier(tier?: ModelTier): number {
  const normalized = normalizeModelTier(tier);
  const fileName = MODEL_FILE_BY_TIER[normalized];
  return manifest.assets.find((entry) => entry.name === fileName)?.bytes ?? DEFAULT_MODEL_BYTES_BY_TIER[normalized];
}

class SecureContextRequiredError extends Error {}

export async function verifyAsset(buffer: ArrayBuffer, name: string) {
  const asset = manifest.assets.find((entry) => entry.name === name);
  if (!asset || buffer.byteLength !== asset.bytes) {
    throw new Error(`Invalid model asset: ${name}. Run asset setup or reload to retry.`);
  }
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new SecureContextRequiredError(
      "Model verification requires HTTPS or localhost. Open the secure version of this site."
    );
  }
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  const hash = Array.from(new Uint8Array(digest))
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  if (hash !== asset.sha256) {
    throw new Error(`Model integrity check failed: ${name}. Reload to download a verified copy.`);
  }
  return asset;
}

type AssetDownloadState = {
  loaded: number;
  total: number;
  active: boolean;
  done: boolean;
};

class DownloadProgressTracker {
  private assets = new Map<string, AssetDownloadState>();
  private maxPct = 0;

  register(key: string, expectedBytes: number) {
    const existing = this.assets.get(key);
    if (existing && !existing.done) return;
    this.assets.set(key, { loaded: 0, total: Math.max(0, expectedBytes), active: true, done: false });
  }

  update(key: string, loaded: number, total: number): { loaded: number; total: number; pct: number; multi: boolean } {
    const safeTotal = Math.max(total, loaded, 1);
    const entry = this.assets.get(key);
    if (entry) {
      entry.loaded = Math.min(loaded, safeTotal);
      entry.total = safeTotal;
      entry.active = true;
      entry.done = false;
    } else {
      this.assets.set(key, { loaded: Math.min(loaded, safeTotal), total: safeTotal, active: true, done: false });
    }
    let sumLoaded = 0;
    let sumTotal = 0;
    for (const item of this.assets.values()) {
      sumLoaded += item.loaded;
      sumTotal += item.total;
    }
    const rawPct = sumTotal > 0 ? Math.min(100, Math.round((sumLoaded / sumTotal) * 100)) : 0;
    this.maxPct = Math.max(this.maxPct, rawPct);
    return { loaded: sumLoaded, total: sumTotal, pct: this.maxPct, multi: this.assets.size > 1 };
  }

  complete(key: string, fromCache: boolean): boolean {
    const entry = this.assets.get(key);
    if (entry) {
      if (fromCache) {
        this.assets.delete(key);
      } else {
        entry.loaded = entry.total;
        entry.active = false;
        entry.done = true;
      }
    }
    const allDone = !this.hasActiveDownloads();
    if (allDone) this.reset();
    return allDone;
  }

  fail(key: string): boolean {
    this.assets.delete(key);
    const allDone = !this.hasActiveDownloads();
    if (allDone) this.reset();
    return allDone;
  }

  hasActiveDownloads(): boolean {
    for (const entry of this.assets.values()) {
      if (entry.active && !entry.done) return true;
    }
    return false;
  }

  reset() {
    this.assets.clear();
    this.maxPct = 0;
  }
}

let configuredOrt = false;
let loadedModelTier: ModelTier | null = null;
let modelPromise: Promise<LoadedModel> | null = null;
let detectorPromise: Promise<ort.InferenceSession> | null = null;
let lmPromise: Promise<CharLM | null> | null = null;
let lmFailureCount = 0;
let lmRetryAfter = 0;
let latestJobId = 0;
const downloadProgress = new DownloadProgressTracker();

function post(msg: WorkerOut, transfer?: Transferable[]) {
  const scope = self as unknown as DedicatedWorkerGlobalScope;
  if (transfer && transfer.length > 0) {
    scope.postMessage(msg, transfer);
  } else {
    scope.postMessage(msg);
  }
}

function deskewRgbaForWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  angleDeg: number
): { rgba: Uint8ClampedArray; width: number; height: number } {
  if (typeof OffscreenCanvas !== "undefined" && typeof ImageData !== "undefined") {
    try {
      const rad = (angleDeg * Math.PI) / 180;
      const rotW = Math.ceil(width * Math.abs(Math.cos(rad)) + height * Math.abs(Math.sin(rad)));
      const rotH = Math.ceil(width * Math.abs(Math.sin(rad)) + height * Math.abs(Math.cos(rad)));
      const bounded = boundedSize(rotW, rotH);
      const outW = bounded.width;
      const outH = bounded.height;
      const drawScale = Math.min(1, outW / rotW, outH / rotH);

      const src = new OffscreenCanvas(width, height);
      const sctx = src.getContext("2d");
      const dst = new OffscreenCanvas(outW, outH);
      const dctx = dst.getContext("2d", { willReadFrequently: true });
      if (sctx && dctx) {
        sctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
        dctx.fillStyle = "#ffffff";
        dctx.fillRect(0, 0, outW, outH);
        dctx.save();
        dctx.translate(outW / 2, outH / 2);
        if (drawScale < 1) {
          dctx.scale(drawScale, drawScale);
        }
        dctx.rotate(rad);
        dctx.drawImage(src, -width / 2, -height / 2);
        dctx.restore();
        const outData = dctx.getImageData(0, 0, outW, outH).data;
        src.width = 0;
        src.height = 0;
        dst.width = 0;
        dst.height = 0;
        return { rgba: outData, width: outW, height: outH };
      }
      src.width = 0;
      src.height = 0;
      dst.width = 0;
      dst.height = 0;
    } catch {
      // Fall through to typed-array rotation
    }
  }
  return rotateRgbaBounded(rgba, width, height, angleDeg, 255);
}

function configureOrt(baseUrl: string) {
  if (configuredOrt) return;
  const ortBase = new URL("ort/", baseUrl).href;
  ort.env.wasm.wasmPaths = ortBase;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.simd = true;
  configuredOrt = true;
}

export async function fetchCached(
  url: string,
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const name = new URL(url).pathname.split("/").pop() ?? "";
  const asset = manifest.assets.find((entry) => entry.name === name);
  if (!asset) {
    throw new Error(`Unknown model asset: ${name}`);
  }

  let cache: Cache | undefined;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) {
        const buffer = await hit.arrayBuffer();
        try {
          await verifyAsset(buffer, name);
          return { buffer, fromCache: true };
        } catch (err) {
          if (err instanceof SecureContextRequiredError) throw err;
          await cache.delete(url);
        }
      }
    } catch (err) {
      if (err instanceof SecureContextRequiredError) throw err;
      // CacheStorage disabled in private mode; fall through to network
    }
  }

  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new SecureContextRequiredError(
      "Model verification requires HTTPS or localhost. Open the secure version of this site."
    );
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${name} (${res.status})`);

  const merged = new Uint8Array(asset.bytes);
  let loaded = 0;

  if (res.body) {
    const reader = res.body.getReader();
    let lastEmit = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          if (loaded + value.byteLength > asset.bytes) {
            throw new Error(`Invalid model asset size: ${name} exceeds expected ${asset.bytes} bytes.`);
          }
          merged.set(value, loaded);
          loaded += value.byteLength;
          if (onProgress) {
            const now = performance.now();
            if (now - lastEmit > 80 || loaded >= asset.bytes) {
              lastEmit = now;
              onProgress(loaded, asset.bytes);
            }
          }
        }
      }
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    } finally {
      reader.releaseLock();
    }
  } else {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > asset.bytes) {
      throw new Error(`Invalid model asset size: ${name} exceeds expected ${asset.bytes} bytes.`);
    }
    merged.set(bytes);
    loaded = bytes.byteLength;
  }

  if (loaded !== asset.bytes) {
    throw new Error(
      `Invalid model asset size: ${name} (expected ${asset.bytes} bytes, received ${loaded} bytes).`
    );
  }

  const buffer = merged.buffer;
  await verifyAsset(buffer, name);

  if (cache) {
    try {
      const contentType = name.endsWith(".json") ? "application/json" : "application/octet-stream";
      await cache.put(
        url,
        new Response(merged, {
          headers: {
            "Content-Type": contentType,
            [SHA256_HEADER]: asset.sha256,
          },
        })
      );
    } catch {
      // Ignore quota or private-mode cache errors
    }
  }

  return { buffer, fromCache: false };
}

async function releaseLoadedModel(pending: Promise<LoadedModel> | null): Promise<void> {
  if (!pending) return;
  try {
    const loaded = await pending;
    if (typeof loaded.session.release === "function") {
      await loaded.session.release();
    }
  } catch {
    // Ignore errors from previous failed loads or session release
  }
}

async function getModel(baseUrl: string, jobId: number, tier: ModelTier = "core"): Promise<LoadedModel> {
  configureOrt(baseUrl);
  const modelTier = normalizeModelTier(tier);
  if (modelPromise && loadedModelTier === modelTier) {
    return modelPromise;
  }

  const previousModelPromise = modelPromise;
  loadedModelTier = modelTier;
  const modelFile = modelFileForTier(modelTier);
  const modelLabel = MODEL_LABEL_BY_TIER[modelTier];
  const modelBytes = modelBytesForTier(modelTier);
  const modelsBase = new URL("models/", baseUrl).href;
  downloadProgress.register(modelFile, modelBytes);

  let pending: Promise<LoadedModel> | null = null;
  pending = (async () => {
    if (previousModelPromise) {
      await releaseLoadedModel(previousModelPromise);
    }
    let modelRes: { buffer: ArrayBuffer; fromCache: boolean } | null = null;
    let charsetRes: { buffer: ArrayBuffer; fromCache: boolean } | null = null;
    [modelRes, charsetRes] = await Promise.all([
      fetchCached(modelsBase + modelFile, (loaded, total) => {
        const progress = downloadProgress.update(modelFile, loaded, total);
        const mb = (progress.loaded / 1e6).toFixed(1);
        const totMb = (progress.total / 1e6).toFixed(1);
        post({
          type: "status",
          jobId: latestJobId || jobId,
          text: progress.multi
            ? `Downloading OCR models (${mb} / ${totMb} MB)…`
            : `Downloading ${modelLabel} (${mb} / ${totMb} MB)…`,
          downloadPct: progress.pct,
        });
      }),
      fetchCached(modelsBase + CHARSET_FILE),
    ]);
    const fromCache = modelRes.fromCache;
    let modelBuffer: ArrayBuffer | null = modelRes.buffer;
    modelRes = null;
    const meta = JSON.parse(new TextDecoder().decode(charsetRes.buffer));
    charsetRes = null;

    const allDownloadsDone = downloadProgress.complete(modelFile, fromCache);
    const text = fromCache ? "Initializing cached model…" : "Initializing WebAssembly model…";
    if (allDownloadsDone) {
      post({
        type: "status",
        jobId: latestJobId || jobId,
        text,
        downloadPct: null,
        cached: await checkCached(baseUrl, modelTier),
      });
    } else {
      post({
        type: "status",
        jobId: latestJobId || jobId,
        text,
      });
    }
    let session: ort.InferenceSession;
    try {
      session = await ort.InferenceSession.create(modelBuffer, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
    } finally {
      modelBuffer = null;
    }
    const g = meta.geometry ?? {};
    return {
      tier: modelTier,
      session,
      chars: meta.chars,
      groups: makeGroups(meta.chars),
      geo: { height: g.height ?? 64, wstretch: g.wstretch ?? 1, wmax: g.wmax ?? 896 },
    };
  })().catch((err) => {
    downloadProgress.fail(modelFile);
    if (modelPromise === pending) {
      modelPromise = null;
      loadedModelTier = null;
    }
    throw err;
  });
  modelPromise = pending;
  return pending;
}

async function getDetector(baseUrl: string, jobId: number, modelTier: ModelTier = "core"): Promise<ort.InferenceSession> {
  configureOrt(baseUrl);
  if (!detectorPromise) {
    const modelsBase = new URL("models/", baseUrl).href;
    downloadProgress.register(DET_FILE, DET_BYTES);
    detectorPromise = (async () => {
      let detRes: { buffer: ArrayBuffer; fromCache: boolean } | null = await fetchCached(
        modelsBase + DET_FILE,
        (loaded, total) => {
          const progress = downloadProgress.update(DET_FILE, loaded, total);
          const mb = (progress.loaded / 1e6).toFixed(1);
          const totMb = (progress.total / 1e6).toFixed(1);
          post({
            type: "status",
            jobId: latestJobId || jobId,
            text: progress.multi
              ? `Downloading OCR models (${mb} / ${totMb} MB)…`
              : `Downloading text detector (${progress.pct}%)…`,
            downloadPct: progress.pct,
          });
        }
      );
      const fromCache = detRes.fromCache;
      let detBuffer: ArrayBuffer | null = detRes.buffer;
      detRes = null;
      const allDownloadsDone = downloadProgress.complete(DET_FILE, fromCache);
      if (allDownloadsDone) {
        post({
          type: "status",
          jobId: latestJobId || jobId,
          text: "Initializing text detector…",
          downloadPct: null,
          cached: await checkCached(baseUrl, modelTier),
        });
      } else {
        post({
          type: "status",
          jobId: latestJobId || jobId,
          text: "Initializing text detector…",
        });
      }
      try {
        return await ort.InferenceSession.create(detBuffer, {
          executionProviders: ["wasm"],
          graphOptimizationLevel: "all",
        });
      } finally {
        detBuffer = null;
      }
    })().catch((err) => {
      downloadProgress.fail(DET_FILE);
      detectorPromise = null;
      throw err;
    });
  }
  return detectorPromise;
}

/** Lazily loads, SHA-256 verifies, caches, and decompresses the optional character LM (GLM1 binary or
 *  legacy JSON) inside the worker. Returns null silently if the asset is absent, fails integrity checks,
 *  or cannot be parsed so callers fall back cleanly to greedy decoding + 4-pass Devanagari orthographic repair.
 *  On transient failure, clears `lmPromise` and applies exponential backoff so later pages can recover
 *  without repeating failed fetches for every line in the same batch. */
export async function getLanguageModel(baseUrl: string): Promise<CharLM | null> {
  const asset = manifest.assets.find((entry) => entry.name === LM_FILE);
  if (!asset) return null;
  if (lmPromise) {
    return lmPromise;
  }
  if (Date.now() < lmRetryAfter) {
    return null;
  }
  const modelsBase = new URL("models/", baseUrl).href;
  let pending: Promise<CharLM | null> | null = null;
  pending = (async (): Promise<CharLM | null> => {
    try {
      const res = await fetchCached(modelsBase + LM_FILE);
      const loaded = await CharLM.fromGzipBuffer(res.buffer);
      lmFailureCount = 0;
      lmRetryAfter = 0;
      return loaded;
    } catch {
      if (lmPromise === pending) {
        lmPromise = null;
      }
      lmFailureCount++;
      const delay = Math.min(LM_RETRY_MAX_MS, LM_RETRY_BASE_MS * Math.pow(2, lmFailureCount - 1));
      lmRetryAfter = Date.now() + delay;
      return null;
    }
  })();
  lmPromise = pending;
  return pending;
}

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

export function rgbaToDbTensor(rgba: Uint8ClampedArray, W: number, H: number, nw: number, nh: number): Float32Array {
  const out = new Float32Array(3 * nh * nw);
  const sx = W / nw;
  const sy = H / nh;
  const plane = nh * nw;
  if (W > nw || H > nh) {
    for (let y = 0; y < nh; y++) {
      const ya = y * sy;
      const yb = ya + sy;
      const iy0 = Math.max(0, Math.min(H - 1, Math.floor(ya)));
      const iy1 = Math.min(H, Math.max(iy0 + 1, Math.ceil(yb)));
      for (let x = 0; x < nw; x++) {
        const xa = x * sx;
        const xb = xa + sx;
        const ix0 = Math.max(0, Math.min(W - 1, Math.floor(xa)));
        const ix1 = Math.min(W, Math.max(ix0 + 1, Math.ceil(xb)));
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let wsum = 0;
        for (let yy = iy0; yy < iy1; yy++) {
          const wy = (yb < yy + 1 ? yb : yy + 1) - (ya > yy ? ya : yy);
          if (wy <= 0) continue;
          const row = yy * W;
          for (let xx = ix0; xx < ix1; xx++) {
            const wx = (xb < xx + 1 ? xb : xx + 1) - (xa > xx ? xa : xx);
            if (wx <= 0) continue;
            const w = wx * wy;
            const off = (row + xx) * 4;
            sr += rgba[off] * w;
            sg += rgba[off + 1] * w;
            sb += rgba[off + 2] * w;
            wsum += w;
          }
        }
        const inv = wsum > 0 ? 1 / (wsum * 255) : 0;
        const idx = y * nw + x;
        out[idx] = (sb * inv - MEAN[0]) / STD[0];
        out[plane + idx] = (sg * inv - MEAN[1]) / STD[1];
        out[2 * plane + idx] = (sr * inv - MEAN[2]) / STD[2];
      }
    }
    return out;
  }
  for (let y = 0; y < nh; y++) {
    const fy = Math.min(H - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = fy | 0;
    const y1 = Math.min(H - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < nw; x++) {
      const fx = Math.min(W - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = fx | 0;
      const x1 = Math.min(W - 1, x0 + 1);
      const wx = fx - x0;

      const i00 = (y0 * W + x0) * 4;
      const i10 = (y0 * W + x1) * 4;
      const i01 = (y1 * W + x0) * 4;
      const i11 = (y1 * W + x1) * 4;

      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const idx = y * nw + x;
      out[idx] = (b / 255 - MEAN[0]) / STD[0];
      out[plane + idx] = (g / 255 - MEAN[1]) / STD[1];
      out[2 * plane + idx] = (r / 255 - MEAN[2]) / STD[2];
    }
  }
  return out;
}

export function grayToDbTensor(gray: ArrayLike<number>, W: number, H: number, nw: number, nh: number): Float32Array {
  const out = new Float32Array(3 * nh * nw);
  const sx = W / nw;
  const sy = H / nh;
  const plane = nh * nw;
  if (W > nw || H > nh) {
    for (let y = 0; y < nh; y++) {
      const ya = y * sy;
      const yb = ya + sy;
      const iy0 = Math.max(0, Math.min(H - 1, Math.floor(ya)));
      const iy1 = Math.min(H, Math.max(iy0 + 1, Math.ceil(yb)));
      for (let x = 0; x < nw; x++) {
        const xa = x * sx;
        const xb = xa + sx;
        const ix0 = Math.max(0, Math.min(W - 1, Math.floor(xa)));
        const ix1 = Math.min(W, Math.max(ix0 + 1, Math.ceil(xb)));
        let s = 0;
        let wsum = 0;
        for (let yy = iy0; yy < iy1; yy++) {
          const wy = (yb < yy + 1 ? yb : yy + 1) - (ya > yy ? ya : yy);
          if (wy <= 0) continue;
          const row = yy * W;
          for (let xx = ix0; xx < ix1; xx++) {
            const wx = (xb < xx + 1 ? xb : xx + 1) - (xa > xx ? xa : xx);
            if (wx <= 0) continue;
            const w = wx * wy;
            s += gray[row + xx] * w;
            wsum += w;
          }
        }
        const v = wsum > 0 ? s / (wsum * 255) : 0;
        const idx = y * nw + x;
        out[idx] = (v - MEAN[0]) / STD[0];
        out[plane + idx] = (v - MEAN[1]) / STD[1];
        out[2 * plane + idx] = (v - MEAN[2]) / STD[2];
      }
    }
    return out;
  }
  for (let y = 0; y < nh; y++) {
    const fy = Math.min(H - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = fy | 0;
    const y1 = Math.min(H - 1, y0 + 1);
    const wy = fy - y0;
    const row0 = y0 * W;
    const row1 = y1 * W;
    for (let x = 0; x < nw; x++) {
      const fx = Math.min(W - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = fx | 0;
      const x1 = Math.min(W - 1, x0 + 1);
      const wx = fx - x0;

      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const v =
        (gray[row0 + x0] * w00 +
          gray[row0 + x1] * w10 +
          gray[row1 + x0] * w01 +
          gray[row1 + x1] * w11) /
        255;

      const idx = y * nw + x;
      out[idx] = (v - MEAN[0]) / STD[0];
      out[plane + idx] = (v - MEAN[1]) / STD[1];
      out[2 * plane + idx] = (v - MEAN[2]) / STD[2];
    }
  }
  return out;
}

/** Clips overlapping DBNet boxes to a table cell's interior as fallback crops when cell ink extraction returns empty. */
export function collectCellFallbackCrops(cellBox: Box, tableDbBoxes: readonly Box[]): Box[] {
  const [cx, cy, cw, ch] = cellBox;
  const ix0 = cx + 1;
  const iy0 = cy + 1;
  const ix1 = cx + cw - 1;
  const iy1 = cy + ch - 1;
  if (ix1 - ix0 < 6 || iy1 - iy0 < 6) return [];

  const matched: Box[] = [];
  for (const box of tableDbBoxes) {
    const [bx, by, bw, bh] = box;
    if (bw <= 0 || bh <= 0) continue;
    const ox0 = Math.max(ix0, bx);
    const oy0 = Math.max(iy0, by);
    const ox1 = Math.min(ix1, bx + bw);
    const oy1 = Math.min(iy1, by + bh);
    const ow = ox1 - ox0;
    const oh = oy1 - oy0;
    if (ow < 6 || oh < 6) continue;
    const bcx = bx + bw / 2;
    const bcy = by + bh / 2;
    const centerInside = bcx >= cx && bcx <= cx + cw && bcy >= cy && bcy <= cy + ch;
    const overlapRatio = (ow * oh) / (bw * bh);
    if (!centerInside && overlapRatio < 0.4) continue;
    matched.push([ox0, oy0, ow, oh]);
  }
  if (matched.length <= 1) return matched;
  return readingOrder(mergeBoxes(matched));
}

export async function detectBoxes(
  det: ort.InferenceSession,
  pixels: Uint8ClampedArray | Uint8Array | Float32Array,
  W: number,
  H: number
): Promise<Box[]> {
  const { nh, nw } = dbInputSize(W, H);
  const input =
    pixels instanceof Uint8ClampedArray && pixels.length === W * H * 4
      ? rgbaToDbTensor(pixels, W, H, nw, nh)
      : grayToDbTensor(pixels, W, H, nw, nh);
  const inputTensor = new ort.Tensor("float32", input, [1, 3, nh, nw]);
  let out: Record<string, ort.Tensor> | null = null;
  try {
    out = await det.run({ [det.inputNames[0]]: inputTensor });
    const pm = out[det.outputNames[0]].data as Float32Array;
    return dbBoxes(pm, nh, nw, W, H);
  } finally {
    inputTensor.dispose?.();
    if (out) {
      for (const tensor of Object.values(out)) {
        tensor?.dispose?.();
      }
    }
  }
}

function otsu(gray: ArrayLike<number>): number {
  const h = new Int32Array(256);
  for (let i = 0; i < gray.length; i++) h[Math.max(0, Math.min(255, gray[i] | 0))]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * h[i];
  let wB = 0, sB = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += h[t];
    if (!wB) continue;
    const wF = gray.length - wB;
    if (!wF) break;
    sB += t * h[t];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

function segmentLinesFallback(gray: ArrayLike<number>, w: number, h: number): Box[] {
  const thr = otsu(gray);
  const ink = new Uint8Array(w * h);
  let dark = 0;
  for (let i = 0; i < w * h; i++) { ink[i] = gray[i] <= thr ? 1 : 0; dark += ink[i]; }
  if (dark > 0.5 * w * h) for (let i = 0; i < ink.length; i++) ink[i] = 1 - ink[i];
  const prof = new Float32Array(h);
  for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) s += ink[y * w + x]; prof[y] = s; }
  const k = Math.max(3, Math.floor(h / 150) | 1);
  const sm = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0, c = 0;
    for (let d = -(k >> 1); d <= k >> 1; d++) { const yy = y + d; if (yy >= 0 && yy < h) { s += prof[yy]; c++; } }
    sm[y] = s / c;
  }
  const thrP = Math.max(1, 0.04 * Math.max(...sm));
  const boxes: Box[] = [];
  let start = -1;
  for (let y = 0; y <= h; y++) {
    const on = y < h && sm[y] > thrP;
    if (on && start < 0) start = y;
    else if (!on && start >= 0) {
      if (y - start >= 8) {
        let x0 = w, x1 = -1;
        for (let yy = start; yy < y; yy++) for (let x = 0; x < w; x++) if (ink[yy * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
        if (x1 >= x0) {
          const p = Math.floor((y - start) * 0.25);
          const y0 = Math.max(0, start - p), y1 = Math.min(h, y + p);
          boxes.push([x0, y0, x1 - x0 + 1, y1 - y0]);
        }
      }
      start = -1;
    }
  }
  return boxes;
}

type InferResult = { text: string; conf: number; score: number; ms: number };

function computeOutWidth(bw: number, bh: number, geo: Geometry): number {
  return Math.max(16, Math.min(geo.wmax, Math.round(((bw * geo.height) / Math.max(1, bh)) * geo.wstretch)));
}

function supportsWidthMask(session: ort.InferenceSession): boolean {
  return session.inputNames.includes("widths");
}

function resolveImageInputName(session: ort.InferenceSession): string {
  if (session.inputNames.includes("image")) return "image";
  return session.inputNames.find((name) => name !== "widths") ?? session.inputNames[0];
}

export async function decodeLogitsWithOptionalBeam(
  slice: Float32Array,
  steps: number,
  K: number,
  m: Pick<LoadedModel, "chars" | "groups">,
  relaxOrtho: boolean,
  getLm?: () => Promise<CharLM | null>,
  useLm?: boolean,
  devanagariThreshold = DEFAULT_LM_DEVANAGARI_THRESHOLD
): Promise<{ text: string; conf: number; score: number }> {
  const greedy = decodeAndSummarizeWithProbs(slice, steps, K, m.groups, m.chars, relaxOrtho);
  const greedyResult = { text: greedy.text, conf: greedy.conf, score: greedy.score };
  if (!getLm || !shouldUseBeamSearch(greedy.conf, useLm)) {
    return greedyResult;
  }
  const gate = evaluateDevanagariScriptGate(
    greedy.probs,
    greedy.ids,
    steps,
    K,
    m.groups,
    devanagariThreshold
  );
  if (!gate.allowLm) {
    return greedyResult;
  }
  const lm = await getLm();
  if (!lm) {
    return greedyResult;
  }
  const logProbs = new Float32Array(steps * K);
  for (let t = 0; t < steps; t++) {
    const base = t * K;
    const norm = greedy.logNorm[t];
    for (let k = 0; k < K; k++) {
      logProbs[base + k] = slice[base + k] - norm;
    }
  }
  const beamText = beamDecode(logProbs, steps, K, m.chars, lm, {
    alpha: LM_BEAM_ALPHA,
    beta: LM_BEAM_BETA,
    beam: LM_BEAM_WIDTH,
    illegalFn: relaxOrtho ? null : isIllegalDevaTransition,
  });
  if (!beamText.trim()) {
    return greedyResult;
  }
  const aligned = ctcAlignSummary(greedy.probs, steps, K, beamText, m.chars);
  return {
    text: beamText,
    conf: aligned.conf > 0 ? aligned.conf : greedy.conf,
    score: Number.isFinite(aligned.score) ? aligned.score : greedy.score,
  };
}

export async function infer(
  m: LoadedModel,
  inp: Float32Array,
  W: number,
  relaxOrtho = false,
  getLm?: () => Promise<CharLM | null>,
  useLm?: boolean
): Promise<InferResult> {
  const H = m.geo.height;
  const inputTensor = new ort.Tensor("float32", inp, [1, 1, H, W]);
  const widthsTensor = supportsWidthMask(m.session)
    ? new ort.Tensor("int64", BigInt64Array.from([BigInt(W)]), [1])
    : null;
  let out: Record<string, ort.Tensor> | null = null;
  try {
    const t0 = performance.now();
    const feeds: Record<string, ort.Tensor> = {
      [resolveImageInputName(m.session)]: inputTensor,
    };
    if (widthsTensor) {
      feeds.widths = widthsTensor;
    }
    out = await m.session.run(feeds);
    const ms = performance.now() - t0;
    const lg = out[m.session.outputNames[0]];
    const [, T, K] = lg.dims;
    const data = lg.data as Float32Array;
    const decoded = await decodeLogitsWithOptionalBeam(data, T, K, m, relaxOrtho, getLm, useLm);
    return { ...decoded, ms };
  } finally {
    inputTensor.dispose?.();
    widthsTensor?.dispose?.();
    if (out) {
      for (const tensor of Object.values(out)) {
        tensor?.dispose?.();
      }
    }
  }
}

export async function inferBatch(
  m: LoadedModel,
  crops: readonly { data: Float32Array; outW: number; relaxOrtho: boolean }[],
  bucketW: number,
  getLm?: () => Promise<CharLM | null>,
  useLm?: boolean
): Promise<InferResult[]> {
  if (crops.length === 0) return [];
  const H = m.geo.height;
  const B = crops.length;
  const packed = packBatchTensor(crops, H, bucketW);
  const inputTensor = new ort.Tensor("float32", packed, [B, 1, H, bucketW]);
  const widthsTensor = supportsWidthMask(m.session)
    ? new ort.Tensor(
        "int64",
        BigInt64Array.from(crops, (crop) => BigInt(crop.outW)),
        [B]
      )
    : null;
  let out: Record<string, ort.Tensor> | null = null;
  try {
    const t0 = performance.now();
    const feeds: Record<string, ort.Tensor> = {
      [resolveImageInputName(m.session)]: inputTensor,
    };
    if (widthsTensor) {
      feeds.widths = widthsTensor;
    }
    out = await m.session.run(feeds);
    const batchMs = performance.now() - t0;
    const lg = out[m.session.outputNames[0]];
    const [, T, K] = lg.dims;
    const data = lg.data as Float32Array;
    const itemStride = T * K;
    const perItemMs = batchMs / B;
    const results: InferResult[] = new Array(B);
    for (let b = 0; b < B; b++) {
      const steps = validTimesteps(T, crops[b].outW);
      const slice = data.subarray(b * itemStride, b * itemStride + steps * K);
      const decoded = await decodeLogitsWithOptionalBeam(slice, steps, K, m, crops[b].relaxOrtho, getLm, useLm);
      results[b] = { ...decoded, ms: perItemMs };
    }
    return results;
  } finally {
    inputTensor.dispose?.();
    widthsTensor?.dispose?.();
    if (out) {
      for (const tensor of Object.values(out)) {
        tensor?.dispose?.();
      }
    }
  }
}

function unionBoxes(boxes: Box[]): Box {
  const rx0 = Math.min(...boxes.map((b) => b[0]));
  const ry0 = Math.min(...boxes.map((b) => b[1]));
  const rx1 = Math.max(...boxes.map((b) => b[0] + b[2]));
  const ry1 = Math.max(...boxes.map((b) => b[1] + b[3]));
  return [rx0, ry0, Math.max(0, rx1 - rx0), Math.max(0, ry1 - ry0)];
}

function intersectBoxes(a: Box, b: Box): Box {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
}

async function recognizeBox(
  m: LoadedModel,
  gray: ArrayLike<number>,
  W: number,
  H: number,
  box: Box,
  isTableCell = false,
  padding: CropPadding = UNPADDED_CROP,
  bounds?: Box,
  getLm?: () => Promise<CharLM | null>,
  useLm?: boolean
): Promise<LineResult> {
  const geoH = m.geo.height;
  const pieces = splitWideBox(gray, W, H, box, m.geo.wmax / (geoH * m.geo.wstretch));
  if (pieces.length > 1) {
    const parts: LineResult[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const pieceBounds = bounds ? intersectBoxes(pieces[i], bounds) : pieces[i];
      parts.push(await recognizeBox(m, gray, W, H, pieces[i], isTableCell, padding, pieceBounds, getLm, useLm));
    }
    const characters = parts.reduce((n, part) => n + Array.from(part.text).length, 0);
    const weightedConf =
      parts.reduce((n, part) => n + part.confidence * Array.from(part.text).length, 0) /
      Math.max(1, characters);
    const weightedRawConf =
      parts.reduce((n, part) => n + (part.rawConfidence ?? part.confidence) * Array.from(part.text).length, 0) /
      Math.max(1, characters);
    const usedPadTta = parts.some((part) => Boolean(part.usedPadTta));
    const finalBoxes = parts.map((part) => part.recognitionBox ?? part.box);
    const recognitionBox = unionBoxes(finalBoxes);
    const overlaps = computeSegmentOverlaps(finalBoxes);
    return {
      box,
      recognitionBox,
      text: stitchWideSegments(
        parts.map((part) => part.text),
        overlaps
      ),
      confidence: weightedConf,
      rawConfidence: weightedRawConf,
      usedPadTta,
      ms: parts.reduce((n, part) => n + part.ms, 0),
      isTableCell,
      review: parts.some((part) => part.review) || weightedConf < REVIEW_CONFIDENCE_THRESHOLD,
    };
  }

  const runCrop = async (
    bx: number,
    by: number,
    bw: number,
    bh: number,
    fill = DEFAULT_BORDER_FILL,
    clipBounds?: Box
  ) => {
    const outW = computeOutWidth(bw, bh, m.geo);
    return infer(m, resizeRegion(gray, W, H, bx, by, bw, bh, outW, geoH, fill, clipBounds), outW, isTableCell, getLm, useLm);
  };
  const [x, y, w, h] = box;
  const r1 = await runCrop(x, y, w, h);
  const rawConfidence = r1.conf;
  let r = r1;
  let recognitionBox: Box = box;
  let usedPadTta = false;
  if (shouldRetryPadded(r1.text, r1.conf, padding)) {
    const effectiveBounds = bounds ? intersectBoxes(box, bounds) : box;
    const retry = computeRetryCrop(box, W, H, padding, effectiveBounds);
    const fill = borderMedianGrey(gray, W, H, retry.clipBounds ?? effectiveBounds);
    const r2 = await runCrop(retry.bx, retry.by, retry.bw, retry.bh, fill, retry.clipBounds);
    const chosen = selectRetryResult({ ...r1, usedPadTta: false }, { ...r2, usedPadTta: true });
    r = chosen;
    usedPadTta = chosen.usedPadTta;
    if (usedPadTta) {
      recognitionBox = retry.paddedBox;
    }
  }
  return {
    box,
    recognitionBox,
    text: r.text.trim(),
    confidence: r.conf,
    rawConfidence,
    usedPadTta,
    ms: r.ms,
    isTableCell,
    review: r.conf < REVIEW_CONFIDENCE_THRESHOLD,
  };
}

/** Detected boxes sit tight on the letters and cut vowel signs above and below them. */
const LINE_MARGIN = { x: 0.12, y: 0.1 };

function withMargin([x, y, w, h]: Box, W: number, H: number, sides: boolean): Box {
  const mx = sides ? LINE_MARGIN.x * h : 0;
  const my = LINE_MARGIN.y * h;
  const x0 = Math.max(0, x - mx);
  const y0 = Math.max(0, y - my);
  return [x0, y0, Math.min(W, x + w + mx) - x0, Math.min(H, y + h + my) - y0];
}

type BatchBoxInput = {
  box: Box;
  isTableCell: boolean;
  padding: CropPadding;
  bounds?: Box;
};

type LeafCrop = {
  leafIdx: number;
  box: Box;
  /** The part of the page given to the model: the box with a little paper around it. */
  crop: Box;
  outW: number;
  isTableCell: boolean;
  padding: CropPadding;
  bounds?: Box;
};

type ParentMeta = {
  box: Box;
  isTableCell: boolean;
  leafIndices: number[];
};

export async function recognizeBoxes(
  m: LoadedModel,
  gray: ArrayLike<number>,
  W: number,
  H: number,
  inputs: readonly BatchBoxInput[],
  jobId: number,
  onProgress?: (completed: number, total: number) => void,
  getLm?: () => Promise<CharLM | null>,
  useLm?: boolean
): Promise<LineResult[] | null> {
  if (inputs.length === 0) return [];
  const geoH = m.geo.height;
  const maxAspect = m.geo.wmax / (geoH * m.geo.wstretch);

  const leaves: LeafCrop[] = [];
  const parents: ParentMeta[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const { box, isTableCell, padding, bounds } = inputs[i];
    const pieces = splitWideBox(gray, W, H, box, maxAspect);
    const leafIndices: number[] = [];
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p];
      const pieceBounds = bounds ? intersectBoxes(piece, bounds) : piece;
      const leafIdx = leaves.length;
      leafIndices.push(leafIdx);
      const crop = isTableCell ? piece : withMargin(piece, W, H, pieces.length === 1);
      leaves.push({
        leafIdx,
        box: piece,
        crop,
        outW: computeOutWidth(crop[2], crop[3], m.geo),
        isTableCell,
        padding,
        bounds: pieceBounds,
      });
    }
    parents.push({ box, isTableCell, leafIndices });
  }

  const leafResults: InferResult[] = new Array(leaves.length);
  const leafRawConf: number[] = new Array(leaves.length);
  const leafUsedPadTta: boolean[] = new Array(leaves.length).fill(false);
  const leafRecognitionBox: Box[] = leaves.map((leaf) => leaf.box);
  const policy = resolveBatchPolicy(m.session, ort);
  const buckets = groupWidthBucketsWithPolicy(leaves, policy);
  let completedLeaves = 0;

  for (const bucket of buckets) {
    if (latestJobId !== jobId) return null;
    const resized = bucket.items.map((leaf) => {
      const [x, y, w, h] = leaf.crop;
      return {
        data: resizeRegion(gray, W, H, x, y, w, h, leaf.outW, geoH, 250),
        outW: leaf.outW,
        relaxOrtho: leaf.isTableCell,
      };
    });
    const batchOut = await inferBatch(m, resized, bucket.width, getLm, useLm);
    if (latestJobId !== jobId) return null;
    for (let i = 0; i < bucket.items.length; i++) {
      const idx = bucket.items[i].leafIdx;
      leafResults[idx] = batchOut[i];
      leafRawConf[idx] = batchOut[i].conf;
    }
    completedLeaves += bucket.items.length;
    onProgress?.(Math.min(inputs.length, Math.ceil((completedLeaves / leaves.length) * inputs.length)), inputs.length);
  }

  const retryItems: {
    leaf: LeafCrop;
    bx: number;
    by: number;
    bw: number;
    bh: number;
    paddedBox: Box;
    clipBounds?: Box;
    outW: number;
  }[] = [];
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    const r = leafResults[i];
    if (shouldRetryPadded(r.text, r.conf, leaf.padding)) {
      const retry = computeRetryCrop(leaf.box, W, H, leaf.padding, leaf.bounds);
      retryItems.push({
        leaf,
        ...retry,
        outW: computeOutWidth(retry.bw, retry.bh, m.geo),
      });
    }
  }

  if (retryItems.length > 0) {
    const retryBuckets = groupWidthBucketsWithPolicy(retryItems, policy);
    for (const bucket of retryBuckets) {
      if (latestJobId !== jobId) return null;
      const resized = bucket.items.map((item) => {
        const fill = borderMedianGrey(gray, W, H, item.clipBounds ?? item.leaf.box);
        return {
          data: resizeRegion(
            gray,
            W,
            H,
            item.bx,
            item.by,
            item.bw,
            item.bh,
            item.outW,
            geoH,
            fill,
            item.clipBounds
          ),
          outW: item.outW,
          relaxOrtho: item.leaf.isTableCell,
        };
      });
      const retryOut = await inferBatch(m, resized, bucket.width, getLm, useLm);
      if (latestJobId !== jobId) return null;
      for (let i = 0; i < bucket.items.length; i++) {
        const item = bucket.items[i];
        const idx = item.leaf.leafIdx;
        const chosen = selectRetryResult(
          { ...leafResults[idx], usedPadTta: false },
          { ...retryOut[i], usedPadTta: true }
        );
        leafResults[idx] = chosen;
        leafUsedPadTta[idx] = chosen.usedPadTta;
        if (chosen.usedPadTta) {
          leafRecognitionBox[idx] = item.paddedBox;
        }
      }
    }
  }

  return parents.map((parent) => {
    if (parent.leafIndices.length === 1) {
      const idx = parent.leafIndices[0];
      const r = leafResults[idx];
      return {
        box: parent.box,
        recognitionBox: leafRecognitionBox[idx],
        text: r.text.trim(),
        confidence: r.conf,
        rawConfidence: leafRawConf[idx],
        usedPadTta: leafUsedPadTta[idx],
        ms: r.ms,
        isTableCell: parent.isTableCell,
        review: r.conf < REVIEW_CONFIDENCE_THRESHOLD,
      };
    }
    const parts: LineResult[] = parent.leafIndices.map((idx) => {
      const r = leafResults[idx];
      return {
        box: leaves[idx].box,
        recognitionBox: leafRecognitionBox[idx],
        text: r.text.trim(),
        confidence: r.conf,
        rawConfidence: leafRawConf[idx],
        usedPadTta: leafUsedPadTta[idx],
        ms: r.ms,
        isTableCell: parent.isTableCell,
        review: r.conf < REVIEW_CONFIDENCE_THRESHOLD,
      };
    });
    const characters = parts.reduce((n, part) => n + Array.from(part.text).length, 0);
    const weightedConf =
      parts.reduce((n, part) => n + part.confidence * Array.from(part.text).length, 0) /
      Math.max(1, characters);
    const weightedRawConf =
      parts.reduce((n, part) => n + (part.rawConfidence ?? part.confidence) * Array.from(part.text).length, 0) /
      Math.max(1, characters);
    const finalBoxes = parts.map((part) => part.recognitionBox ?? part.box);
    const recognitionBox = unionBoxes(finalBoxes);
    const overlaps = computeSegmentOverlaps(finalBoxes);
    return {
      box: parent.box,
      recognitionBox,
      text: stitchWideSegments(
        parts.map((part) => part.text),
        overlaps
      ),
      confidence: weightedConf,
      rawConfidence: weightedRawConf,
      usedPadTta: parts.some((part) => Boolean(part.usedPadTta)),
      ms: parts.reduce((n, part) => n + part.ms, 0),
      isTableCell: parent.isTableCell,
      review: parts.some((part) => part.review) || weightedConf < REVIEW_CONFIDENCE_THRESHOLD,
    };
  });
}

export function finalizeDocumentOrder(
  rawLines: LineResult[],
  docBlocks: DocBlock[],
  hasTables: boolean,
  mapLine: (line: LineResult) => LineResult
): { orderedLines: LineResult[]; plainText: string; proseText: string } {
  const orderedRawLines = orderRegions(rawLines);
  const orderedLines = orderedRawLines.map(mapLine);
  const orderedBlocks = hasTables ? orderRegions(docBlocks) : orderedRawLines;
  const plainText = orderedBlocks.map((b) => b.text).join("\n\n");
  const proseBlocks = hasTables
    ? orderRegions(docBlocks).filter((b) => b.kind !== "table")
    : orderedRawLines.filter((l) => !l.isTableCell);
  const proseText = proseBlocks.map((b) => b.text).join("\n\n");
  return { orderedLines, plainText, proseText };
}

/** Runs fast coarse 4-way orientation detection (0 / 90 / 180 / 270 deg) inside the worker:
 *  1. Compares horizontal vs vertical projection-profile gradient energy.
 *  2. Extracts up to 3 high-ink horizontal candidate text-line strips (after a 90° CW preview
 *     rotation when lines run vertically).
 *  3. Waits for `pendingModel` only when candidate strips exist, and runs fast greedy CTC
 *     decoding (`useLm = false`) on both opposite orientations to select the winner. */
async function detectCoarseOrientationForWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  pendingModel: Promise<LoadedModel>,
  jobId: number
): Promise<PageRotation> {
  const { axis } = detectTextAxis(rgba, width, height);
  const { gray, width: sw, height: sh } = downsampleRgbaToGray(rgba, width, height, 960);
  const { fl } = flatten(gray, sw, sh, false);

  let probeGray: ArrayLike<number> = fl;
  let probeW = sw;
  let probeH = sh;
  if (axis === "vertical") {
    const rot90 = rotateGrayOrthogonal(fl, sw, sh, 90);
    probeGray = rot90.gray;
    probeW = rot90.width;
    probeH = rot90.height;
  }

  const probeBoxes = extractOrientationProbeBoxes(probeGray, probeW, probeH, 3);
  if (probeBoxes.length === 0) {
    return axis === "vertical" ? 90 : 0;
  }

  const model = await pendingModel;
  if (latestJobId !== jobId) return 0;

  const geoH = model.geo.height;
  const probesA: OrientationProbeScore[] = [];
  const probesB: OrientationProbeScore[] = [];
  for (const [bx, by, bw, bh] of probeBoxes) {
    const outW = computeOutWidth(bw, bh, model.geo);
    const stripA = resizeRegion(probeGray, probeW, probeH, bx, by, bw, bh, outW, geoH, DEFAULT_BORDER_FILL);
    const stripB = rotateFloat180(stripA);
    const resA = await infer(model, stripA, outW, false, undefined, false);
    if (latestJobId !== jobId) return 0;
    const resB = await infer(model, stripB, outW, false, undefined, false);
    if (latestJobId !== jobId) return 0;
    probesA.push({ text: resA.text, conf: resA.conf });
    probesB.push({ text: resB.text, conf: resB.conf });
  }

  return selectCoarseOrientation(axis, probesA, probesB);
}

export async function checkCached(baseUrl: string, modelTier: ModelTier = "core"): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    const cache = await caches.open(CACHE_NAME);
    const modelsBase = new URL("models/", baseUrl).href;
    const requiredNames = [modelFileForTier(modelTier), CHARSET_FILE, DET_FILE];
    const matches = await Promise.all(
      requiredNames.map(async (name) => {
        const asset = manifest.assets.find((entry) => entry.name === name);
        if (!asset) return false;
        const hit = await cache.match(modelsBase + name);
        return hit?.headers.get(SHA256_HEADER) === asset.sha256;
      })
    );
    return matches.every(Boolean);
  } catch {
    return false;
  }
}

if (typeof self !== "undefined") {
(self as unknown as DedicatedWorkerGlobalScope).onmessage = async (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data;

  if (msg.type === "init") {
    const cached = await checkCached(msg.baseUrl, msg.modelTier);
    post({ type: "cache-status", cached });
    return;
  }

  if (msg.type === "check-tier-cache") {
    const [core, plus] = await Promise.all([
      checkCached(msg.baseUrl, "core"),
      checkCached(msg.baseUrl, "plus"),
    ]);
    post({ type: "tier-cache-status", tiers: { core, plus } });
    return;
  }

  if (msg.type === "cancel") {
    if (msg.jobId >= latestJobId) latestJobId = msg.jobId + 1;
    return;
  }

  if (msg.type === "run") {
    const { jobId, baseUrl, width, height, mode, options } = msg;
    latestJobId = jobId;
    const rgba = new Uint8ClampedArray(msg.rgba);
    const denoise = options?.denoise ?? true;
    const suppressStamps = shouldSuppressStamps(mode, options?.suppressStamps ?? options?.suppressRed);
    const enableDeskew = options?.deskew ?? true;
    const enableAutoCrop = options?.autoCrop ?? enableDeskew;
    const enableAutoOrient = options?.autoOrient ?? enableDeskew;
    const enableBlurBoost = options?.blurBoost ?? msg.blurBoost ?? false;
    const useLm = options?.useLm;
    const modelTier = normalizeModelTier(options?.modelTier);
    const loadLm = () => getLanguageModel(baseUrl);

    try {
      if (!width || !height || rgba.length !== width * height * 4) {
        throw new Error("Invalid page dimensions.");
      }

      const tStart = performance.now();
      const aspect = width / Math.max(1, height);
      const effectiveMode: Exclude<LayoutMode, "auto"> =
        mode !== "auto" ? mode : aspect > 4.2 && height < 220 && countTextRows(rgba, width, height) < 2 ? "line" : "notebook";

      const modelFile = modelFileForTier(modelTier);
      const modelBytes = modelBytesForTier(modelTier);
      const needsModelLoad = !modelPromise || loadedModelTier !== modelTier;
      const needsDetector = effectiveMode !== "line";
      const shouldPreloadLm = (effectiveMode !== "line" || useLm === true) && useLm !== false;

      if (needsModelLoad) downloadProgress.register(modelFile, modelBytes);
      if (needsDetector && !detectorPromise) downloadProgress.register(DET_FILE, DET_BYTES);

      // Stage cold-start model initialization so getModel finishes creating its WASM
      // session before getDetector and getLanguageModel allocate their buffers.
      const pendingModel = getModel(baseUrl, jobId, modelTier);
      pendingModel.catch(() => {});
      const pendingDetector: Promise<ort.InferenceSession> | null = needsDetector
        ? needsModelLoad
          ? pendingModel.then(
              () => {
                if (latestJobId !== jobId) {
                  downloadProgress.fail(DET_FILE);
                  throw new Error("OCR job cancelled.");
                }
                return getDetector(baseUrl, jobId, modelTier);
              },
              (err) => {
                downloadProgress.fail(DET_FILE);
                throw err;
              }
            )
          : getDetector(baseUrl, jobId, modelTier)
        : null;
      pendingDetector?.catch(() => {});
      if (shouldPreloadLm) {
        const startLm = () => {
          if (latestJobId !== jobId) return;
          getLanguageModel(baseUrl).catch(() => {});
        };
        if (needsModelLoad) {
          void pendingModel.then(startLm, () => {});
        } else {
          startLm();
        }
      }

      post({ type: "status", jobId, text: "Preparing & deskewing page…", downloadPct: null });
      let workRgba: Uint8ClampedArray = rgba;
      let workW = width;
      let workH = height;
      let cropped = false;
      let coarseRotation: PageRotation = 0;
      let deskewAngle = 0;
      let toSource: Affine = [1, 0, 0, 1, 0, 0];

      if (effectiveMode !== "line") {
        if (enableAutoCrop) {
          const cropBox = detectSheetCropBox(workRgba, workW, workH);
          if (cropBox) {
            const croppedPage = cropRgba(workRgba, workW, workH, cropBox);
            workRgba = croppedPage.rgba;
            workW = croppedPage.width;
            workH = croppedPage.height;
            toSource = [1, 0, 0, 1, Math.round(cropBox[0]), Math.round(cropBox[1])];
            cropped = true;
          }
        }

        if (enableAutoOrient) {
          const detectedRot = await detectCoarseOrientationForWorker(
            workRgba,
            workW,
            workH,
            pendingModel,
            jobId
          );
          if (latestJobId !== jobId) return;
          if (detectedRot !== 0) {
            const rotated = rotateRgbaOrthogonal(workRgba, workW, workH, detectedRot);
            toSource = chain(undoTurn(detectedRot, workW, workH, rotated.width, rotated.height), toSource);
            workRgba = rotated.rgba;
            workW = rotated.width;
            workH = rotated.height;
            coarseRotation = detectedRot;
          }
        }

        if (enableDeskew) {
          const skew = estimateRgbaSkew(workRgba, workW, workH, 15);
          if (Math.abs(skew) >= 0.5) {
            const rotated = deskewRgbaForWorker(workRgba, workW, workH, -skew);
            toSource = chain(undoTurn(-skew, workW, workH, rotated.width, rotated.height), toSource);
            workRgba = rotated.rgba;
            workW = rotated.width;
            workH = rotated.height;
            deskewAngle = skew;
          }
        }

        if (cropped || coarseRotation !== 0 || Math.abs(deskewAngle) >= 0.5) {
          if (latestJobId !== jobId) return;
          const preparedBuffer = workRgba.slice().buffer;
          post(
            {
              type: "prepared",
              jobId,
              deskewAngle,
              width: workW,
              height: workH,
              rgba: preparedBuffer,
              toSource,
              ...(cropped ? { cropped: true } : {}),
              ...(coarseRotation !== 0 ? { coarseRotation } : {}),
            },
            [preparedBuffer]
          );
        }
      }
      const mapBox = (b: Box): Box => b;

      if (enableBlurBoost) {
        workRgba = applySoftBlurBoost(workRgba);
      }

      const lum = suppressChromaticStamps(workRgba, workW, workH, { suppress: suppressStamps });
      if (suppressStamps) whitenYellowPrint(workRgba, lum);
      const { fl: rawGray } = flatten(lum, workW, workH, denoise);
      if (latestJobId !== jobId) return;

      const rawResults: LineResult[] = [];
      const droppedLines: LineResult[] = [];
      const tableResults: TableResult[] = [];
      const docBlocks: DocBlock[] = [];

      const mapLine = (rawLine: LineResult): LineResult => ({
        ...rawLine,
        box: mapBox(rawLine.box),
        recognitionBox: rawLine.recognitionBox ? mapBox(rawLine.recognitionBox) : undefined,
      });

      if (effectiveMode === "line") {
        const model = await pendingModel;
        if (latestJobId !== jobId) return;
        post({ type: "status", jobId, text: "Recognizing line…" });
        const line = await recognizeBox(model, rawGray, workW, workH, [0, 0, workW, workH], false, UNPADDED_CROP, undefined, loadLm, useLm);
        if (latestJobId !== jobId) return;
        if (keepLine(line)) {
          rawResults.push(line);
          docBlocks.push({ box: line.box, text: line.text, kind: "prose" });
          post({ type: "line", jobId, line });
        } else {
          droppedLines.push(line);
        }
      } else {
        // 1. Detect bordered tables and erase their gridlines cleanly before recognition
        const { tables: detectedTables, cleanGray } =
          effectiveMode === "notebook" && options?.tables !== false ? detectTables(rawGray, workW, workH) : { tables: [], cleanGray: rawGray };

        const det = await pendingDetector!;
        if (latestJobId !== jobId) return;

        // 2. Detect non-table text lines
        post({
          type: "status",
          jobId,
          text: detectedTables.length
            ? `Found ${detectedTables.length} ${detectedTables.length === 1 ? "table" : "tables"} · detecting text…`
            : effectiveMode === "notebook"
              ? "Segmenting lines…"
              : "Detecting text…",
        });

        let boxes = await detectBoxes(det, cleanGray, workW, workH);
        if (latestJobId !== jobId) return;

        let tableDbBoxes: Box[] = [];
        if (detectedTables.length) {
          const proseBoxes: Box[] = [];
          for (const b of boxes) {
            if (boxInsideTables(b, detectedTables)) {
              tableDbBoxes.push(b);
            } else {
              proseBoxes.push(b);
            }
          }
          boxes = proseBoxes;
        }

        let linePadding: CropPadding = UNPADDED_CROP;
        if (effectiveMode === "notebook") {
          if (boxes.length) {
            const gapH = mode === "notebook" ? 2.2 : 0.8;
            const split1 = splitTallBoxes(boxes, cleanGray, workW, workH);
            const rows = splitTallBoxes(mergeRows(split1, gapH), cleanGray, workW, workH);
            boxes = readingOrder(
              rows.map(([x, y, w, h]) => {
                const px = Math.round(0.35 * h), py = Math.round(0.08 * h);
                const x0 = Math.max(0, x - px), y0 = Math.max(0, y - py);
                const x1 = Math.min(workW, x + w + px), y1 = Math.min(workH, y + h + py);
                return [x0, y0, x1 - x0, y1 - y0] as Box;
              })
            );
            linePadding = { prePaddedX: true, prePaddedY: false };
          } else if (!detectedTables.length) {
            boxes = segmentLinesFallback(cleanGray, workW, workH);
          }
        }

        const model = await pendingModel;
        if (latestJobId !== jobId) return;

        // Recognize non-table lines in width-bucketed batches
        if (boxes.length > 0) {
          post({ type: "status", jobId, text: `Reading ${boxes.length} text ${boxes.length === 1 ? "line" : "lines"}…` });
          const rawLines = await recognizeBoxes(
            model,
            cleanGray,
            workW,
            workH,
            boxes.map((box) => ({ box, isTableCell: false, padding: linePadding, bounds: box })),
            jobId,
            (done, total) => {
              post({ type: "status", jobId, text: `Reading text line ${done} of ${total}…` });
            },
            loadLm,
            useLm
          );
          if (!rawLines || latestJobId !== jobId) return;
          const batchLines: LineResult[] = [];
          for (const rawLine of rawLines) {
            const line = mapLine(rawLine);
            if (keepLine(rawLine)) {
              rawResults.push(rawLine);
              docBlocks.push({ box: rawLine.box, text: rawLine.text, kind: "prose" });
              batchLines.push(line);
            } else {
              droppedLines.push(line);
            }
          }
          if (batchLines.length > 0) {
            post({ type: "lines", jobId, lines: batchLines });
          }
        }

        // 3. Recognize each table cell-by-cell in width-bucketed batches (preserving colSpan/rowSpan & multi-line merged cells)
        for (let ti = 0; ti < detectedTables.length; ti++) {
          if (latestJobId !== jobId) return;
          const tbl = detectedTables[ti];
          const cellResults: TableCellResult[] = [];
          const cellCropInputs: BatchBoxInput[] = [];
          const cellCropRanges: [number, number][] = [];

          for (const cell of tbl.cells) {
            const startIdx = cellCropInputs.length;
            if (cell.cropBoxes.length > 0) {
              for (let ci = 0; ci < cell.cropBoxes.length; ci++) {
                const crop = cell.cropBoxes[ci];
                const clampedX = Boolean(cell.cropClampedX[ci]);
                const clampedY = Boolean(cell.cropClampedY[ci]);
                cellCropInputs.push({
                  box: crop,
                  isTableCell: true,
                  padding: { prePaddedX: !clampedX, prePaddedY: !clampedY },
                  bounds: intersectBoxes(crop, cell.cellBox),
                });
              }
            } else if (tableDbBoxes.length > 0) {
              const fallbackCrops = collectCellFallbackCrops(cell.cellBox, tableDbBoxes);
              for (const crop of fallbackCrops) {
                cellCropInputs.push({
                  box: crop,
                  isTableCell: true,
                  padding: UNPADDED_CROP,
                  bounds: intersectBoxes(crop, cell.cellBox),
                });
              }
            }
            cellCropRanges.push([startIdx, cellCropInputs.length]);
          }

          let rawCellLines: LineResult[] = [];
          if (cellCropInputs.length > 0) {
            post({
              type: "status",
              jobId,
              text: `Reading table ${ti + 1}/${detectedTables.length}…`,
            });
            const recognized = await recognizeBoxes(
              model,
              cleanGray,
              workW,
              workH,
              cellCropInputs,
              jobId,
              (done, total) => {
                post({
                  type: "status",
                  jobId,
                  text: `Reading table ${ti + 1}/${detectedTables.length} · cell ${done}/${total}…`,
                });
              },
              loadLm,
              useLm
            );
            if (!recognized || latestJobId !== jobId) return;
            rawCellLines = recognized;
          }

          const tableBatchLines: LineResult[] = [];
          for (let ci = 0; ci < tbl.cells.length; ci++) {
            const cell = tbl.cells[ci];
            const [startIdx, endIdx] = cellCropRanges[ci];
            const parts: string[] = [];
            const mappedCellLines: LineResult[] = [];
            const keptCellLines: LineResult[] = [];
            for (let k = startIdx; k < endIdx; k++) {
              const rawLine = rawCellLines[k];
              const line = mapLine(rawLine);
              mappedCellLines.push(line);
              if (keepLine(rawLine)) {
                parts.push(line.text);
                keptCellLines.push(line);
                rawResults.push(rawLine);
                tableBatchLines.push(line);
              } else {
                droppedLines.push(line);
              }
            }
            const text = parts.join(" ").trim();
            const linesForMeta = keptCellLines.length > 0 ? keptCellLines : mappedCellLines;
            const cropBoxes = cell.cropBoxes.map(mapBox);
            let recognitionBox: Box = mapBox(cell.cellBox);
            if (linesForMeta.length === 1) {
              recognitionBox = linesForMeta[0].recognitionBox ?? linesForMeta[0].box;
            } else if (linesForMeta.length > 1) {
              let minX = Infinity;
              let minY = Infinity;
              let maxX = -Infinity;
              let maxY = -Infinity;
              for (const l of linesForMeta) {
                const b = l.recognitionBox ?? l.box;
                if (b[0] < minX) minX = b[0];
                if (b[1] < minY) minY = b[1];
                if (b[0] + b[2] > maxX) maxX = b[0] + b[2];
                if (b[1] + b[3] > maxY) maxY = b[1] + b[3];
              }
              if (Number.isFinite(minX)) {
                recognitionBox = [minX, minY, Math.max(1, maxX - minX), Math.max(1, maxY - minY)];
              }
            }
            const confidence =
              linesForMeta.length > 0
                ? linesForMeta.reduce((acc, l) => acc + l.confidence, 0) / linesForMeta.length
                : undefined;
            const rawConfidence =
              linesForMeta.length > 0
                ? linesForMeta.reduce((acc, l) => acc + (l.rawConfidence ?? l.confidence), 0) /
                  linesForMeta.length
                : undefined;
            const usedPadTta =
              linesForMeta.length > 0 ? linesForMeta.some((l) => Boolean(l.usedPadTta)) : undefined;

            cellResults.push({
              row: cell.row,
              col: cell.col,
              rowSpan: cell.rowSpan,
              colSpan: cell.colSpan,
              text,
              cropBoxes,
              recognitionBox,
              ...(confidence !== undefined ? { confidence } : {}),
              ...(rawConfidence !== undefined ? { rawConfidence } : {}),
              ...(usedPadTta !== undefined ? { usedPadTta } : {}),
              initialRawOcr: text,
              userEdited: false,
            });
          }
          if (tableBatchLines.length > 0) {
            post({ type: "lines", jobId, lines: tableBatchLines });
          }

          const { grid, markdown } = buildTableDerivedFromCells(
            cellResults,
            tbl.rows,
            tbl.cols,
            false
          );
          const tRes: TableResult = {
            box: mapBox(tbl.box),
            rows: tbl.rows,
            cols: tbl.cols,
            grid,
            cells: cellResults,
            markdown,
          };
          tableResults.push(tRes);
          docBlocks.push({ box: tbl.box, text: markdown, kind: "table" });
          post({ type: "table", jobId, table: tRes });
        }
      }

      if (latestJobId !== jobId) return;
      // Sort final document output in deskewed coordinates before unrotating boxes for overlay display
      const { orderedLines, plainText, proseText } = finalizeDocumentOrder(
        rawResults,
        docBlocks,
        tableResults.length > 0,
        mapLine
      );

      post({
        type: "done",
        jobId,
        lines: orderedLines,
        droppedLines,
        tables: tableResults,
        plainText,
        proseText,
        totalMs: performance.now() - tStart,
        cached: await checkCached(baseUrl, modelTier),
      });
    } catch (err) {
      if (latestJobId !== jobId) return;
      post({
        type: "error",
        jobId,
        message: err instanceof Error ? err.message : "Failed to run on-device OCR.",
      });
    }
  }
};
}
