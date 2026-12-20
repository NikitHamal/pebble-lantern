/* Client-side Active-Learning Dataset Exporter for Glyph OCR retraining.
   Generates a 100% on-device ZIP archive containing:
   - crops/*.png        : unmodified PNG crops for human-verified field corrections
   - labels.csv         : verified image,label pairs compatible with glyph-ocr/glyph/nepali_real.py
   - hard_crops/*.png   : unmodified PNG crops for dropped low-confidence lines
   - metadata.jsonl     : full provenance & preprocessing metadata (nested crop/document paths so
                          nepali_real.py discover() always selects table:labels.csv) */

import type { Box } from "./detect";
import type { DocType, ExtractedField } from "./docParsers";
import type { LineResult } from "./ocrClient";
import { createZip, type ZipEntry } from "./zip";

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

export interface DatasetMetadataEntry {
  kind: "verified_field" | "dropped_line";
  fieldKey?: string;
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
  correctedText: string | null;
  confidence: number | null;
  rawConfidence: number | null;
  usedPadTta: boolean;
  blurBoost: boolean;
  suppressRedMarks: boolean;
  docType: DocType;
  splitHint: SplitHint;
}

export interface ExportPageInput {
  docId: string;
  docName: string;
  pageNumber: number;
  docType: DocType;
  blurBoost: boolean;
  suppressRedMarks: boolean;
  fields: ExtractedField[];
  droppedLines: LineResult[];
  rawCanvas: HTMLCanvasElement | null;
}

export interface ExportBundleResult {
  zipBytes: Uint8Array;
  verifiedCount: number;
  hardCropCount: number;
  labelsCsv: string;
  metadataJsonl: string;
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

export async function buildActiveLearningBundle(
  pages: ExportPageInput[],
  encodeCrop: CropPngEncoder = encodeCanvasCropPng
): Promise<ExportBundleResult> {
  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [];
  const labelRows: string[] = ["image,label"];
  const metadataLines: string[] = [];

  let verifiedIdx = 0;
  let hardIdx = 0;

  for (const page of pages) {
    const splitHint = computeSplitHint(`${page.docId}:${page.docName}`);
    const docSlug = sanitizeSlug(page.docName);

    // 1. Verified human-edited fields -> crops/*.png + labels.csv + metadata.jsonl
    for (const field of page.fields) {
      if (!field.userEdited) continue;
      const correctedText = field.nepali.trim();
      if (!correctedText || !field.sourceBox || !page.rawCanvas) continue;

      const cropBox = field.sourceRecognitionBox ?? field.sourceBox;
      const cropped = await encodeCrop(page.rawCanvas, cropBox);
      if (!cropped) continue;

      verifiedIdx++;
      const seq = String(verifiedIdx).padStart(4, "0");
      const cropPath = `crops/${docSlug}_p${page.pageNumber}_${sanitizeSlug(field.key)}_${seq}.png`;
      entries.push({ name: cropPath, data: cropped.png });
      labelRows.push(`${escapeCsvCell(cropPath)},${escapeCsvCell(correctedText)}`);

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
        box: field.sourceBox,
        recognitionBox: cropBox,
        rawOcr: field.initialRawOcr ?? field.rawOcr ?? "",
        correctedText,
        confidence: field.sourceConfidence ?? null,
        rawConfidence: field.sourceRawConfidence ?? field.sourceConfidence ?? null,
        usedPadTta: Boolean(field.sourceUsedPadTta),
        blurBoost: page.blurBoost,
        suppressRedMarks: page.suppressRedMarks,
        docType: page.docType,
        splitHint,
      };
      metadataLines.push(JSON.stringify(meta));
    }

    // 2. Dropped low-confidence lines -> hard_crops/*.png + metadata.jsonl (never in labels.csv)
    for (const line of page.droppedLines) {
      if (!page.rawCanvas) continue;
      const recBox = line.recognitionBox ?? line.box;
      const cropped = await encodeCrop(page.rawCanvas, recBox);
      if (!cropped) continue;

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
        correctedText: null,
        confidence: line.confidence,
        rawConfidence: line.rawConfidence ?? line.confidence,
        usedPadTta: Boolean(line.usedPadTta),
        blurBoost: page.blurBoost,
        suppressRedMarks: page.suppressRedMarks,
        docType: page.docType,
        splitHint,
      };
      metadataLines.push(JSON.stringify(meta));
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
  };
}

export function downloadZipBytes(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
