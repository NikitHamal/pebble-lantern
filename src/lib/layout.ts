import type { Box } from "./detect";

export type Region = { box: Box };

const MAX_XY_CUT_DEPTH = 12;

type RowGroup<T extends Region> = {
  cy: number;
  h: number;
  minY: number;
  maxY: number;
  items: T[];
};

function medianLineHeight<T extends Region>(regions: T[]): number {
  const heights = regions
    .map((r) => r.box[3])
    .filter((h) => h > 0)
    .sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)] || 20;
}

function overlapsHorizontally<T extends Region>(a: T, b: T): boolean {
  return Math.min(a.box[0] + a.box[2], b.box[0] + b.box[2]) > Math.max(a.box[0], b.box[0]);
}

function overlapsVertically(aMinY: number, aMaxY: number, bMinY: number, bMaxY: number): boolean {
  return Math.min(aMaxY, bMaxY) > Math.max(aMinY, bMinY);
}

function isTallBlockSide<T extends Region>(
  singleSide: T[],
  otherRows: RowGroup<T>[],
  lineHeight: number
): boolean {
  if (singleSide.length !== 1 || otherRows.length < 2) return false;
  const block = singleSide[0];
  const blockH = block.box[3];
  if (blockH < lineHeight * 2) return false;
  const blockMinY = block.box[1];
  const blockMaxY = blockMinY + blockH;
  let overlappedRows = 0;
  for (const row of otherRows) {
    if (overlapsVertically(blockMinY, blockMaxY, row.minY, row.maxY)) {
      overlappedRows++;
      if (overlappedRows >= 2) return true;
    }
  }
  return false;
}

function groupRows<T extends Region>(
  regions: T[],
  lineHeight = medianLineHeight(regions)
): RowGroup<T>[] {
  const sorted = [...regions].sort(
    (a, b) => a.box[1] + a.box[3] / 2 - (b.box[1] + b.box[3] / 2)
  );
  const rows: RowGroup<T>[] = [];
  for (const region of sorted) {
    const minY = region.box[1];
    const maxY = region.box[1] + region.box[3];
    const cy = minY + region.box[3] / 2;
    const h = region.box[3];
    const last = rows[rows.length - 1];
    const maxH = last ? Math.max(h, last.h) : h;
    const mergeH =
      last && maxH > lineHeight * 2 ? Math.min(h, last.h, lineHeight * 2) : maxH;
    const stacksVerticallyOverExisting =
      last !== undefined &&
      last.items.some(
        (item) =>
          overlapsHorizontally(region, item) &&
          !overlapsVertically(minY, maxY, item.box[1], item.box[1] + item.box[3])
      );
    if (last && !stacksVerticallyOverExisting && Math.abs(cy - last.cy) < 0.5 * mergeH) {
      last.items.push(region);
      last.minY = Math.min(last.minY, minY);
      last.maxY = Math.max(last.maxY, maxY);
      last.h = last.maxY - last.minY;
      last.cy = (last.minY + last.maxY) / 2;
    } else {
      rows.push({ cy, h, minY, maxY, items: [region] });
    }
  }
  return rows;
}

function sortLeafRegions<T extends Region>(regions: T[]): T[] {
  return groupRows(regions).flatMap((row) =>
    [...row.items].sort((a, b) => a.box[0] - b.box[0])
  );
}

function rowWidth<T extends Region>(row: RowGroup<T>): number {
  let minX = Infinity;
  let maxX = -Infinity;
  for (const item of row.items) {
    minX = Math.min(minX, item.box[0]);
    maxX = Math.max(maxX, item.box[0] + item.box[2]);
  }
  return Math.max(0, maxX - minX);
}

function hasCompactRowClusters<T extends Region>(
  rows: RowGroup<T>[],
  gutter: number,
  lineHeight: number
): boolean {
  for (const row of rows) {
    if (row.items.length <= 1) continue;
    const ordered = [...row.items].sort((a, b) => a.box[0] - b.box[0]);
    const maxWordGap = Math.max(row.h, lineHeight) * 2.5;
    let end = ordered[0].box[0] + ordered[0].box[2];
    for (let i = 1; i < ordered.length; i++) {
      const intraGap = ordered[i].box[0] - end;
      if (intraGap >= gutter || intraGap > maxWordGap) {
        return false;
      }
      end = Math.max(end, ordered[i].box[0] + ordered[i].box[2]);
    }
  }
  return true;
}

