/// <reference lib="webworker" />

/* Dedicated Web Worker for 100% off-main-thread Glyph OCR inference.
   Handles persistent Cache API storage for model weights, shadow flattening,
   bordered-table detection & gridline erasure, DB text detection, and
   script-aware CTC recognition without ever blocking the browser UI thread. */

import * as ort from "onnxruntime-web/wasm";
import {
  dbBoxes,
  dbInputSize,
  flatten,
  mergeRows,
  resizeRegion,
  splitTallBoxes,
  suppressRedMarks,
  type Box,
} from "./detect";
import { boxInsideTables, detectTables, toMarkdownTable } from "./table";

export type LayoutMode = "auto" | "notebook" | "line" | "scene";
export type LineResult = { box: Box; text: string; confidence: number; ms: number; isTableCell?: boolean };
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
type Groups = {
  lat: Set<number>;
  adig: Set<number>;
  ddig: Set<number>;
  dev: Set<number>;
  matra: Set<number>;
  indep: Set<number>;
  top: Set<number>;
  halanta: number;
  space: number;
};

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

function makeGroups(chars: string): Groups {
  const g: Groups = {
    lat: new Set(),
    adig: new Set(),
    ddig: new Set(),
    dev: new Set(),
    matra: new Set(),
    indep: new Set(),
    top: new Set(),
    halanta: chars.indexOf("\u094d") + 1,
    space: chars.indexOf(" ") + 1,
  };
  [...chars].forEach((c, i) => {
    const o = c.codePointAt(0)!;
    if (o >= 48 && o <= 57) g.adig.add(i + 1);
    else if (o >= 0x966 && o <= 0x96f) g.ddig.add(i + 1);
    else if (o >= 0x900 && o <= 0x97f) {
      g.dev.add(i + 1);
      if (o >= 0x93e && o <= 0x94c) g.matra.add(i + 1);
      else if (o >= 0x904 && o <= 0x914) g.indep.add(i + 1);
      else if (o === 0x901 || o === 0x902 || o === 0x903) g.top.add(i + 1);
    } else if (/\p{L}/u.test(c) && o < 0x250) g.lat.add(i + 1);
  });
  return g;
}

