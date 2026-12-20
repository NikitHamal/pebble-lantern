import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../limits";
import { deskewCanvas, estimateCanvasSkew } from "../preprocess";

type Matrix2D = [number, number, number, number, number, number];

function parseHexColor(color: string): [number, number, number, number] {
  if (color === "#ffffff" || color === "white") return [255, 255, 255, 255];
  if (color === "#000000" || color === "black") return [0, 0, 0, 255];
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  }
  return [255, 255, 255, 255];
}

class MockCanvas2DContext {
  fillStyle = "#000000";
  private m: Matrix2D = [1, 0, 0, 1, 0, 0];
  private stack: Matrix2D[] = [];

  constructor(private readonly canvas: MockCanvas) {}

  save(): void {
    this.stack.push([...this.m]);
  }

  restore(): void {
    const prev = this.stack.pop();
    if (prev) this.m = prev;
  }

  translate(tx: number, ty: number): void {
    const [a, b, c, d, e, f] = this.m;
    this.m = [a, b, c, d, a * tx + c * ty + e, b * tx + d * ty + f];
  }

  scale(sx: number, sy: number): void {
    const [a, b, c, d, e, f] = this.m;
    this.m = [a * sx, b * sx, c * sy, d * sy, e, f];
  }

  rotate(rad: number): void {
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const [a, b, c, d, e, f] = this.m;
    this.m = [
      a * cos + c * sin,
      b * cos + d * sin,
      -a * sin + c * cos,
      -b * sin + d * cos,
      e,
      f,
    ];
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const [r, g, b, a] = parseHexColor(this.fillStyle);
    const dstW = this.canvas.width;
    const dstH = this.canvas.height;
    const data = this.canvas.data;
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(dstW, Math.ceil(x + w));
    const y1 = Math.min(dstH, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      let off = (py * dstW + x0) * 4;
      for (let px = x0; px < x1; px++) {
        data[off] = r;
        data[off + 1] = g;
        data[off + 2] = b;
        data[off + 3] = a;
        off += 4;
      }
    }
  }

  drawImage(src: MockCanvas, dx: number, dy: number, dw?: number, dh?: number): void {
    const srcW = src.width;
    const srcH = src.height;
    const dstW = this.canvas.width;
    const dstH = this.canvas.height;
    if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return;

    const sxScale = dw !== undefined ? dw / srcW : 1;
    const syScale = dh !== undefined ? dh / srcH : 1;

    // Compose current transform with translate(dx, dy) * scale(sxScale, syScale)
    const [a0, b0, c0, d0, e0, f0] = this.m;
    const ma = a0 * sxScale;
    const mb = b0 * sxScale;
    const mc = c0 * syScale;
    const md = d0 * syScale;
    const me = a0 * dx + c0 * dy + e0;
    const mf = b0 * dx + d0 * dy + f0;

    const det = ma * md - mb * mc;
    if (Math.abs(det) < 1e-12) return;
    const invDet = 1 / det;
    const ia = md * invDet;
    const ib = -mb * invDet;
    const ic = -mc * invDet;
    const id = ma * invDet;
    const ie = -(ia * me + ic * mf);
    const if_ = -(ib * me + id * mf);

    // Compute destination bounding box of the 4 transformed source corners
    const corners: [number, number][] = [
      [0, 0],
      [srcW, 0],
      [0, srcH],
      [srcW, srcH],
    ];
    let minX = dstW;
    let maxX = -1;
    let minY = dstH;
    let maxY = -1;
    for (const [cx, cy] of corners) {
      const tx = ma * cx + mc * cy + me;
      const ty = mb * cx + md * cy + mf;
      if (tx < minX) minX = tx;
      if (tx > maxX) maxX = tx;
      if (ty < minY) minY = ty;
      if (ty > maxY) maxY = ty;
    }

    const x0 = Math.max(0, Math.floor(minX));
    const x1 = Math.min(dstW, Math.ceil(maxX));
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(dstH, Math.ceil(maxY));

    const srcData = src.data;
    const dstData = this.canvas.data;
    for (let y = y0; y < y1; y++) {
      const py = y + 0.5;
      const rowOff = y * dstW;
      for (let x = x0; x < x1; x++) {
        const px = x + 0.5;
        const sx = ia * px + ic * py + ie;
        const sy = ib * px + id * py + if_;
        if (sx >= 0 && sx < srcW && sy >= 0 && sy < srcH) {
          const sOff = ((sy | 0) * srcW + (sx | 0)) * 4;
          const dOff = (rowOff + x) * 4;
          dstData[dOff] = srcData[sOff];
          dstData[dOff + 1] = srcData[sOff + 1];
          dstData[dOff + 2] = srcData[sOff + 2];
          dstData[dOff + 3] = srcData[sOff + 3];
        }
      }
    }
  }

  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } {
    if (x === 0 && y === 0 && w === this.canvas.width && h === this.canvas.height) {
      return { data: this.canvas.data };
    }
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) {
      const srcStart = ((y + row) * this.canvas.width + x) * 4;
      out.set(this.canvas.data.subarray(srcStart, srcStart + w * 4), row * w * 4);
    }
    return { data: out };
  }
}

