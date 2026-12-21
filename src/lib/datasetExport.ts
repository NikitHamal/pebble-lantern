/* Client-side Active-Learning Dataset Exporter for Glyph OCR retraining.
   Generates a 100% on-device ZIP archive containing:
   - crops/*.png        : unmodified PNG crops for human-verified field corrections
   - labels.csv         : verified image,label pairs compatible with glyph-ocr/glyph/nepali_real.py
   - hard_crops/*.png   : unmodified PNG crops for dropped low-confidence lines
   - metadata.jsonl     : full provenance & preprocessing metadata (nested crop/document paths so
                          nepali_real.py discover() always selects table:labels.csv) */

import manifest from "../../models.lock.json";
import {
  countDatasetExportItems,
  hasAnyRecordedBox,
  isReviewLine,
  recordBoxKeys,
  resolveExportLabel,
  resolveTableCellExport,
  type DatasetCountPageInput,
  type DatasetItemCounts,
  type ResolvedExportLabel,
  type ResolvedTableCellExport,
} from "./datasetCounts";
import type { Box } from "./detect";
import type { DocType, ExtractedField } from "./docParsers";
import { boundedSize } from "./limits";
import type { LineResult } from "./ocrClient";
import {
  evictOldestPreparedCanvases,
  getMatchingPreparedCanvas,
  type PreparedCanvasEntry,
} from "./pagePreparationCache";
import type { PageRotation } from "./pageRotation";
import type { TableResult } from "./table";
import { createZip, type ZipEntry } from "./zip";

export {
  countDatasetExportItems,
  isReviewLine,
  resolveExportLabel,
  resolveTableCellExport,
  type DatasetCountPageInput,
  type DatasetItemCounts,
  type ResolvedExportLabel,
  type ResolvedTableCellExport,
};

export interface FieldEditDiff {
  fieldKey: string;
  fieldLabel: string;
  initialRawOcr: string;
  previousNepali: string;
  correctedNepali: string;
  previousEnglish: string;
  correctedEnglish: string;
  sourceBox?: Box;
  sourceConfidence?: number;
  editedAt: string;
}

export type SplitHint = "train" | "val" | "test";
export type ConsentStatus = "user_consented" | "internal_only" | "unverified" | "commercial_approved";

export const EXPORT_CONSENT_OPTIONS = [
  "internal_only",
  "user_consented",
  "commercial_approved",
] as const;

export type SelectableConsentStatus = (typeof EXPORT_CONSENT_OPTIONS)[number];

export const COMMERCIAL_CONSENT_STATUSES: ReadonlySet<ConsentStatus> = new Set([
  "user_consented",
  "commercial_approved",
]);

export const COMMERCIAL_ALLOWLIST_LICENSES = [
  "proprietary-consented",
  "CC-BY-4.0",
  "CC0-1.0",
  "CC-BY-3.0",
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Unlicense",
] as const;

export type CommercialAllowlistLicense = (typeof COMMERCIAL_ALLOWLIST_LICENSES)[number];

export const DEFAULT_EXPORT_CONSENT_STATUS: SelectableConsentStatus = "internal_only";
export const DEFAULT_EXPORT_LICENSE_STATUS = "unspecified";

export interface DatasetExportSelection {
  consentStatus: SelectableConsentStatus;
  licenseStatus: string;
  commercialConsentConfirmed: boolean;
}

export function createDefaultExportSelection(): DatasetExportSelection {
  return {
    consentStatus: DEFAULT_EXPORT_CONSENT_STATUS,
    licenseStatus: DEFAULT_EXPORT_LICENSE_STATUS,
    commercialConsentConfirmed: false,
  };
}

export function isCommercialConsentStatus(status: ConsentStatus): boolean {
  return COMMERCIAL_CONSENT_STATUSES.has(status);
}

export function isAllowlistedCommercialLicense(license: string): boolean {
  return (COMMERCIAL_ALLOWLIST_LICENSES as readonly string[]).includes(license);
}

export function validateExportSelection(selection: DatasetExportSelection): {
  valid: boolean;
  commercialEligible: boolean;
  error?: string;
} {
  if (!isCommercialConsentStatus(selection.consentStatus)) {
    return { valid: true, commercialEligible: false };
  }
  if (!isAllowlistedCommercialLicense(selection.licenseStatus)) {
    return {
      valid: false,
      commercialEligible: false,
      error: "Select an allowlisted commercial license (such as proprietary-consented or CC-BY-4.0).",
    };
  }
  if (!selection.commercialConsentConfirmed) {
    return {
      valid: false,
      commercialEligible: false,
      error: "Confirm that you have rights and consent to export these crops for commercial retraining.",
    };
  }
  return { valid: true, commercialEligible: true };
}

