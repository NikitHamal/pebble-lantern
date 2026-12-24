/** Counts the rows of text in a picture by its bands of ink, up to `limit`. A crop of a paragraph can be as wide and
 *  low as one line of writing, and would be unreadable if squeezed into one. */
export function countTextRows(rgba: Uint8ClampedArray, width: number, height: number, limit = 2): number {
  const luma = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  for (let i = 0; i < luma.length; i++) {
    luma[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
    histogram[luma[i]]++;
  }
  const level = (share: number) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) if ((seen += histogram[v]) >= share * luma.length) return v;
    return 255;
  };
  const [dark, median, light] = [level(0.02), level(0.5), level(0.98)];
  if (light - dark < 40) return 0;
  // The paper is the commoner side, so light text on a dark band counts too.
  const darkInk = light - median <= median - dark;
  const cut = darkInk ? median - 0.4 * (median - dark) : median + 0.4 * (light - median);

  const ink = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let n = 0;
    for (let x = y * width; x < (y + 1) * width; x++) if (darkInk ? luma[x] < cut : luma[x] > cut) n++;
    // A ruled line or the edge of a frame is not a row of text.
    ink[y] = n > width * 0.75 ? 0 : n;
  }
  const strongest = ink.reduce((a, b) => Math.max(a, b), 0);
  if (!strongest) return 0;

  // A row of writing is a dense band. Marks above and below the letters are sparse, and belong to it.
  const bands: number[] = [];
  let start = -1;
  for (let y = 0; y <= height; y++) {
    const dense = y < height && ink[y] > strongest * 0.16;
    if (dense && start < 0) start = y;
    if (!dense && start >= 0) {
      bands.push(y - start);
      start = -1;
    }
  }
  const tallest = Math.max(...bands);
  return Math.min(limit, bands.filter((h) => h >= Math.max(5, tallest * 0.5)).length);
}