class MockCanvas {
  private _width = 0;
  private _height = 0;
  data = new Uint8ClampedArray(0);
  private ctx: MockCanvas2DContext | null = null;

  get width(): number {
    return this._width;
  }
  set width(v: number) {
    this._width = v | 0;
    this.resize();
  }

  get height(): number {
    return this._height;
  }
  set height(v: number) {
    this._height = v | 0;
    this.resize();
  }

  private resize(): void {
    const len = Math.max(0, this._width * this._height * 4);
    this.data = new Uint8ClampedArray(len);
    this.ctx = new MockCanvas2DContext(this);
  }

  getContext(): MockCanvas2DContext {
    if (!this.ctx) this.ctx = new MockCanvas2DContext(this);
    return this.ctx;
  }
}

/** Creates a synthetic document canvas tilted clockwise by `angleDeg`, with 4 dark corner markers. */
function makeTiltedDocumentCanvas(
  w: number,
  h: number,
  angleDeg: number,
  options?: { halfPageShadow?: boolean; cornerMarkers?: boolean }
): { canvas: MockCanvas; markerCenters: [number, number][] } {
  const canvas = new MockCanvas();
  canvas.width = w;
  canvas.height = h;
  const data = canvas.data;

  const halfShadow = options?.halfPageShadow ?? false;
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      let bg = 248;
      if (halfShadow) {
        // Strong brightness gradient covering the left half of the page (90 -> 150) vs bright right half (245)
        bg = x < w * 0.5 ? Math.round(90 + (60 * x) / (w * 0.5)) : 245;
      }
      const off = (rowOff + x) * 4;
      data[off] = bg;
      data[off + 1] = bg;
      data[off + 2] = bg;
      data[off + 3] = 255;
    }
  }

  // Draw crisp multi-line horizontal text rotated clockwise by angleDeg around the page center
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = w * 0.5;
  const cy = h * 0.5;
  const lineSpacing = Math.max(24, Math.round(h / 14));
  const strokeH = Math.max(4, Math.round(h / 160));
  const halfTextW = w * 0.34;
  const halfTextH = h * 0.34;

  for (let ly = -halfTextH; ly <= halfTextH; ly += lineSpacing) {
    for (let dy = 0; dy < strokeH; dy++) {
      for (let lx = -halfTextW; lx <= halfTextW; lx += 1) {
        // Dashed word-like blocks along each line
        if (Math.floor((lx + halfTextW) / Math.max(6, Math.round(w / 80))) % 4 === 0) continue;
        const rx = Math.round(cx + lx * cos - (ly + dy) * sin);
        const ry = Math.round(cy + lx * sin + (ly + dy) * cos);
        if (rx >= 0 && rx < w && ry >= 0 && ry < h) {
          const off = (ry * w + rx) * 4;
          const ink = Math.max(10, data[off] - 85);
          data[off] = ink;
          data[off + 1] = ink;
          data[off + 2] = ink;
        }
      }
    }
  }

  const markerSize = Math.max(16, Math.round(Math.min(w, h) * 0.02));
  const inset = Math.max(8, Math.round(markerSize * 0.5));
  const markerCenters: [number, number][] = [
    [inset + markerSize / 2, inset + markerSize / 2],
    [w - inset - markerSize / 2, inset + markerSize / 2],
    [inset + markerSize / 2, h - inset - markerSize / 2],
    [w - inset - markerSize / 2, h - inset - markerSize / 2],
  ];

  if (options?.cornerMarkers) {
    for (const [mx, my] of markerCenters) {
      const x0 = Math.max(0, Math.floor(mx - markerSize / 2));
      const y0 = Math.max(0, Math.floor(my - markerSize / 2));
      const x1 = Math.min(w, Math.ceil(mx + markerSize / 2));
      const y1 = Math.min(h, Math.ceil(my + markerSize / 2));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * w + x) * 4;
          data[off] = 15;
          data[off + 1] = 15;
          data[off + 2] = 15;
        }
      }
    }
  }

  return { canvas, markerCenters };
}