export interface ExportBundleOptions {
  modelVersion?: string;
  modelAssetsSha256?: Record<string, string>;
  consentStatus?: ConsentStatus;
  licenseStatus?: string;
  trainOnly?: boolean;
  encodeConcurrency?: number;
}

export interface DatasetMetadataEntry {
  kind:
    | "verified_field"
    | "dropped_line"
    | "ambiguous_field"
    | "review_line"
    | "verified_table_cell"
    | "ambiguous_table_cell";
  fieldKey?: string;
  tableCell?: {
    tableIndex: number;
    row: number;
    col: number;
    rowSpan: number;
    colSpan: number;
  };
  crop: {
    path: string;
    folder: "crops" | "hard_crops";
    width: number;
    height: number;
  };
  document: {
    id: string;
    name: string;
    page: number;
  };
  box: Box;
  recognitionBox: Box;
  rawOcr: string;
  sourceLineText?: string;
  correctedText: string | null;
  partialEdit?: string;
  labelReconstructed?: boolean;
  ambiguityReason?: string;
  confidence: number | null;
  rawConfidence: number | null;
  usedPadTta: boolean;
  blurBoost: boolean;
  suppressRedMarks: boolean;
  suppressStamps: boolean;
  docType: DocType;
  splitHint: SplitHint;
  modelVersion: string;
  modelAssetsSha256: Record<string, string>;
  consentStatus: ConsentStatus;
  licenseStatus: string;
  train_only: boolean;
}

function defaultModelAssetsSha256(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const asset of manifest.assets) {
    out[asset.name] = asset.sha256;
  }
  return out;
}

export interface ResolvedPageCanvas {
  canvas: HTMLCanvasElement;
  /** Defaults to true for lazily loaded canvases so they are zeroed in a finally block after cropping. */
  temporary?: boolean;
  /** Optional cleanup hook invoked in a finally block after cropping this page. */
  release?: () => void;
}

export type PageCanvasLoader = () => Promise<HTMLCanvasElement | ResolvedPageCanvas | null>;

export interface ExportPageInput {
  docId: string;
  docName: string;
  pageNumber: number;
  docType: DocType;
  blurBoost: boolean;
  suppressRedMarks: boolean;
  suppressStamps?: boolean;
  fields: ExtractedField[];
  lines?: LineResult[];
  tables?: TableResult[];
  droppedLines: LineResult[];
  rawCanvas?: HTMLCanvasElement | null;
  loadRawCanvas?: PageCanvasLoader;
  renderCanvas?: () => Promise<HTMLCanvasElement | null>;
}

export interface ExportPageFailure {
  docId: string;
  docName: string;
  pageNumber: number;
  reason: string;
  skippedVerifiedCount: number;
  skippedHardCropCount: number;
}

/**
 * Applies the saved small-angle deskew rotation (-deskewAngle) to a re-rendered page canvas
 * using the exact bounded-size transform used by ocr.worker.ts so stored OCR boxes align 1:1.
 */