type FormAlignment = "form" | "two-row-aligned" | "none";

/** Classifies whether left and right columns form row-aligned key-value pairs,
 *  a two-row wide-gutter symmetric sub-band, or independent columns. */
function classifyFormAlignment<T extends Region>(
  leftRows: RowGroup<T>[],
  rightRows: RowGroup<T>[],
  gutter: number,
  lineHeight: number
): FormAlignment {
  if (
    !hasCompactRowClusters(leftRows, gutter, lineHeight) ||
    !hasCompactRowClusters(rightRows, gutter, lineHeight)
  ) {
    return "none";
  }

  let matched = 0;
  let ri = 0;
  for (let li = 0; li < leftRows.length && ri < rightRows.length; ) {
    const l = leftRows[li];
    const r = rightRows[ri];
    if (Math.abs(l.cy - r.cy) < 0.5 * Math.max(l.h, r.h)) {
      matched++;
      li++;
      ri++;
    } else if (l.cy < r.cy) {
      li++;
    } else {
      ri++;
    }
  }

  const minRows = Math.min(leftRows.length, rightRows.length);
  if (matched < 2 || matched / minRows < 0.75) {
    return "none";
  }

  if (leftRows.length !== rightRows.length) {
    const sparser = leftRows.length < rightRows.length ? leftRows : rightRows;
    const denser = leftRows.length < rightRows.length ? rightRows : leftRows;
    const firstSparser = sparser[0];
    const lastSparser = sparser[sparser.length - 1];
    const firstDenser = denser[0];
    const lastDenser = denser[denser.length - 1];
    const topTol = 0.5 * Math.max(firstSparser.h, firstDenser.h);
    const bottomTol = 0.5 * Math.max(lastSparser.h, lastDenser.h);
    if (firstSparser.cy < firstDenser.cy - topTol || lastSparser.cy > lastDenser.cy + bottomTol) {
      return "none";
    }
  }

  // Three or more aligned rows indicate a key-value form table
  if (matched >= 3) {
    return "form";
  }

  // For exactly 2 aligned rows, allow splitting when a wide page gutter separates symmetric columns
  const leftWidth = Math.max(...leftRows.map(rowWidth));
  const rightWidth = Math.max(...rightRows.map(rowWidth));
  const wideGutter = gutter >= lineHeight * 4.5;
  const symmetricColumns =
    Math.min(leftWidth, rightWidth) / Math.max(1, Math.max(leftWidth, rightWidth)) >= 0.75;
  return wideGutter && symmetricColumns ? "two-row-aligned" : "form";
}

/** Rejects vertical column cuts when left and right sides form row-aligned key-value pairs,
 *  permitting compact multi-box row clusters and blank optional rows while preserving
 *  vertical cuts for independent multi-column bodies, dual-sided scans, and stray margin boxes. */
function isFormRowAligned<T extends Region>(
  leftRows: RowGroup<T>[],
  rightRows: RowGroup<T>[],
  gutter: number,
  lineHeight: number
): boolean {
  return classifyFormAlignment(leftRows, rightRows, gutter, lineHeight) === "form";
}

function isFormBand<T extends Region>(band: T[]): boolean {
  if (band.length < 4) return false;
  const lineHeight = medianLineHeight(band);
  const sorted = [...band].sort((a, b) => a.box[0] - b.box[0]);
  let end = sorted[0].box[0] + sorted[0].box[2];
  let bestGutter = 0;
  let bestAligned = false;

  for (let i = 1; i < sorted.length; i++) {
    const space = sorted[i].box[0] - end;
    if (space >= lineHeight * 2 && i >= 2 && sorted.length - i >= 2 && space > bestGutter) {
      const leftRows = groupRows(sorted.slice(0, i), lineHeight);
      const rightRows = groupRows(sorted.slice(i), lineHeight);
      if (leftRows.length >= 2 && rightRows.length >= 2) {
        bestGutter = space;
        bestAligned = isFormRowAligned(leftRows, rightRows, space, lineHeight);
      }
    }
    end = Math.max(end, sorted[i].box[0] + sorted[i].box[2]);
  }

  return bestAligned;
}

