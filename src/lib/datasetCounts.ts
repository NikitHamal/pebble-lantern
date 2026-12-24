/* Lightweight active-learning export classification and counting helpers.
   Kept separate from datasetExport.ts / zip.ts so App.tsx can compute exact badge counts
   in sync with buildActiveLearningBundle() without pulling export/ZIP code into the entry chunk. */

import type { Box } from "./detect";
import type { ExtractedField } from "./docMeta";
import type { LineResult } from "./recognition";
import type { TableCellResult, TableResult } from "./table";

const REVIEW_CONFIDENCE_THRESHOLD = 0.85;

export type ResolvedExportLabel =
  | { status: "verified"; label: string; reconstructed: boolean }
  | { status: "ambiguous"; reason: string };

/**
 * Resolve the CTC-safe full-line label for an edited ExtractedField.
 * - Full-line matches export directly as verified.
 * - Inline prefix-stripped matches substitute only the matched value span when unambiguous.
 * - Suffix-stripped splits or ambiguous partial-line edits route to hard_crops/ instead of labels.csv.
 */
export function resolveExportLabel(field: ExtractedField): ResolvedExportLabel {
  const correctedValue = field.nepali.trim();
  const fullLine = (field.sourceLineText ?? "").trim();
  const rawValue = (field.initialRawOcr ?? field.rawOcr ?? "").trim();
  const prefixStripped = Boolean(field.sourcePrefixStripped);
  const suffixStripped = Boolean(field.sourceSuffixStripped);

  if (suffixStripped) {
    return { status: "ambiguous", reason: "suffix_stripped_split" };
  }

  const isPartialLine =
    prefixStripped || (fullLine.length > 0 && rawValue.length > 0 && fullLine !== rawValue);

  if (!isPartialLine) {
    return { status: "verified", label: correctedValue, reconstructed: false };
  }

  if (!fullLine || !rawValue) {
    return { status: "ambiguous", reason: "missing_full_line_or_raw_value" };
  }

  const firstIdx = fullLine.indexOf(rawValue);
  if (firstIdx === -1) {
    return { status: "ambiguous", reason: "raw_value_not_found_in_line" };
  }

  const lastIdx = fullLine.lastIndexOf(rawValue);
  if (firstIdx !== lastIdx) {
    return { status: "ambiguous", reason: "multiple_value_occurrences_in_line" };
  }

  const prefix = fullLine.slice(0, firstIdx);
  const suffix = fullLine.slice(firstIdx + rawValue.length);
  const trimmedPrefix = prefix.trim();
  if (trimmedPrefix && correctedValue.startsWith(trimmedPrefix)) {
    const label = `${correctedValue}${suffix}`.trim();
    return { status: "verified", label, reconstructed: true };
  }

  const reconstructed = `${prefix}${correctedValue}${suffix}`.trim();
  return { status: "verified", label: reconstructed, reconstructed: true };
}

export function unionBoxes(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[0] + b[2] > maxX) maxX = b[0] + b[2];
    if (b[1] + b[3] > maxY) maxY = b[1] + b[3];
  }
  if (!Number.isFinite(minX)) return null;
  const w = Math.max(0, maxX - minX);
  const h = Math.max(0, maxY - minY);
  if (w <= 0 || h <= 0) return null;
  return [minX, minY, w, h];
}

export type ResolvedTableCellExport =
  | { status: "skip" }
  | { status: "verified"; label: string; box: Box; recognitionBox: Box }
  | { status: "ambiguous"; reason: string; partialEdit: string; box: Box; recognitionBox: Box };

/**
 * Resolve export routing for a human-edited TableCellResult.
 * - Unedited or empty cells are never exported.
 * - Single-line edited cells with a single cropBox export as verified -> crops/ + labels.csv.
 * - Multi-line merged cells or cells with multi-line text / missing single-line crop route to hard_crops/.
 */
export function resolveTableCellExport(cell: TableCellResult): ResolvedTableCellExport {
  if (!cell.userEdited) return { status: "skip" };
  const correctedValue = cell.text.trim();
  if (!correctedValue) return { status: "skip" };

  const cropBoxes = cell.cropBoxes ?? [];
  const unionCrop = unionBoxes(cropBoxes);
  const recBox = cell.recognitionBox ?? (cropBoxes.length === 1 ? cropBoxes[0] : unionCrop);
  if (!recBox) return { status: "skip" };

  const hasNewline = /[\r\n]/.test(correctedValue);
  if (cropBoxes.length === 1 && !hasNewline) {
    return {
      status: "verified",
      label: correctedValue,
      box: cropBoxes[0],
      recognitionBox: recBox,
    };
  }

  const reason =
    cropBoxes.length > 1
      ? "multi_line_table_cell"
      : hasNewline
        ? "multi_line_text"
        : "no_detected_line_crop";

  return {
    status: "ambiguous",
    reason,
    partialEdit: correctedValue,
    box: unionCrop ?? recBox,
    recognitionBox: recBox,
  };
}

