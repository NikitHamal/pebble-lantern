import type { Box } from "./detect";

export type Region = { box: Box };

const MAX_XY_CUT_DEPTH = 12;

function sortLeafRegions<T extends Region>(regions: T[]): T[] {
  return [...regions].sort((a, b) => {
    const dy = a.box[1] - b.box[1];
    return Math.abs(dy) < Math.min(a.box[3], b.box[3]) * 0.4 ? a.box[0] - b.box[0] : dy;
  });
}

/** Conservative recursive XY cuts: vertical gutters separate columns, whole-width whitespace separates sections. */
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
      const validSplit = axis === 0 ? i >= 2 && sorted.length - i >= 2 : true;
      if (validSplit && space > largest) {
        largest = space;
        split = i;
      }
      end = Math.max(end, sorted[i].box[axis] + sorted[i].box[axis + 2]);
    }
    return { sorted, largest, split };
  };

  const x = gap(0);
  const y = gap(1);
  const cut =
    x.largest >= lineHeight * 2 && x.split >= 2 && regions.length - x.split >= 2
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