type CutCandidate<T extends Region> = {
  sorted: T[];
  largest: number;
  split: number;
  formAligned: boolean;
};

function findFormSeparatingYCut<T extends Region>(
  y: CutCandidate<T>,
  lineHeight: number
): CutCandidate<T> | null {
  const minBandGap = lineHeight * 0.7;
  if (y.largest < minBandGap) return null;

  const top = y.sorted.slice(0, y.split);
  const bottom = y.sorted.slice(y.split);
  if (isFormBand(top) || isFormBand(bottom)) {
    return y;
  }

  let end = y.sorted[0].box[1] + y.sorted[0].box[3];
  let bestGap = 0;
  let bestSplit = 0;
  for (let i = 1; i < y.sorted.length; i++) {
    const space = y.sorted[i].box[1] - end;
    if (space >= minBandGap && space > bestGap && i !== y.split) {
      const candidateTop = y.sorted.slice(0, i);
      const candidateBottom = y.sorted.slice(i);
      if (isFormBand(candidateTop) || isFormBand(candidateBottom)) {
        bestGap = space;
        bestSplit = i;
      }
    }
    end = Math.max(end, y.sorted[i].box[1] + y.sorted[i].box[3]);
  }

  return bestSplit > 0
    ? { sorted: y.sorted, largest: bestGap, split: bestSplit, formAligned: false }
    : null;
}

function analyzeNonFormColumnBand<T extends Region>(
  band: T[]
): { hasNonFormCut: boolean; twoRowAligned: boolean } {
  if (band.length < 3) {
    return { hasNonFormCut: false, twoRowAligned: false };
  }
  const lineHeight = medianLineHeight(band);
  const sorted = [...band].sort((a, b) => a.box[0] - b.box[0]);
  let end = sorted[0].box[0] + sorted[0].box[2];
  let largest = 0;
  let split = 0;
  let twoRowAligned = false;

  for (let i = 1; i < sorted.length; i++) {
    const space = sorted[i].box[0] - end;
    if (space > largest && space >= lineHeight * 2) {
      const leftPart = sorted.slice(0, i);
      const rightPart = sorted.slice(i);
      const leftRows = groupRows(leftPart, lineHeight);
      const rightRows = groupRows(rightPart, lineHeight);
      if (i >= 2 && sorted.length - i >= 2 && leftRows.length >= 2 && rightRows.length >= 2) {
        const alignment = classifyFormAlignment(leftRows, rightRows, space, lineHeight);
        if (alignment !== "form") {
          largest = space;
          split = i;
          twoRowAligned = alignment === "two-row-aligned";
        }
      } else if (
        isTallBlockSide(leftPart, rightRows, lineHeight) ||
        isTallBlockSide(rightPart, leftRows, lineHeight)
      ) {
        largest = space;
        split = i;
        twoRowAligned = false;
      }
    }
    end = Math.max(end, sorted[i].box[0] + sorted[i].box[2]);
  }

  return { hasNonFormCut: split > 0, twoRowAligned };
}

function largestVerticalGap<T extends Region>(sortedByY: T[]): number {
  if (sortedByY.length < 2) return 0;
  let end = sortedByY[0].box[1] + sortedByY[0].box[3];
  let maxGap = 0;
  for (let i = 1; i < sortedByY.length; i++) {
    const space = sortedByY[i].box[1] - end;
    if (space > maxGap) {
      maxGap = space;
    }
    end = Math.max(end, sortedByY[i].box[1] + sortedByY[i].box[3]);
  }
  return maxGap;
}

/** Finds the largest horizontal gap separating a form band from an independent two-column band
 *  when full-region alignment masked the vertical cut. Rejects splits into a two-row aligned
 *  sub-band unless the gap clearly exceeds the form band's internal row spacing. */
