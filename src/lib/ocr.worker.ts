/// <reference lib="webworker" />

/* Dedicated Web Worker for 100% off-main-thread Glyph OCR inference.
   Handles persistent Cache API storage for model weights, shadow flattening,
   bordered-table detection & gridline erasure, DB text detection, and
   script-aware CTC recognition without ever blocking the browser UI thread. */

import * as ort from "onnxruntime-web/wasm";
import {
  dbBoxes,
  dbInputSize,
  estimateSkewAngle,
  flatten,
  mergeRows,
  readingOrder,
  resizeRegion,
  rotateRgba,
  splitTallBoxes,
  splitWideBox,
  suppressRedMarks,
  unrotateBox,
  type Box,
} from "./detect";
import {
  BATCH_MAX_SIZE,
  BATCH_MAX_WIDTH_RATIO,
  decodeAndSummarize,
  groupWidthBuckets,
  keepLine,
  makeGroups,
  packBatchTensor,
  REVIEW_CONFIDENCE_THRESHOLD,
  shouldRetryPadded,
  stitchWideSegments,
  validTimesteps,
  type Groups,
  type LineResult,
} from "./recognition";
import { boxInsideTables, detectTables, toMarkdownTable } from "./table";

export type { LineResult };
export type LayoutMode = "auto" | "notebook" | "line" | "scene";
export type RunOptions = {
  denoise?: boolean;
  suppressRed?: boolean;
  deskew?: boolean;
};
export type TableCellResult = {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  text: string;
};
export type TableResult = {
  box: Box;
  rows: number;
  cols: number;
  grid: string[][];
  cells: TableCellResult[];
  markdown: string;
};

type Geometry = { height: number; wstretch: number; wmax: number };

type LoadedModel = {
  session: ort.InferenceSession;
  chars: string;
  geo: Geometry;
  groups: Groups;
};

type WorkerIn =
  | { type: "init"; baseUrl: string }
  | { type: "cancel"; jobId: number }
  | {
      type: "run";
      jobId: number;
      baseUrl: string;
      rgba: ArrayBuffer;
      width: number;
      height: number;
      mode: LayoutMode;
      options?: RunOptions;
    };

type WorkerOut =
  | { type: "cache-status"; cached: boolean }
  | { type: "status"; jobId: number; text: string; downloadPct?: number | null; cached?: boolean }
  | { type: "line"; jobId: number; line: LineResult }
  | { type: "table"; jobId: number; table: TableResult }
  | { type: "done"; jobId: number; lines: LineResult[]; tables: TableResult[]; plainText: string; totalMs: number; cached: boolean }
  | { type: "error"; jobId: number; message: string };

const CACHE_NAME = "glyph-ocr-v1-preview-assets";
const MODEL_FILE = "glyph-core.int8.onnx";
const CHARSET_FILE = "charset.json";
const DET_FILE = "det.onnx";

let configuredOrt = false;
let modelPromise: Promise<LoadedModel> | null = null;
let detectorPromise: Promise<ort.InferenceSession> | null = null;
let latestJobId = 0;

function post(msg: WorkerOut) {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
}

function configureOrt(baseUrl: string) {
  if (configuredOrt) return;
  const ortBase = new URL("ort/", baseUrl).href;
  ort.env.wasm.wasmPaths = ortBase;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.simd = true;
  configuredOrt = true;
}