export function isHumanVerifiedField(field: ExtractedField): boolean {
  return Boolean(field.userEdited || field.confirmed);
}

export function isReviewLine(line: LineResult): boolean {
  if (line.review === true) return true;
  if (line.review === false) return false;
  return typeof line.confidence === "number" && line.confidence < REVIEW_CONFIDENCE_THRESHOLD;
}

export function boxDedupKey(box: Box): string {
  return `${Math.round(box[0])},${Math.round(box[1])},${Math.round(box[2])},${Math.round(box[3])}`;
}

export function recordBoxKeys(set: Set<string>, boxes: readonly (Box | undefined | null)[]): void {
  for (const b of boxes) {
    if (b) set.add(boxDedupKey(b));
  }
}

export function hasAnyRecordedBox(
  set: ReadonlySet<string>,
  boxes: readonly (Box | undefined | null)[]
): boolean {
  for (const b of boxes) {
    if (b && set.has(boxDedupKey(b))) return true;
  }
  return false;
}

export interface DatasetCountPageInput {
  fields: readonly ExtractedField[];
  lines?: readonly LineResult[];
  tables?: readonly TableResult[];
  droppedLines: readonly LineResult[];
}

export interface DatasetItemCounts {
  verified: number;
  hard: number;
  verifiedFields: number;
  verifiedTableCells: number;
  ambiguousEdits: number;
  droppedLines: number;
  reviewLines: number;
}

export function areDatasetItemCountsEqual(a: DatasetItemCounts, b: DatasetItemCounts): boolean {
  return (
    a.verified === b.verified &&
    a.hard === b.hard &&
    a.verifiedFields === b.verifiedFields &&
    a.verifiedTableCells === b.verifiedTableCells &&
    a.ambiguousEdits === b.ambiguousEdits &&
    a.droppedLines === b.droppedLines &&
    a.reviewLines === b.reviewLines
  );
}

export function pageHasExportableItems(page: DatasetCountPageInput): boolean {
  const counts = countDatasetExportItems([page]);
  return counts.verified > 0 || counts.hard > 0;
}

export function countDatasetExportItems(pages: readonly DatasetCountPageInput[]): DatasetItemCounts {
  const counts: DatasetItemCounts = {
    verified: 0,
    hard: 0,
    verifiedFields: 0,
    verifiedTableCells: 0,
    ambiguousEdits: 0,
    droppedLines: 0,
    reviewLines: 0,
  };

  for (const page of pages) {
    const exportedBoxes = new Set<string>();

    for (const field of page.fields) {
      if (!isHumanVerifiedField(field)) continue;
      if (!field.nepali.trim() || !field.sourceBox) continue;
      const resolved = resolveExportLabel(field);
      recordBoxKeys(exportedBoxes, [field.sourceBox, field.sourceRecognitionBox]);
      if (resolved.status === "ambiguous") {
        counts.hard++;
        counts.ambiguousEdits++;
      } else {
        counts.verified++;
        counts.verifiedFields++;
      }
    }

    for (const table of page.tables ?? []) {
      for (const cell of table.cells ?? []) {
        const resolved = resolveTableCellExport(cell);
        if (resolved.status === "skip") continue;
        recordBoxKeys(exportedBoxes, [
          ...(cell.cropBoxes ?? []),
          cell.recognitionBox,
          resolved.box,
          resolved.recognitionBox,
        ]);
        if (resolved.status === "ambiguous") {
          counts.hard++;
          counts.ambiguousEdits++;
        } else {
          counts.verified++;
          counts.verifiedTableCells++;
        }
      }
    }

    for (const line of page.droppedLines) {
      recordBoxKeys(exportedBoxes, [line.box, line.recognitionBox]);
      counts.hard++;
      counts.droppedLines++;
    }

    for (const line of page.lines ?? []) {
      if (!isReviewLine(line)) continue;
      if (hasAnyRecordedBox(exportedBoxes, [line.box, line.recognitionBox])) continue;
      recordBoxKeys(exportedBoxes, [line.box, line.recognitionBox]);
      counts.hard++;
      counts.reviewLines++;
    }
  }

  return counts;
}