function scriptDecode(d: Float32Array, T: number, K: number, g: Groups, relaxOrtho = false): Int32Array {
  const P = new Float32Array(T * K);
  const ids = new Int32Array(T);
  for (let t = 0; t < T; t++) {
    let bv = -Infinity, b = 0;
    for (let k = 0; k < K; k++) {
      const v = d[t * K + k];
      if (v > bv) { bv = v; b = k; }
    }
    let z = 0;
    for (let k = 0; k < K; k++) z += Math.exp(d[t * K + k] - bv);
    for (let k = 0; k < K; k++) P[t * K + k] = Math.exp(d[t * K + k] - bv) / z;
    ids[t] = b;
  }
  const mass = (a: number, b: number, set: Set<number>) => {
    let s = 0;
    for (let t = a; t < b; t++) if (ids[t] !== 0) set.forEach((k) => { s += P[t * K + k]; });
    return s;
  };
  const rearg = (a: number, b: number, banned: (k: number) => boolean) => {
    for (let t = a; t < b; t++) {
      let best = 0, bv = -1;
      for (let k = 0; k < K; k++) if (!banned(k) && P[t * K + k] > bv) { bv = P[t * K + k]; best = k; }
      ids[t] = best;
    }
  };
  const segs: [number, number][] = [];
  let st = 0;
  for (let t = 0; t <= T; t++) {
    if (t === T || (g.space && ids[t] === g.space)) { if (t > st) segs.push([st, t]); st = t + 1; }
  }
  for (const [a, b] of segs) {
    const em: number[] = [];
    for (let t = a; t < b; t++) if (ids[t] !== 0) em.push(ids[t]);
    if (!em.length) continue;
    const hasLat = em.some((k) => g.lat.has(k)), hasDev = em.some((k) => g.dev.has(k));
    const hasDd = em.some((k) => g.ddig.has(k)), hasAd = em.some((k) => g.adig.has(k));
    let script: "lat" | "dev" | null = null;
    if (hasLat && !hasDev) script = "lat";
    else if (hasLat && hasDev) script = mass(a, b, g.lat) > mass(a, b, g.dev) ? "lat" : "dev";
    else if (!hasDev && hasDd && !hasAd && em.length <= 2 && mass(a, b, g.lat) >= 0.3 * mass(a, b, g.ddig)) script = "lat";
    if (script === "lat") rearg(a, b, (k) => g.dev.has(k) || g.ddig.has(k));
    else if (script === "dev") rearg(a, b, (k) => g.lat.has(k));
    let hasA = false, hasD = false;
    for (let t = a; t < b; t++) { if (g.adig.has(ids[t])) hasA = true; if (g.ddig.has(ids[t])) hasD = true; }
    if (hasA && hasD) {
      const keepAscii = mass(a, b, g.adig) >= mass(a, b, g.ddig);
      rearg(a, b, (k) => (keepAscii ? g.ddig.has(k) : g.adig.has(k)));
    }
  }
  if (relaxOrtho) return ids;

  const illegal = (prev: number, cur: number) => {
    if (cur === 0) return false;
    if (prev === 0 || prev === g.space) return g.matra.has(cur) || (g.halanta > 0 && cur === g.halanta) || g.top.has(cur);
    if ((g.halanta > 0 && prev === g.halanta) || g.matra.has(prev) || g.indep.has(prev)) {
      return g.matra.has(cur) || (g.halanta > 0 && cur === g.halanta);
    }
    return false;
  };
  const sumLp = (a: number, b: number, tok: number) => {
    let sum = 0;
    for (let t = a; t < b; t++) sum += Math.log(Math.max(1e-12, P[t * K + tok]));
    return sum;
  };
  for (let pass = 0; pass < 4; pass++) {
    const runs: [number, number, number][] = [];
    for (let t = 0; t < T;) {
      const c = ids[t], t0 = t;
      while (t < T && ids[t] === c) t++;
      if (c !== 0) runs.push([c, t0, t]);
    }
    let fixed = false;
    for (let ri = 0; ri < runs.length; ri++) {
      const [cur, a, b] = runs[ri];
      const prev = ri > 0 ? runs[ri - 1][0] : 0;
      if (!illegal(prev, cur)) continue;
      const origCur = sumLp(a, b, cur);
      let bestCurSc = -1e9, bestCur = 0;
      for (let tok = 0; tok < K; tok++) {
        if (!illegal(prev, tok)) {
          const sc = sumLp(a, b, tok);
          if (sc > bestCurSc) { bestCurSc = sc; bestCur = tok; }
        }
      }
      const deltaA = bestCurSc - origCur;
      let deltaB = -1e9, bestPrev = 0;
      if (ri > 0) {
        const [pt, pa, pb] = runs[ri - 1];
        const prev2 = ri > 1 ? runs[ri - 2][0] : 0;
        const origPrev = sumLp(pa, pb, pt);
        let bestPrevSc = -1e9;
        for (let tok = 0; tok < K; tok++) {
          if (!illegal(prev2, tok) && !illegal(tok, cur)) {
            const sc = sumLp(pa, pb, tok);
            if (sc > bestPrevSc) { bestPrevSc = sc; bestPrev = tok; }
          }
        }
        deltaB = bestPrevSc - origPrev;
      }
      if (deltaA >= deltaB) { for (let t = a; t < b; t++) ids[t] = bestCur; }
      else { const [, pa, pb] = runs[ri - 1]; for (let t = pa; t < pb; t++) ids[t] = bestPrev; }
      fixed = true;
      break;
    }
    if (!fixed) break;
  }
  return ids;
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

async function infer(m: LoadedModel, inp: Float32Array, W: number, relaxOrtho = false) {
  const H = m.geo.height;
  const t0 = performance.now();
  const out = await m.session.run({ [m.session.inputNames[0]]: new ort.Tensor("float32", inp, [1, 1, H, W]) });
  const ms = performance.now() - t0;
  const lg = out[m.session.outputNames[0]];
  const [, T, K] = lg.dims;
  const data = lg.data as Float32Array;
  const ids = scriptDecode(data, T, K, m.groups, relaxOrtho);
  let prev = 0, text = "", conf = 0, n = 0, logp = 0;
  for (let t = 0; t < T; t++) {
    let bv = -Infinity, z = 0;
    for (let k = 0; k < K; k++) { const v = data[t * K + k]; if (v > bv) bv = v; }
    for (let k = 0; k < K; k++) z += Math.exp(data[t * K + k] - bv);
    logp -= Math.log(z);
    const best = ids[t];
    if (best !== prev && best !== 0) {
      text += m.chars[best - 1];
      conf += Math.exp(data[t * K + best] - bv) / z;
      n++;
    }
    prev = best;
  }
  return { text, conf: n ? conf / n : 0, score: logp / Math.max(1, T), ms };
}

async function recognizeBox(
  m: LoadedModel,
  gray: Float32Array,
  W: number,
  H: number,
  box: Box,
  isTableCell = false
): Promise<LineResult> {
  const geoH = m.geo.height;
  const runCrop = async (bx: number, by: number, bw: number, bh: number) => {
    const outW = Math.max(16, Math.min(m.geo.wmax, Math.round(((bw * geoH) / Math.max(1, bh)) * m.geo.wstretch)));
    return infer(m, resizeRegion(gray, W, H, bx, by, bw, bh, outW, geoH, 250), outW, isTableCell);
  };
  const [x, y, w, h] = box;
  let r = await runCrop(x, y, w, h);
  if (r.conf < 0.94) {
    const px = h * 0.5, py = h * 0.25;
    const r2 = await runCrop(x - px, y - py, w + 2 * px, h + 2 * py);
    r2.ms += r.ms;
    r = r2.score > r.score ? r2 : { ...r, ms: r2.ms };
  }
  return { box, text: r.text.trim(), confidence: r.conf, ms: r.ms, isTableCell };
}

function keepLine(l: LineResult): boolean {
  const n = [...l.text.replace(/\s/g, "")].length;
  if (n === 0 || l.box[3] < 8) return false;
  if (l.isTableCell) return l.confidence >= 0.45;
  if (l.confidence < 0.55) return false;
  if (n <= 2 && l.confidence < 0.9) return false;
  if (n <= 6 && l.confidence < 0.7) return false;
  return true;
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
    const { jobId, baseUrl, width, height, mode } = msg;
    latestJobId = jobId;
    const rgba = new Uint8ClampedArray(msg.rgba);

    try {
      const model = await getModel(baseUrl, jobId);
      if (latestJobId !== jobId) return;

      const tStart = performance.now();
      const aspect = width / Math.max(1, height);
      const effectiveMode: Exclude<LayoutMode, "auto"> =
        mode !== "auto" ? mode : aspect > 4.2 && height < 220 ? "line" : "notebook";

      post({ type: "status", jobId, text: "Preparing page…", downloadPct: null });
      const lum = suppressRedMarks(rgba, width, height);
      const { fl: rawGray } = flatten(lum, width, height);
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

        let boxes = await detectBoxes(det, rgba, width, height);
        if (latestJobId !== jobId) return;

        if (detectedTables.length) {
          boxes = boxes.filter((b) => !boxInsideTables(b, detectedTables));
        }

        if (effectiveMode === "notebook") {
          if (boxes.length) {
            const split1 = splitTallBoxes(boxes, cleanGray, width, height);
            const rows = splitTallBoxes(mergeRows(split1, 2.2), cleanGray, width, height);
            boxes = rows.map(([x, y, w, h]) => {
              const px = Math.round(0.35 * h), py = Math.round(0.08 * h);
              const x0 = Math.max(0, x - px), y0 = Math.max(0, y - py);
              const x1 = Math.min(width, x + w + px), y1 = Math.min(height, y + h + py);
              return [x0, y0, x1 - x0, y1 - y0] as Box;
            });
          } else if (!detectedTables.length) {
            boxes = segmentLinesFallback(cleanGray, width, height);
          }
        }

        // Recognize non-table lines
        for (let i = 0; i < boxes.length; i++) {
          if (latestJobId !== jobId) return;
          post({ type: "status", jobId, text: `Reading text line ${i + 1} of ${boxes.length}…` });
          const line = await recognizeBox(model, cleanGray, width, height, boxes[i], false);
          if (latestJobId !== jobId) return;
          if (keepLine(line)) {
            results.push(line);
            docBlocks.push({ y: line.box[1], text: line.text });
            post({ type: "line", jobId, line });
          }
        }

        // 3. Recognize each table cell-by-cell (preserving colSpan/rowSpan & multi-line merged cells)
        for (let ti = 0; ti < detectedTables.length; ti++) {
          const tbl = detectedTables[ti];
          const grid: string[][] = Array.from({ length: tbl.rows }, () => Array(tbl.cols).fill(""));
          const cellResults: TableCellResult[] = [];
          const nonEmptyCount = tbl.cells.filter((c) => c.cropBoxes.length > 0).length;
          let doneCells = 0;

          for (const cell of tbl.cells) {
            if (latestJobId !== jobId) return;
            const parts: string[] = [];
            if (cell.cropBoxes.length > 0) {
              doneCells++;
              post({
                type: "status",
                jobId,
                text: `Reading table ${ti + 1}/${detectedTables.length} · cell ${doneCells}/${nonEmptyCount}…`,
              });
              for (const crop of cell.cropBoxes) {
                if (latestJobId !== jobId) return;
                const line = await recognizeBox(model, cleanGray, width, height, crop, true);
                if (latestJobId !== jobId) return;
                if (keepLine(line)) {
                  parts.push(line.text);
                  results.push(line);
                  post({ type: "line", jobId, line });
                }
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
          const tRes: TableResult = { box: tbl.box, rows: tbl.rows, cols: tbl.cols, grid, cells: cellResults, markdown };
          tableResults.push(tRes);
          docBlocks.push({ y: tbl.box[1], text: markdown });
          post({ type: "table", jobId, table: tRes });
        }
      }

      if (latestJobId !== jobId) return;
      // Sort final document output in top-to-bottom reading order
      docBlocks.sort((a, b) => a.y - b.y);
      results.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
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
