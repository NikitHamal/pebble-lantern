import type { Box } from "./detect";

export type Region = { box: Box };

const MAX_XY_CUT_DEPTH = 12;

type RowGroup<T extends Region> = { cy: number; h: number; items: T[] };

function groupRows<T extends Region>(regions: T[]): RowGroup<T>[] {
  const sorted = [...regions].sort(
    (a, b) => a.box[1] + a.box[3] / 2 - (b.box[1] + b.box[3] / 2)
  );
  const rows: RowGroup<T>[] = [];
  for (const region of sorted) {
    const cy = region.box[1] + region.box[3] / 2;
    const h = region.box[3];
    const last = rows[rows.length - 1];
    if (last && Math.abs(cy - last.cy) < 0.5 * Math.max(h, last.h)) {
      last.items.push(region);
    } else {
      rows.push({ cy, h, items: [region] });
    }
  }
  return rows;
}

function sortLeafRegions<T extends Region>(regions: T[]): T[] {
  return groupRows(regions).flatMap((row) =>
    row.items.sort((a, b) => a.box[0] - b.box[0])
  );
}

/** Rejects vertical column cuts when left and right sides form 1-to-1 row-aligned key-value pairs,
 *  while preserving vertical cuts for independent multi-column bodies and dual-sided scans. */
function isFormRowAligned<T extends Region>(
  leftPart: T[],
  rightPart: T[],
  leftRows: RowGroup<T>[],
  rightRows: RowGroup<T>[],
  gutter: number,
  lineHeight: number
): boolean {
  // Key-value forms have a single label per left row and a single value per right row
  if (leftPart.length !== leftRows.length || rightPart.length !== rightRows.length) {
    return false;
  }
  if (Math.abs(leftRows.length - rightRows.length) > 1) {
    return false;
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

  const maxRows = Math.max(leftRows.length, rightRows.length);
  if (matched < 2 || matched / maxRows < 0.75) {
    return false;
  }

  // Three or more 1-to-1 aligned rows indicate a key-value form table
  if (matched >= 3) {
    return true;
  }

  // For exactly 2 aligned rows, allow splitting when a wide page gutter separates symmetric columns
  const leftWidth = Math.max(...leftPart.map((r) => r.box[2]));
  const rightWidth = Math.max(...rightPart.map((r) => r.box[2]));
  const wideGutter = gutter >= lineHeight * 4.5;
  const symmetricColumns =
    Math.min(leftWidth, rightWidth) / Math.max(1, Math.max(leftWidth, rightWidth)) >= 0.75;
  return !(wideGutter && symmetricColumns);
}

/** Form-aware recursive XY-cut layout ordering:
 *  - Splits vertically across a column gutter only when both sides have >= 2 distinct rows
 *    and do not form 1-to-1 row-aligned key-value pairs.
 *  - Splits horizontally across full-width whitespace bands to separate headers, sections, or rows.
 *  - Sorts leaves by vertical center with height-proportional row grouping. */
export function orderRegions<T extends Region>(regions: T[], depth = 0): T[] {
  if (regions.length < 2) return [...regions];
  if (depth >= MAX_XY_CUT_DEPTH) return sortLeafRegions(regions);

  const heights = regions
    .map((r) => r.box[3])
    .filter((h) => h > 0)
    .sort((a, b) => a - b);
  const lineHeight = heights[Math.floor(heights.length / 2)] || 20;

  const gap = (axis: 0 | 1) => {
    const sorted = [...regions].sort((a, b) => a.box[axis] - b.box[axis]);
    let end = sorted[0].box[axis] + sorted[0].box[axis + 2];
    let largest = 0;
    let split = 0;
    for (let i = 1; i < sorted.length; i++) {
      const space = sorted[i].box[axis] - end;
      if (space > largest) {
        if (axis === 0) {
          if (space >= lineHeight * 2 && i >= 2 && sorted.length - i >= 2) {
            const leftPart = sorted.slice(0, i);
            const rightPart = sorted.slice(i);
            const leftRows = groupRows(leftPart);
            const rightRows = groupRows(rightPart);
            if (
              leftRows.length >= 2 &&
              rightRows.length >= 2 &&
              !isFormRowAligned(leftPart, rightPart, leftRows, rightRows, space, lineHeight)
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
    return { sorted, largest, split };
  };

  const x = gap(0);
  const y = gap(1);
  const cut =
    x.split > 0
      ? x
      : y.largest >= lineHeight * 0.7 && y.split >= 1 && regions.length - y.split >= 1
        ? y
        : null;

  if (cut) {
    return [
      ...orderRegions(cut.sorted.slice(0, cut.split), depth + 1),
      ...orderRegions(cut.sorted.slice(cut.split), depth + 1),
    ];
  }

  return sortLeafRegions(regions);
}