function findMixedBandYCut<T extends Region>(
  y: CutCandidate<T>,
  lineHeight: number
): CutCandidate<T> | null {
  const minBandGap = lineHeight * 0.7;
  if (y.largest < minBandGap) return null;

  let end = y.sorted[0].box[1] + y.sorted[0].box[3];
  let bestGap = 0;
  let bestSplit = 0;

  for (let i = 1; i < y.sorted.length; i++) {
    const space = y.sorted[i].box[1] - end;
    if (space >= minBandGap && space > bestGap) {
      const candidateTop = y.sorted.slice(0, i);
      const candidateBottom = y.sorted.slice(i);
      const topIsForm = isFormBand(candidateTop);
      const bottomIsForm = isFormBand(candidateBottom);
      if (topIsForm !== bottomIsForm) {
        const formBand = topIsForm ? candidateTop : candidateBottom;
        const otherBand = topIsForm ? candidateBottom : candidateTop;
        const nonForm = analyzeNonFormColumnBand(otherBand);
        if (
          nonForm.hasNonFormCut &&
          (!nonForm.twoRowAligned || space > largestVerticalGap(formBand) * 1.5)
        ) {
          bestGap = space;
          bestSplit = i;
        }
      }
    }
    end = Math.max(end, y.sorted[i].box[1] + y.sorted[i].box[3]);
  }

  return bestSplit > 0
    ? { sorted: y.sorted, largest: bestGap, split: bestSplit, formAligned: false }
    : null;
}

/** Form-aware recursive XY-cut layout ordering:
 *  - Splits horizontally across full-width whitespace bands to separate headers and aligned form bands.
 *  - Splits vertically across a column gutter only when both sides have >= 2 distinct rows
 *    and do not form row-aligned key-value pairs.
 *  - Sorts leaves by vertical center with height-proportional row grouping. */
export function orderRegions<T extends Region>(regions: T[], depth = 0): T[] {
  if (regions.length < 2) return [...regions];
  if (depth >= MAX_XY_CUT_DEPTH) return sortLeafRegions(regions);

  const lineHeight = medianLineHeight(regions);

  const gap = (axis: 0 | 1): CutCandidate<T> => {
    const sorted = [...regions].sort((a, b) => a.box[axis] - b.box[axis]);
    let end = sorted[0].box[axis] + sorted[0].box[axis + 2];
    let largest = 0;
    let split = 0;
    let formAligned = false;
    for (let i = 1; i < sorted.length; i++) {
      const space = sorted[i].box[axis] - end;
      if (space > largest) {
        if (axis === 0) {
          if (space >= lineHeight * 2) {
            const leftPart = sorted.slice(0, i);
            const rightPart = sorted.slice(i);
            const leftRows = groupRows(leftPart, lineHeight);
            const rightRows = groupRows(rightPart, lineHeight);
            if (i >= 2 && sorted.length - i >= 2 && leftRows.length >= 2 && rightRows.length >= 2) {
              if (isFormRowAligned(leftRows, rightRows, space, lineHeight)) {
                formAligned = true;
              } else {
                largest = space;
                split = i;
              }
            } else if (
              isTallBlockSide(leftPart, rightRows, lineHeight) ||
              isTallBlockSide(rightPart, leftRows, lineHeight)
            ) {
              largest = space;
              split = i;
            }
          }
        } else {
          largest = space;
          split = i;
        }
      }
      end = Math.max(end, sorted[i].box[axis] + sorted[i].box[axis + 2]);
    }
    return { sorted, largest, split, formAligned };
  };

  const x = gap(0);
  const y = gap(1);
  const hasValidY = y.largest >= lineHeight * 0.7 && y.split >= 1 && regions.length - y.split >= 1;

  if (x.split === 0 && x.formAligned) {
    const mixedY = hasValidY ? findMixedBandYCut(y, lineHeight) : null;
    if (mixedY) {
      return [
        ...orderRegions(mixedY.sorted.slice(0, mixedY.split), depth + 1),
        ...orderRegions(mixedY.sorted.slice(mixedY.split), depth + 1),
      ];
    }
    return sortLeafRegions(regions);
  }

  const preferredY = x.split > 0 && hasValidY ? findFormSeparatingYCut(y, lineHeight) : null;
  const cut = preferredY ?? (x.split > 0 ? x : hasValidY ? y : null);

  if (cut) {
    return [
      ...orderRegions(cut.sorted.slice(0, cut.split), depth + 1),
      ...orderRegions(cut.sorted.slice(cut.split), depth + 1),
    ];
  }

  return sortLeafRegions(regions);
}