export function applyDeskewRotationToCanvas(
  source: HTMLCanvasElement,
  deskewAngle: number
): HTMLCanvasElement {
  if (Math.abs(deskewAngle) < 0.5) return source;
  const rad = (-deskewAngle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const rotW = Math.ceil(source.width * cos + source.height * sin);
  const rotH = Math.ceil(source.width * sin + source.height * cos);
  const bounded = boundedSize(rotW, rotH);

  const out = document.createElement("canvas");
  out.width = bounded.width;
  out.height = bounded.height;
  const ctx = out.getContext("2d");
  if (!ctx) {
    out.width = 0;
    out.height = 0;
    return source;
  }
  const drawScale = Math.min(1, out.width / rotW, out.height / rotH);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.save();
  ctx.translate(out.width / 2, out.height / 2);
  if (drawScale < 1) {
    ctx.scale(drawScale, drawScale);
  }
  ctx.rotate(rad);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  ctx.restore();
  return out;
}

export interface ExportBundleResult {
  zipBytes: Uint8Array;
  verifiedCount: number;
  hardCropCount: number;
  labelsCsv: string;
  metadataJsonl: string;
  failedPages: ExportPageFailure[];
}

export type CropPngEncoder = (
  canvas: HTMLCanvasElement,
  box: Box
) => Promise<{ png: Uint8Array; width: number; height: number } | null>;

export function clampBox(box: Box, maxW: number, maxH: number): Box | null {
  const x0 = Math.max(0, Math.min(maxW, Math.floor(box[0])));
  const y0 = Math.max(0, Math.min(maxH, Math.floor(box[1])));
  const x1 = Math.max(0, Math.min(maxW, Math.ceil(box[0] + box[2])));
  const y1 = Math.max(0, Math.min(maxH, Math.ceil(box[1] + box[3])));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return null;
  return [x0, y0, w, h];
}

export async function encodeCanvasCropPng(
  rawCanvas: HTMLCanvasElement,
  box: Box
): Promise<{ png: Uint8Array; width: number; height: number } | null> {
  const clamped = clampBox(box, rawCanvas.width, rawCanvas.height);
  if (!clamped) return null;
  const [x, y, w, h] = clamped;
  const cropCanvas = document.createElement("canvas");
  cropCanvas.width = w;
  cropCanvas.height = h;
  const ctx = cropCanvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(rawCanvas, x, y, w, h, 0, 0, w, h);

  const blob = await new Promise<Blob | null>((resolve) => cropCanvas.toBlob(resolve, "image/png"));
  cropCanvas.width = 0;
  cropCanvas.height = 0;
  if (!blob) return null;
  const buf = await blob.arrayBuffer();
  return { png: new Uint8Array(buf), width: w, height: h };
}

export function computeSplitHint(key: string): SplitHint {
  // Deterministic FNV-1a 32-bit hash for reproducible document-grouped splits (90% train / 5% val / 5% test)
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const bucket = h % 100;
  if (bucket < 5) return "test";
  if (bucket < 10) return "val";
  return "train";
}

function escapeCsvCell(value: string): string {
  const clean = value.replace(/\r?\n/g, " ");
  if (/[",]/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

function sanitizeSlug(s: string): string {
  const slug = s
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return slug || "doc";
}

const DEFAULT_ENCODE_CONCURRENCY = 6;

function normalizeEncodeConcurrency(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_ENCODE_CONCURRENCY;
  }
  return Math.max(1, Math.floor(value));
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.min(Math.max(1, concurrency), items.length);
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

type LoadedCanvasOutcome =
  | {
      ok: true;
      canvas: HTMLCanvasElement;
      temporary: boolean;
      release?: () => void;
    }
  | {
      ok: false;
      reason: string;
    };

function hasLiveRawCanvas(page: ExportPageInput): page is ExportPageInput & { rawCanvas: HTMLCanvasElement } {
  return Boolean(page.rawCanvas && page.rawCanvas.width > 0 && page.rawCanvas.height > 0);
}

function releaseLoadedCanvas(
  canvas: HTMLCanvasElement | null,
  temporary: boolean,
  release?: () => void
): void {
  if (release) {
    release();
  }
  if (temporary && canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function loadPageCanvas(loader: PageCanvasLoader): Promise<LoadedCanvasOutcome> {
  let canvas: HTMLCanvasElement | null = null;
  let temporary = false;
  let release: (() => void) | undefined;

  try {
    const loaded = await loader();
    if (!loaded) {
      return { ok: false, reason: "canvas_render_returned_null" };
    }
    if ("canvas" in loaded) {
      canvas = loaded.canvas;
      temporary = loaded.temporary ?? true;
      release = loaded.release;
    } else {
      canvas = loaded;
      temporary = true;
    }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error && err.message ? err.message : String(err),
    };
  }

  if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
    releaseLoadedCanvas(canvas, temporary, release);
    return { ok: false, reason: "empty_canvas" };
  }

  return { ok: true, canvas, temporary, release };
}

type PrimaryCropCandidate =
  | {
      kind: "field";
      field: ExtractedField;
      correctedValue: string;
      sourceBox: Box;
      cropBox: Box;
    }
  | {
      kind: "table_cell";
      tableIndex: number;
      cell: NonNullable<TableResult["cells"]>[number];
      resolved: Exclude<ResolvedTableCellExport, { status: "skip" }>;
      cropBox: Box;
    }
  | {
      kind: "dropped_line";
      line: LineResult;
      cropBox: Box;
    };

interface ReviewLineCandidate {
  line: LineResult;
  cropBox: Box;
}

export async function buildActiveLearningBundle(
  pages: ExportPageInput[],
  encodeCrop: CropPngEncoder = encodeCanvasCropPng,
  options: ExportBundleOptions = {}
): Promise<ExportBundleResult> {
  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [];
  const labelRows: string[] = ["image,label"];
  const metadataLines: string[] = [];

  const modelVersion = options.modelVersion ?? manifest.release;
  const modelAssetsSha256 = options.modelAssetsSha256 ?? defaultModelAssetsSha256();
  const consentStatus: ConsentStatus = options.consentStatus ?? "unverified";
  const licenseStatus = options.licenseStatus ?? "unspecified";
  const trainOnly = options.trainOnly ?? true;
  const encodeConcurrency = normalizeEncodeConcurrency(options.encodeConcurrency);

  let verifiedIdx = 0;
  let hardIdx = 0;
  const failedPages: ExportPageFailure[] = [];

  const pageCountsList = pages.map((page) => countDatasetExportItems([page]));

  let prefetched: { pageIndex: number; promise: Promise<LoadedCanvasOutcome> } | null = null;

  const findNextPrefetch = (
    currentPageIndex: number
  ): { pageIndex: number; promise: Promise<LoadedCanvasOutcome> } | null => {
    for (let nextIdx = currentPageIndex + 1; nextIdx < pages.length; nextIdx++) {
      const nextCounts = pageCountsList[nextIdx];
      if (nextCounts.verified === 0 && nextCounts.hard === 0) continue;
      const nextPage = pages[nextIdx];
      if (hasLiveRawCanvas(nextPage)) continue;
      const nextLoader = nextPage.loadRawCanvas ?? nextPage.renderCanvas;
      if (!nextLoader) continue;
      return {
        pageIndex: nextIdx,
        promise: loadPageCanvas(nextLoader),
      };
    }
    return null;
  };

  try {
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
      const page = pages[pageIndex];
      const pageCounts = pageCountsList[pageIndex];
      if (pageCounts.verified === 0 && pageCounts.hard === 0) {
        continue;
      }

      let prefetchedOutcomePromise: Promise<LoadedCanvasOutcome> | null = null;
      if (prefetched && prefetched.pageIndex === pageIndex) {
        prefetchedOutcomePromise = prefetched.promise;
        prefetched = null;
      }

      let canvas: HTMLCanvasElement | null = hasLiveRawCanvas(page) ? page.rawCanvas : null;
      let isTemporaryCanvas = false;
      let releaseCanvas: (() => void) | undefined;

      if (canvas) {
        if (prefetchedOutcomePromise) {
          const unused = await prefetchedOutcomePromise;
          if (unused.ok) {
            releaseLoadedCanvas(unused.canvas, unused.temporary, unused.release);
          }
        }
      } else {
        let outcome: LoadedCanvasOutcome;
        if (prefetchedOutcomePromise) {
          outcome = await prefetchedOutcomePromise;
        } else {
          const loader = page.loadRawCanvas ?? page.renderCanvas;
          if (!loader) {
            failedPages.push({
              docId: page.docId,
              docName: page.docName,
              pageNumber: page.pageNumber,
              reason: "missing_canvas",
              skippedVerifiedCount: pageCounts.verified,
              skippedHardCropCount: pageCounts.hard,
            });
            continue;
          }
          outcome = await loadPageCanvas(loader);
        }

        if (!outcome.ok) {
          failedPages.push({
            docId: page.docId,
            docName: page.docName,
            pageNumber: page.pageNumber,
            reason: outcome.reason,
            skippedVerifiedCount: pageCounts.verified,
            skippedHardCropCount: pageCounts.hard,
          });
          continue;
        }

        canvas = outcome.canvas;
        isTemporaryCanvas = outcome.temporary;
        releaseCanvas = outcome.release;
      }

      const activeCanvas = canvas;
      const splitHint = computeSplitHint(`${page.docId}:${page.docName}`);
      const docSlug = sanitizeSlug(page.docName);
      const suppressStamps = page.suppressStamps ?? page.suppressRedMarks;
      const exportedBoxes = new Set<string>();

      try {
        // Overlap loading the next evicted exportable page while encoding this page's crops.
        if (!prefetched) {
          prefetched = findNextPrefetch(pageIndex);
        }

        // Collect Steps 1–3 candidates in exact original order before bounded parallel encoding.
        const primaryCandidates: PrimaryCropCandidate[] = [];

        // 1. Verified human-edited fields
        for (const field of page.fields) {
          if (!field.userEdited) continue;
          const correctedValue = field.nepali.trim();
          if (!correctedValue || !field.sourceBox) continue;

          primaryCandidates.push({
            kind: "field",
            field,
            correctedValue,
            sourceBox: field.sourceBox,
            cropBox: field.sourceRecognitionBox ?? field.sourceBox,
          });
        }

        // 2. Verified human-edited table cells
        const tables = page.tables ?? [];
        for (let tableIndex = 0; tableIndex < tables.length; tableIndex++) {
          const table = tables[tableIndex];
          for (const cell of table.cells ?? []) {
            const resolved = resolveTableCellExport(cell);
            if (resolved.status === "skip") continue;

            primaryCandidates.push({
              kind: "table_cell",
              tableIndex,
              cell,
              resolved,
              cropBox: resolved.recognitionBox,
            });
          }
        }

        // 3. Dropped low-confidence lines
        for (const line of page.droppedLines) {
          primaryCandidates.push({
            kind: "dropped_line",
            line,
            cropBox: line.recognitionBox ?? line.box,
          });
        }

        const primaryEncoded = await mapWithConcurrency(
          primaryCandidates,
          encodeConcurrency,
          (candidate) => encodeCrop(activeCanvas, candidate.cropBox)
        );

        // Commit Steps 1–3 in exact original order.
        for (let i = 0; i < primaryCandidates.length; i++) {
          const cropped = primaryEncoded[i];
          if (!cropped) continue;

          const candidate = primaryCandidates[i];
          if (candidate.kind === "field") {
            const { field, correctedValue, sourceBox, cropBox } = candidate;
            recordBoxKeys(exportedBoxes, [sourceBox, field.sourceRecognitionBox]);
            const resolved = resolveExportLabel(field);

            if (resolved.status === "ambiguous") {
              hardIdx++;
              const seq = String(hardIdx).padStart(4, "0");
              const cropPath = `hard_crops/${docSlug}_p${page.pageNumber}_${sanitizeSlug(field.key)}_ambig_${seq}.png`;
              entries.push({ name: cropPath, data: cropped.png });

              const meta: DatasetMetadataEntry = {
                kind: "ambiguous_field",
                fieldKey: field.key,
                crop: {
                  path: cropPath,
                  folder: "hard_crops",
                  width: cropped.width,
                  height: cropped.height,
                },
                document: {
                  id: page.docId,
                  name: page.docName,
                  page: page.pageNumber,
                },
                box: sourceBox,
                recognitionBox: cropBox,
                rawOcr: field.initialRawOcr ?? field.rawOcr ?? "",
                ...(field.sourceLineText ? { sourceLineText: field.sourceLineText } : {}),
                correctedText: null,
                partialEdit: correctedValue,
                ambiguityReason: resolved.reason,
                confidence: field.sourceConfidence ?? null,
                rawConfidence: field.sourceRawConfidence ?? field.sourceConfidence ?? null,
                usedPadTta: Boolean(field.sourceUsedPadTta),
                blurBoost: page.blurBoost,
                suppressRedMarks: page.suppressRedMarks,
                suppressStamps,
                docType: page.docType,
                splitHint,
                modelVersion,
                modelAssetsSha256,
                consentStatus,
                licenseStatus,
                train_only: trainOnly,
              };
              metadataLines.push(JSON.stringify(meta));
              continue;
            }

            const finalLabel = resolved.label;
            verifiedIdx++;
            const seq = String(verifiedIdx).padStart(4, "0");
            const cropPath = `crops/${docSlug}_p${page.pageNumber}_${sanitizeSlug(field.key)}_${seq}.png`;
            entries.push({ name: cropPath, data: cropped.png });
            labelRows.push(`${escapeCsvCell(cropPath)},${escapeCsvCell(finalLabel)}`);

            const meta: DatasetMetadataEntry = {
              kind: "verified_field",
              fieldKey: field.key,
              crop: {
                path: cropPath,
                folder: "crops",
                width: cropped.width,
                height: cropped.height,
              },
              document: {
                id: page.docId,
                name: page.docName,
                page: page.pageNumber,
              },
              box: sourceBox,
              recognitionBox: cropBox,
              rawOcr: field.initialRawOcr ?? field.rawOcr ?? "",
              ...(field.sourceLineText ? { sourceLineText: field.sourceLineText } : {}),
              correctedText: finalLabel,
              labelReconstructed: resolved.reconstructed,
              confidence: field.sourceConfidence ?? null,
              rawConfidence: field.sourceRawConfidence ?? field.sourceConfidence ?? null,
              usedPadTta: Boolean(field.sourceUsedPadTta),
              blurBoost: page.blurBoost,
              suppressRedMarks: page.suppressRedMarks,
              suppressStamps,
              docType: page.docType,
              splitHint,
              modelVersion,
              modelAssetsSha256,
              consentStatus,
              licenseStatus,
              train_only: trainOnly,
            };
            metadataLines.push(JSON.stringify(meta));
            continue;
          }

          if (candidate.kind === "table_cell") {
            const { tableIndex, cell, resolved } = candidate;
            recordBoxKeys(exportedBoxes, [
              ...(cell.cropBoxes ?? []),
              cell.recognitionBox,
              resolved.box,
              resolved.recognitionBox,
            ]);

            const tableCellMeta = {
              tableIndex,
              row: cell.row,
              col: cell.col,
              rowSpan: Math.max(1, cell.rowSpan || 1),
              colSpan: Math.max(1, cell.colSpan || 1),
            };

            if (resolved.status === "ambiguous") {
              hardIdx++;
              const seq = String(hardIdx).padStart(4, "0");
              const cropPath = `hard_crops/${docSlug}_p${page.pageNumber}_t${tableIndex + 1}_r${cell.row}_c${cell.col}_ambig_${seq}.png`;
              entries.push({ name: cropPath, data: cropped.png });

              const meta: DatasetMetadataEntry = {
                kind: "ambiguous_table_cell",
                tableCell: tableCellMeta,
                crop: {
                  path: cropPath,
                  folder: "hard_crops",
                  width: cropped.width,
                  height: cropped.height,
                },
                document: {
                  id: page.docId,
                  name: page.docName,
                  page: page.pageNumber,
                },
                box: resolved.box,
                recognitionBox: resolved.recognitionBox,
                rawOcr: cell.initialRawOcr ?? "",
                correctedText: null,
                partialEdit: resolved.partialEdit,
                ambiguityReason: resolved.reason,
                confidence: cell.confidence ?? null,
                rawConfidence: cell.rawConfidence ?? cell.confidence ?? null,
                usedPadTta: Boolean(cell.usedPadTta),
                blurBoost: page.blurBoost,
                suppressRedMarks: page.suppressRedMarks,
                suppressStamps,
                docType: page.docType,
                splitHint,
                modelVersion,
                modelAssetsSha256,
                consentStatus,
                licenseStatus,
                train_only: trainOnly,
              };
              metadataLines.push(JSON.stringify(meta));
              continue;
            }

            verifiedIdx++;
            const seq = String(verifiedIdx).padStart(4, "0");
            const cropPath = `crops/${docSlug}_p${page.pageNumber}_t${tableIndex + 1}_r${cell.row}_c${cell.col}_${seq}.png`;
            entries.push({ name: cropPath, data: cropped.png });
            labelRows.push(`${escapeCsvCell(cropPath)},${escapeCsvCell(resolved.label)}`);

            const meta: DatasetMetadataEntry = {
              kind: "verified_table_cell",
              tableCell: tableCellMeta,
              crop: {
                path: cropPath,
                folder: "crops",
                width: cropped.width,
                height: cropped.height,
              },
              document: {
                id: page.docId,
                name: page.docName,
                page: page.pageNumber,
              },
              box: resolved.box,
              recognitionBox: resolved.recognitionBox,
              rawOcr: cell.initialRawOcr ?? "",
              correctedText: resolved.label,
              confidence: cell.confidence ?? null,
              rawConfidence: cell.rawConfidence ?? cell.confidence ?? null,
              usedPadTta: Boolean(cell.usedPadTta),
              blurBoost: page.blurBoost,
              suppressRedMarks: page.suppressRedMarks,
              suppressStamps,
              docType: page.docType,
              splitHint,
              modelVersion,
              modelAssetsSha256,
              consentStatus,
              licenseStatus,
              train_only: trainOnly,
            };
            metadataLines.push(JSON.stringify(meta));
            continue;
          }

          const { line, cropBox: recBox } = candidate;
          recordBoxKeys(exportedBoxes, [line.box, line.recognitionBox]);
          hardIdx++;
          const seq = String(hardIdx).padStart(4, "0");
          const cropPath = `hard_crops/${docSlug}_p${page.pageNumber}_drop_${seq}.png`;
          entries.push({ name: cropPath, data: cropped.png });

          const meta: DatasetMetadataEntry = {
            kind: "dropped_line",
            crop: {
              path: cropPath,
              folder: "hard_crops",
              width: cropped.width,
              height: cropped.height,
            },
            document: {
              id: page.docId,
              name: page.docName,
              page: page.pageNumber,
            },
            box: line.box,
            recognitionBox: recBox,
            rawOcr: line.text,
            sourceLineText: line.text,
            correctedText: null,
            confidence: line.confidence,
            rawConfidence: line.rawConfidence ?? line.confidence,
            usedPadTta: Boolean(line.usedPadTta),
            blurBoost: page.blurBoost,
            suppressRedMarks: page.suppressRedMarks,
            suppressStamps,
            docType: page.docType,
            splitHint,
            modelVersion,
            modelAssetsSha256,
            consentStatus,
            licenseStatus,
            train_only: trainOnly,
          };
          metadataLines.push(JSON.stringify(meta));
        }

        // 4. Low-confidence recognized lines (review: true / confidence < 0.85) -> hard_crops/*.png (deduplicated)
        const seenReviewBoxes = new Set<string>(exportedBoxes);
        const reviewCandidates: ReviewLineCandidate[] = [];
        for (const line of page.lines ?? []) {
          if (!isReviewLine(line)) continue;
          if (hasAnyRecordedBox(seenReviewBoxes, [line.box, line.recognitionBox])) continue;
          recordBoxKeys(seenReviewBoxes, [line.box, line.recognitionBox]);
          reviewCandidates.push({
            line,
            cropBox: line.recognitionBox ?? line.box,
          });
        }

        const reviewEncoded = await mapWithConcurrency(
          reviewCandidates,
          encodeConcurrency,
          (candidate) => encodeCrop(activeCanvas, candidate.cropBox)
        );

        for (let i = 0; i < reviewCandidates.length; i++) {
          const cropped = reviewEncoded[i];
          if (!cropped) continue;

          const { line, cropBox: recBox } = reviewCandidates[i];
          recordBoxKeys(exportedBoxes, [line.box, line.recognitionBox]);
          hardIdx++;
          const seq = String(hardIdx).padStart(4, "0");
          const cropPath = `hard_crops/${docSlug}_p${page.pageNumber}_review_${seq}.png`;
          entries.push({ name: cropPath, data: cropped.png });

          const meta: DatasetMetadataEntry = {
            kind: "review_line",
            crop: {
              path: cropPath,
              folder: "hard_crops",
              width: cropped.width,
              height: cropped.height,
            },
            document: {
              id: page.docId,
              name: page.docName,
              page: page.pageNumber,
            },
            box: line.box,
            recognitionBox: recBox,
            rawOcr: line.text,
            sourceLineText: line.text,
            correctedText: null,
            confidence: line.confidence,
            rawConfidence: line.rawConfidence ?? line.confidence,
            usedPadTta: Boolean(line.usedPadTta),
            blurBoost: page.blurBoost,
            suppressRedMarks: page.suppressRedMarks,
            suppressStamps,
            docType: page.docType,
            splitHint,
            modelVersion,
            modelAssetsSha256,
            consentStatus,
            licenseStatus,
            train_only: trainOnly,
          };
          metadataLines.push(JSON.stringify(meta));
        }
      } finally {
        releaseLoadedCanvas(canvas, isTemporaryCanvas, releaseCanvas);
      }
    }
  } finally {
    if (prefetched) {
      const pending = prefetched;
      prefetched = null;
      try {
        const resolved = await pending.promise;
        if (resolved.ok) {
          releaseLoadedCanvas(resolved.canvas, resolved.temporary, resolved.release);
        }
      } catch {
        // loadPageCanvas catches loader errors; guard defensively
      }
    }
  }

  const labelsCsv = `${labelRows.join("\n")}\n`;
  const metadataJsonl = metadataLines.length ? `${metadataLines.join("\n")}\n` : "";

  entries.push({ name: "labels.csv", data: encoder.encode(labelsCsv) });
  entries.push({ name: "metadata.jsonl", data: encoder.encode(metadataJsonl) });

  const zipBytes = createZip(entries);
  return {
    zipBytes,
    verifiedCount: verifiedIdx,
    hardCropCount: hardIdx,
    labelsCsv,
    metadataJsonl,
    failedPages,
  };
}

export function downloadZipBytes(bytes: Uint8Array, filename: string): void {
  const part: Uint8Array<ArrayBuffer> =
    bytes.buffer instanceof ArrayBuffer
      ? (bytes as Uint8Array<ArrayBuffer>)
      : new Uint8Array(bytes);
  const blob = new Blob([part], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface ExportPacketPageRecord {
  docType: DocType;
  rotation: PageRotation;
  deskewAngle: number;
  blurBoost: boolean;
  suppressRedMarks: boolean;
  suppressStamps: boolean;
  fields: ExtractedField[];
  lines: LineResult[];
  tables: TableResult[];
  droppedLines: LineResult[];
}

export interface ExportPacketDocRecord {
  id: string;
  name: string;
  file: File;
  pages: Record<number, ExportPacketPageRecord>;
}

export interface ExportPacketDatasetOptions {
  packet: ExportPacketDocRecord[];
  rawCanvases: Map<string, PreparedCanvasEntry>;
  maxCachedRawCanvases: number;
  renderPageCanvas: (
    docId: string,
    file: File,
    pageNumber: number,
    rotation: PageRotation
  ) => Promise<{ canvas: HTMLCanvasElement }>;
  selection: DatasetExportSelection;
}

export async function exportPacketDataset({
  packet,
  rawCanvases,
  maxCachedRawCanvases,
  renderPageCanvas,
  selection,
}: ExportPacketDatasetOptions): Promise<ExportBundleResult> {
  const pageInputs: ExportPageInput[] = [];
  for (const doc of packet) {
    const sortedPages = Object.entries(doc.pages)
      .map(([pageKey, pg]) => ({ pageNumber: Number(pageKey), pg }))
      .sort((a, b) => a.pageNumber - b.pageNumber);
    for (const { pageNumber, pg } of sortedPages) {
      const cached = getMatchingPreparedCanvas(rawCanvases, doc.id, pageNumber, pg.rotation);
      const hasMatchingCanvas =
        cached !== null && Math.abs(cached.deskewAngle - pg.deskewAngle) < 0.01;
      pageInputs.push({
        docId: doc.id,
        docName: doc.name,
        pageNumber,
        docType: pg.docType,
        blurBoost: pg.blurBoost,
        suppressRedMarks: pg.suppressRedMarks,
        suppressStamps: pg.suppressStamps,
        fields: pg.fields,
        lines: pg.lines,
        tables: pg.tables,
        droppedLines: pg.droppedLines,
        rawCanvas: hasMatchingCanvas ? cached.canvas : null,
        loadRawCanvas: async () => {
          const liveCached = getMatchingPreparedCanvas(
            rawCanvases,
            doc.id,
            pageNumber,
            pg.rotation
          );
          if (liveCached && Math.abs(liveCached.deskewAngle - pg.deskewAngle) < 0.01) {
            return { canvas: liveCached.canvas, temporary: false };
          }
          // Reserve 2 slots for the active page canvas + 1 prefetched evicted page canvas.
          evictOldestPreparedCanvases(rawCanvases, Math.max(0, maxCachedRawCanvases - 2));
          const rendered = await renderPageCanvas(doc.id, doc.file, pageNumber, pg.rotation);
          if (Math.abs(pg.deskewAngle) >= 0.5) {
            const deskewed = applyDeskewRotationToCanvas(rendered.canvas, pg.deskewAngle);
            if (deskewed !== rendered.canvas) {
              rendered.canvas.width = 0;
              rendered.canvas.height = 0;
            }
            return { canvas: deskewed, temporary: true };
          }
          return { canvas: rendered.canvas, temporary: true };
        },
      });
    }
  }
  const bundle = await buildActiveLearningBundle(pageInputs, undefined, {
    consentStatus: selection.consentStatus,
    licenseStatus: selection.licenseStatus,
  });
  if (bundle.verifiedCount > 0 || bundle.hardCropCount > 0 || bundle.failedPages.length === 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadZipBytes(bundle.zipBytes, `pebble-lantern-dataset-${stamp}.zip`);
  }
  return bundle;
}