async function fetchCached(
  url: string,
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const hasCache = typeof caches !== "undefined";
  if (hasCache) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) {
        return { buffer: await hit.arrayBuffer(), fromCache: true };
      }
    } catch {
      // CacheStorage disabled in private mode; fall through to network
    }
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url.split("/").pop()} (${res.status})`);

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
      const contentType = url.endsWith(".json") ? "application/json" : "application/octet-stream";
      await cache.put(url, new Response(buffer.slice(0), { headers: { "Content-Type": contentType } }));
    } catch {
      // Ignore quota or private-mode cache errors
    }
  }

  return { buffer, fromCache: false };
}

async function getModel(baseUrl: string, jobId: number): Promise<LoadedModel> {
  configureOrt(baseUrl);
  if (!modelPromise) {
    const modelsBase = new URL("models/", baseUrl).href;
    modelPromise = (async () => {
      const [modelRes, charsetRes] = await Promise.all([
        fetchCached(modelsBase + MODEL_FILE, (loaded, total) => {
          const pct = Math.min(100, Math.round((loaded / total) * 100));
          const mb = (loaded / 1e6).toFixed(1);
          const totMb = (total / 1e6).toFixed(1);
          post({ type: "status", jobId, text: `Downloading Glyph Core (${mb} / ${totMb} MB)…`, downloadPct: pct });
        }),
        fetchCached(modelsBase + CHARSET_FILE),
      ]);
      post({
        type: "status",
        jobId,
        text: modelRes.fromCache ? "Initializing cached model…" : "Initializing WebAssembly model…",
        downloadPct: null,
        cached: true,
      });
      const meta = JSON.parse(new TextDecoder().decode(charsetRes.buffer));
      const session = await ort.InferenceSession.create(modelRes.buffer, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
      const g = meta.geometry ?? {};
      return {
        session,
        chars: meta.chars,
        groups: makeGroups(meta.chars),
        geo: { height: g.height ?? 64, wstretch: g.wstretch ?? 1, wmax: g.wmax ?? 896 },
      };
    })().catch((err) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
}

async function getDetector(baseUrl: string, jobId: number): Promise<ort.InferenceSession> {
  configureOrt(baseUrl);
  if (!detectorPromise) {
    const modelsBase = new URL("models/", baseUrl).href;
    detectorPromise = (async () => {
      const detRes = await fetchCached(modelsBase + DET_FILE, (loaded, total) => {
        const pct = Math.min(100, Math.round((loaded / total) * 100));
        post({ type: "status", jobId, text: `Downloading text detector (${pct}%)…`, downloadPct: pct });
      });
      post({ type: "status", jobId, text: "Initializing text detector…", downloadPct: null });
      return ort.InferenceSession.create(detRes.buffer, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
    })().catch((err) => {
      detectorPromise = null;
      throw err;
    });
  }
  return detectorPromise;
}

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

function rgbaToDbTensor(rgba: Uint8ClampedArray, W: number, H: number, nw: number, nh: number): Float32Array {
  const out = new Float32Array(3 * nh * nw);
  const sx = W / nw;
  const sy = H / nh;
  const plane = nh * nw;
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

async function detectBoxes(det: ort.InferenceSession, rgba: Uint8ClampedArray, W: number, H: number): Promise<Box[]> {
  const { nh, nw } = dbInputSize(W, H);
  const input = rgbaToDbTensor(rgba, W, H, nw, nh);
  const out = await det.run({ [det.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, nh, nw]) });
  const pm = out[det.outputNames[0]].data as Float32Array;
  return dbBoxes(pm, nh, nw, W, H);
}

function otsu(gray: Float32Array): number {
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

function segmentLinesFallback(gray: Float32Array, w: number, h: number): Box[] {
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

async function infer(m: LoadedModel, inp: Float32Array, W: number, relaxOrtho = false): Promise<InferResult> {
  const H = m.geo.height;
  const t0 = performance.now();
  const out = await m.session.run({ [m.session.inputNames[0]]: new ort.Tensor("float32", inp, [1, 1, H, W]) });
  const ms = performance.now() - t0;
  const lg = out[m.session.outputNames[0]];
  const [, T, K] = lg.dims;
  const data = lg.data as Float32Array;
  return { ...decodeAndSummarize(data, T, K, m.groups, m.chars, relaxOrtho), ms };
}

async function inferBatch(
  m: LoadedModel,
  crops: readonly { data: Float32Array; outW: number; relaxOrtho: boolean }[],
  bucketW: number
): Promise<InferResult[]> {
  if (crops.length === 0) return [];
  const H = m.geo.height;
  const B = crops.length;
  const packed = packBatchTensor(crops, H, bucketW);
  const t0 = performance.now();
  const out = await m.session.run({
    [m.session.inputNames[0]]: new ort.Tensor("float32", packed, [B, 1, H, bucketW]),
  });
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
    const decoded = decodeAndSummarize(slice, steps, K, m.groups, m.chars, crops[b].relaxOrtho);
    results[b] = { ...decoded, ms: perItemMs };
  }
  return results;
}

async function recognizeBox(
  m: LoadedModel,
  gray: Float32Array,
  W: number,
  H: number,
  box: Box,
  isTableCell = false,
  prePadded = false
): Promise<LineResult> {
  const geoH = m.geo.height;
  const pieces = splitWideBox(gray, W, H, box, m.geo.wmax / (geoH * m.geo.wstretch));
  if (pieces.length > 1) {
    const parts: LineResult[] = [];
    const overlaps: boolean[] = [];
    for (let i = 0; i < pieces.length; i++) {
      overlaps.push(i > 0 && pieces[i][0] < pieces[i - 1][0] + pieces[i - 1][2]);
      parts.push(await recognizeBox(m, gray, W, H, pieces[i], isTableCell, prePadded));
    }
    const characters = parts.reduce((n, part) => n + Array.from(part.text).length, 0);
    const weightedConf =
      parts.reduce((n, part) => n + part.confidence * Array.from(part.text).length, 0) /
      Math.max(1, characters);
    return {
      box,
      text: stitchWideSegments(
        parts.map((part) => part.text),
        overlaps
      ),
      confidence: weightedConf,
      ms: parts.reduce((n, part) => n + part.ms, 0),
      isTableCell,
      review: parts.some((part) => part.review) || weightedConf < REVIEW_CONFIDENCE_THRESHOLD,
    };
  }

  const runCrop = async (bx: number, by: number, bw: number, bh: number) => {
    const outW = computeOutWidth(bw, bh, m.geo);
    return infer(m, resizeRegion(gray, W, H, bx, by, bw, bh, outW, geoH, 250), outW, isTableCell);
  };
  const [x, y, w, h] = box;
  let r = await runCrop(x, y, w, h);
  if (shouldRetryPadded(r.text, r.conf, prePadded)) {
    const px = h * 0.5, py = h * 0.25;
    const r2 = await runCrop(x - px, y - py, w + 2 * px, h + 2 * py);
    const totalMs = r.ms + r2.ms;
    r = r2.text.trim() && (!r.text.trim() || r2.score > r.score) ? { ...r2, ms: totalMs } : { ...r, ms: totalMs };
  }
  return {
    box,
    text: r.text.trim(),
    confidence: r.conf,
    ms: r.ms,
    isTableCell,
    review: r.conf < REVIEW_CONFIDENCE_THRESHOLD,
  };
}

type BatchBoxInput = {
  box: Box;
  isTableCell: boolean;
  prePadded: boolean;
};

type LeafCrop = {
  leafIdx: number;
  box: Box;
  outW: number;
  isTableCell: boolean;
  prePadded: boolean;
};

type ParentMeta = {
  box: Box;
  isTableCell: boolean;
  leafIndices: number[];
  overlaps: boolean[];
};

async function recognizeBoxes(
  m: LoadedModel,
  gray: Float32Array,
  W: number,
  H: number,
  inputs: readonly BatchBoxInput[],
  jobId: number,
  onProgress?: (completed: number, total: number) => void
): Promise<LineResult[] | null> {
  if (inputs.length === 0) return [];
  const geoH = m.geo.height;
  const maxAspect = m.geo.wmax / (geoH * m.geo.wstretch);

  const leaves: LeafCrop[] = [];
  const parents: ParentMeta[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const { box, isTableCell, prePadded } = inputs[i];
    const pieces = splitWideBox(gray, W, H, box, maxAspect);
    const leafIndices: number[] = [];
    const overlaps: boolean[] = [];
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p];
      overlaps.push(p > 0 && piece[0] < pieces[p - 1][0] + pieces[p - 1][2]);
      const leafIdx = leaves.length;
      leafIndices.push(leafIdx);
      leaves.push({
        leafIdx,
        box: piece,
        outW: computeOutWidth(piece[2], piece[3], m.geo),
        isTableCell,
        prePadded,
      });
    }
    parents.push({ box, isTableCell, leafIndices, overlaps });
  }

  const leafResults: InferResult[] = new Array(leaves.length);
  const buckets = groupWidthBuckets(leaves, BATCH_MAX_SIZE, BATCH_MAX_WIDTH_RATIO);
  let completedLeaves = 0;

  for (const bucket of buckets) {
    if (latestJobId !== jobId) return null;
    const resized = bucket.items.map((leaf) => {
      const [x, y, w, h] = leaf.box;
      return {
        data: resizeRegion(gray, W, H, x, y, w, h, leaf.outW, geoH, 250),
        outW: leaf.outW,
        relaxOrtho: leaf.isTableCell,
      };
    });
    const batchOut = await inferBatch(m, resized, bucket.width);
    if (latestJobId !== jobId) return null;
    for (let i = 0; i < bucket.items.length; i++) {
      leafResults[bucket.items[i].leafIdx] = batchOut[i];
    }
    completedLeaves += bucket.items.length;
    onProgress?.(Math.min(inputs.length, Math.ceil((completedLeaves / leaves.length) * inputs.length)), inputs.length);
  }

  const retryItems: { leaf: LeafCrop; bx: number; by: number; bw: number; bh: number; outW: number }[] = [];
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    const r = leafResults[i];
    if (shouldRetryPadded(r.text, r.conf, leaf.prePadded)) {
      const [x, y, w, h] = leaf.box;
      const px = h * 0.5;
      const py = h * 0.25;
      const bw = w + 2 * px;
      const bh = h + 2 * py;
      retryItems.push({
        leaf,
        bx: x - px,
        by: y - py,
        bw,
        bh,
        outW: computeOutWidth(bw, bh, m.geo),
      });
    }
  }

  if (retryItems.length > 0) {
    const retryBuckets = groupWidthBuckets(retryItems, BATCH_MAX_SIZE, BATCH_MAX_WIDTH_RATIO);
    for (const bucket of retryBuckets) {
      if (latestJobId !== jobId) return null;
      const resized = bucket.items.map((item) => ({
        data: resizeRegion(gray, W, H, item.bx, item.by, item.bw, item.bh, item.outW, geoH, 250),
        outW: item.outW,
        relaxOrtho: item.leaf.isTableCell,
      }));
      const retryOut = await inferBatch(m, resized, bucket.width);
      if (latestJobId !== jobId) return null;
      for (let i = 0; i < bucket.items.length; i++) {
        const idx = bucket.items[i].leaf.leafIdx;
        const r = leafResults[idx];
        const r2 = retryOut[i];
        const totalMs = r.ms + r2.ms;
        leafResults[idx] =
          r2.text.trim() && (!r.text.trim() || r2.score > r.score)
            ? { ...r2, ms: totalMs }
            : { ...r, ms: totalMs };
      }
    }
  }

  return parents.map((parent) => {
    if (parent.leafIndices.length === 1) {
      const r = leafResults[parent.leafIndices[0]];
      return {
        box: parent.box,
        text: r.text.trim(),
        confidence: r.conf,
        ms: r.ms,
        isTableCell: parent.isTableCell,
        review: r.conf < REVIEW_CONFIDENCE_THRESHOLD,
      };
    }
    const parts: LineResult[] = parent.leafIndices.map((idx) => {
      const r = leafResults[idx];
      return {
        box: leaves[idx].box,
        text: r.text.trim(),
        confidence: r.conf,
        ms: r.ms,
        isTableCell: parent.isTableCell,
        review: r.conf < REVIEW_CONFIDENCE_THRESHOLD,
      };
    });
    const characters = parts.reduce((n, part) => n + Array.from(part.text).length, 0);
    const weightedConf =
      parts.reduce((n, part) => n + part.confidence * Array.from(part.text).length, 0) /
      Math.max(1, characters);
    return {
      box: parent.box,
      text: stitchWideSegments(
        parts.map((part) => part.text),
        parent.overlaps
      ),
      confidence: weightedConf,
      ms: parts.reduce((n, part) => n + part.ms, 0),
      isTableCell: parent.isTableCell,
      review: parts.some((part) => part.review) || weightedConf < REVIEW_CONFIDENCE_THRESHOLD,
    };
  });
}

async function checkCached(baseUrl: string): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    const cache = await caches.open(CACHE_NAME);
    const modelsBase = new URL("models/", baseUrl).href;
    const [m, c] = await Promise.all([
      cache.match(modelsBase + MODEL_FILE),
      cache.match(modelsBase + CHARSET_FILE),
    ]);
    return Boolean(m && c);
  } catch {
    return false;
  }
}

(self as unknown as DedicatedWorkerGlobalScope).onmessage = async (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data;

  if (msg.type === "init") {
    const cached = await checkCached(msg.baseUrl);
    post({ type: "cache-status", cached });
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
    const shouldSuppressRed = options?.suppressRed ?? mode === "notebook";
    const enableDeskew = options?.deskew ?? true;

    try {
      const model = await getModel(baseUrl, jobId);
      if (latestJobId !== jobId) return;

      const tStart = performance.now();
      const aspect = width / Math.max(1, height);
      const effectiveMode: Exclude<LayoutMode, "auto"> =
        mode !== "auto" ? mode : aspect > 4.2 && height < 220 ? "line" : "notebook";

      post({ type: "status", jobId, text: "Preparing & deskewing page…", downloadPct: null });
      let workRgba: Uint8ClampedArray = rgba;
      let appliedDeskew = 0;
      if (enableDeskew && effectiveMode !== "line") {
        const quickLum = suppressRedMarks(rgba, width, height, false);
        const skew = estimateSkewAngle(quickLum, width, height, 10);
        if (Math.abs(skew) >= 0.4) {
          appliedDeskew = -skew;
          workRgba = rotateRgba(rgba, width, height, appliedDeskew, 250);
        }
      }
      const mapBox = (b: Box): Box =>
        appliedDeskew ? unrotateBox(b, width, height, appliedDeskew) : b;

      const lum = suppressRedMarks(workRgba, width, height, shouldSuppressRed);
      const { fl: rawGray } = flatten(lum, width, height, denoise);
      if (latestJobId !== jobId) return;

      const results: LineResult[] = [];
      const tableResults: TableResult[] = [];
      const docBlocks: { y: number; text: string }[] = [];

      if (effectiveMode === "line") {
        post({ type: "status", jobId, text: "Recognizing line…" });
        const line = await recognizeBox(model, rawGray, width, height, [0, 0, width, height], false);
        if (latestJobId !== jobId) return;
        if (line.text) {
          results.push(line);
          docBlocks.push({ y: 0, text: line.text });
          post({ type: "line", jobId, line });
        }
      } else {
        // 1. Detect bordered tables and erase their gridlines cleanly before recognition
        const { tables: detectedTables, cleanGray } =
          effectiveMode === "notebook" ? detectTables(rawGray, width, height) : { tables: [], cleanGray: rawGray };

        const det = await getDetector(baseUrl, jobId);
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

        let boxes = await detectBoxes(det, workRgba, width, height);
        if (latestJobId !== jobId) return;

        if (detectedTables.length) {
          boxes = boxes.filter((b) => !boxInsideTables(b, detectedTables));
        }

        let prePaddedLines = false;
        if (effectiveMode === "notebook") {
          if (boxes.length) {
            const gapH = mode === "notebook" ? 2.2 : 0.8;
            const split1 = splitTallBoxes(boxes, cleanGray, width, height);
            const rows = splitTallBoxes(mergeRows(split1, gapH), cleanGray, width, height);
            boxes = readingOrder(
              rows.map(([x, y, w, h]) => {
                const px = Math.round(0.35 * h), py = Math.round(0.08 * h);
                const x0 = Math.max(0, x - px), y0 = Math.max(0, y - py);
                const x1 = Math.min(width, x + w + px), y1 = Math.min(height, y + h + py);
                return [x0, y0, x1 - x0, y1 - y0] as Box;
              })
            );
            prePaddedLines = true;
          } else if (!detectedTables.length) {
            boxes = segmentLinesFallback(cleanGray, width, height);
          }
        } else {
          boxes = readingOrder(boxes);
        }

        // Recognize non-table lines in width-bucketed batches
        if (boxes.length > 0) {
          post({ type: "status", jobId, text: `Reading ${boxes.length} text ${boxes.length === 1 ? "line" : "lines"}…` });
          const rawLines = await recognizeBoxes(
            model,
            cleanGray,
            width,
            height,
            boxes.map((box) => ({ box, isTableCell: false, prePadded: prePaddedLines })),
            jobId,
            (done, total) => {
              post({ type: "status", jobId, text: `Reading text line ${done} of ${total}…` });
            }
          );
          if (!rawLines || latestJobId !== jobId) return;
          for (const rawLine of rawLines) {
            if (keepLine(rawLine)) {
              const line: LineResult = { ...rawLine, box: mapBox(rawLine.box) };
              results.push(line);
              docBlocks.push({ y: rawLine.box[1], text: line.text });
              post({ type: "line", jobId, line });
            }
          }
        }

        // 3. Recognize each table cell-by-cell in width-bucketed batches (preserving colSpan/rowSpan & multi-line merged cells)
        for (let ti = 0; ti < detectedTables.length; ti++) {
          if (latestJobId !== jobId) return;
          const tbl = detectedTables[ti];
          const grid: string[][] = Array.from({ length: tbl.rows }, () => Array(tbl.cols).fill(""));
          const cellResults: TableCellResult[] = [];
          const cellCropInputs: BatchBoxInput[] = [];
          const cellCropRanges: [number, number][] = [];

          for (const cell of tbl.cells) {
            const startIdx = cellCropInputs.length;
            for (const crop of cell.cropBoxes) {
              cellCropInputs.push({ box: crop, isTableCell: true, prePadded: true });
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
              width,
              height,
              cellCropInputs,
              jobId,
              (done, total) => {
                post({
                  type: "status",
                  jobId,
                  text: `Reading table ${ti + 1}/${detectedTables.length} · cell ${done}/${total}…`,
                });
              }
            );
            if (!recognized || latestJobId !== jobId) return;
            rawCellLines = recognized;
          }

          for (let ci = 0; ci < tbl.cells.length; ci++) {
            const cell = tbl.cells[ci];
            const [startIdx, endIdx] = cellCropRanges[ci];
            const parts: string[] = [];
            for (let k = startIdx; k < endIdx; k++) {
              const rawLine = rawCellLines[k];
              if (keepLine(rawLine)) {
                const line: LineResult = { ...rawLine, box: mapBox(rawLine.box) };
                parts.push(line.text);
                results.push(line);
                post({ type: "line", jobId, line });
              }
            }
            const text = parts.join(" ").trim();
            grid[cell.row][cell.col] = text;
            cellResults.push({
              row: cell.row,
              col: cell.col,
              rowSpan: cell.rowSpan,
              colSpan: cell.colSpan,
              text,
            });
          }

          const markdown = toMarkdownTable(grid);
          const tRes: TableResult = {
            box: mapBox(tbl.box),
            rows: tbl.rows,
            cols: tbl.cols,
            grid,
            cells: cellResults,
            markdown,
          };
          tableResults.push(tRes);
          docBlocks.push({ y: tbl.box[1], text: markdown });
          post({ type: "table", jobId, table: tRes });
        }
      }

      if (latestJobId !== jobId) return;
      // Sort final document output in top-to-bottom reading order
      docBlocks.sort((a, b) => a.y - b.y);
      const plainText = docBlocks.map((b) => b.text).join("\n\n");

      post({
        type: "done",
        jobId,
        lines: results,
        tables: tableResults,
        plainText,
        totalMs: performance.now() - tStart,
        cached: true,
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