function hasDarkInkNear(canvas: MockCanvas, cx: number, cy: number, radius = 8): boolean {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const x1 = Math.min(canvas.width - 1, Math.ceil(cx + radius));
  const y1 = Math.min(canvas.height - 1, Math.ceil(cy + radius));
  let darkCount = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const off = (y * canvas.width + x) * 4;
      if (canvas.data[off] < 80) darkCount++;
    }
  }
  return darkCount >= 10;
}

let createdCanvases: MockCanvas[] = [];

beforeEach(() => {
  createdCanvases = [];
  vi.stubGlobal("document", {
    createElement: (tag: string) => {
      if (tag !== "canvas") throw new Error(`Unexpected element: ${tag}`);
      const c = new MockCanvas();
      createdCanvases.push(c);
      return c;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preprocess: estimateCanvasSkew & deskewCanvas", () => {
  it("expands dimensions and preserves all 4 corner ink markers on a 1600x2200 canvas tilted by 10° and 15°", () => {
    for (const angleDeg of [10, 15]) {
      const { canvas: src, markerCenters } = makeTiltedDocumentCanvas(1600, 2200, angleDeg, {
        cornerMarkers: true,
      });

      const { canvas: outRaw, skewAngle } = deskewCanvas(src as unknown as HTMLCanvasElement, 15);
      const out = outRaw as unknown as MockCanvas;

      expect(Math.abs(skewAngle - angleDeg)).toBeLessThan(0.75);
      // Output width and total pixel area expand relative to the 1600x2200 source
      expect(out.width).toBeGreaterThan(src.width);
      expect(out.width * out.height).toBeGreaterThan(src.width * src.height);
      // Bounded by LIMITS.renderSide and LIMITS.renderPixels
      expect(out.width).toBeLessThanOrEqual(LIMITS.renderSide);
      expect(out.height).toBeLessThanOrEqual(LIMITS.renderSide);
      expect(out.width * out.height).toBeLessThanOrEqual(LIMITS.renderPixels);

      // Verify every corner marker is mapped strictly inside the output canvas and retains dark ink
      const rad = (-skewAngle * Math.PI) / 180;
      const cosAbs = Math.abs(Math.cos(rad));
      const sinAbs = Math.abs(Math.sin(rad));
      const rotW = Math.ceil(src.width * cosAbs + src.height * sinAbs);
      const rotH = Math.ceil(src.width * sinAbs + src.height * cosAbs);
      const drawScale = Math.min(1, out.width / rotW, out.height / rotH);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      for (const [mx, my] of markerCenters) {
        const dx = mx - src.width / 2;
        const dy = my - src.height / 2;
        const px = out.width / 2 + drawScale * (dx * cos - dy * sin);
        const py = out.height / 2 + drawScale * (dx * sin + dy * cos);
        expect(px).toBeGreaterThan(0);
        expect(px).toBeLessThan(out.width);
        expect(py).toBeGreaterThan(0);
        expect(py).toBeLessThan(out.height);
        expect(hasDarkInkNear(out, px, py)).toBe(true);
      }
    }
  });

  it("obeys LIMITS.renderSide and LIMITS.renderPixels when expanding a near-limit 2400x1600 canvas at 15°", () => {
    const { canvas: src, markerCenters } = makeTiltedDocumentCanvas(2400, 1600, 15, {
      cornerMarkers: true,
    });

    const { canvas: outRaw, skewAngle } = deskewCanvas(src as unknown as HTMLCanvasElement, 15);
    const out = outRaw as unknown as MockCanvas;

    expect(Math.abs(skewAngle - 15)).toBeLessThan(0.75);
    expect(out.width).toBeLessThanOrEqual(LIMITS.renderSide);
    expect(out.height).toBeLessThanOrEqual(LIMITS.renderSide);
    expect(out.width * out.height).toBeLessThanOrEqual(LIMITS.renderPixels);

    const rad = (-skewAngle * Math.PI) / 180;
    const rotW = Math.ceil(src.width * Math.abs(Math.cos(rad)) + src.height * Math.abs(Math.sin(rad)));
    const rotH = Math.ceil(src.width * Math.abs(Math.sin(rad)) + src.height * Math.abs(Math.cos(rad)));
    const drawScale = Math.min(1, out.width / rotW, out.height / rotH);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    for (const [mx, my] of markerCenters) {
      const dx = mx - src.width / 2;
      const dy = my - src.height / 2;
      const px = out.width / 2 + drawScale * (dx * cos - dy * sin);
      const py = out.height / 2 + drawScale * (dx * sin + dy * cos);
      expect(px).toBeGreaterThan(0);
      expect(px).toBeLessThan(out.width);
      expect(py).toBeGreaterThan(0);
      expect(py).toBeLessThan(out.height);
      expect(hasDarkInkNear(out, px, py)).toBe(true);
    }
  });

  it("expands both width and height to exact rotated bounds on smaller canvases without clipping", () => {
    const { canvas: src, markerCenters } = makeTiltedDocumentCanvas(600, 800, 12, {
      cornerMarkers: true,
    });

    const { canvas: outRaw, skewAngle } = deskewCanvas(src as unknown as HTMLCanvasElement, 15);
    const out = outRaw as unknown as MockCanvas;

    const rad = (-skewAngle * Math.PI) / 180;
    const expectedW = Math.ceil(src.width * Math.abs(Math.cos(rad)) + src.height * Math.abs(Math.sin(rad)));
    const expectedH = Math.ceil(src.width * Math.abs(Math.sin(rad)) + src.height * Math.abs(Math.cos(rad)));

    expect(out.width).toBe(expectedW);
    expect(out.height).toBe(expectedH);
    expect(out.width).toBeGreaterThan(src.width);
    expect(out.height).toBeGreaterThan(src.height);

    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    for (const [mx, my] of markerCenters) {
      const dx = mx - src.width / 2;
      const dy = my - src.height / 2;
      const px = out.width / 2 + (dx * cos - dy * sin);
      const py = out.height / 2 + (dx * sin + dy * cos);
      expect(hasDarkInkNear(out, px, py)).toBe(true);
    }
  });

  it("recovers skew angle within 0.5° when a strong brightness gradient covers half of the page", () => {
    for (const targetAngle of [8.5, -10]) {
      createdCanvases = [];
      const { canvas: src } = makeTiltedDocumentCanvas(800, 600, targetAngle, {
        halfPageShadow: true,
      });

      const estimated = estimateCanvasSkew(src as unknown as HTMLCanvasElement, 15);
      expect(Math.abs(estimated - targetAngle)).toBeLessThanOrEqual(0.5);

      // Confirm downsampled canvas stays within <= 360px footprint
      expect(createdCanvases.length).toBe(1);
      expect(Math.max(createdCanvases[0].width, createdCanvases[0].height)).toBeLessThanOrEqual(360);
    }
  });
});
