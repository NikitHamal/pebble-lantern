/* Draws one page of a PDF or image onto a canvas for reading and preview. */

import type { PDFPageProxy } from "pdfjs-dist";
import { canvasToPage, type Affine } from "./affine";
import { findContentBox } from "./contentBox";
import { canvasToBlobUrl } from "./blobPreview";
import type { Box } from "./detect";
import { boundedSize, LIMITS, validateFile } from "./limits";
import type { PdfDocumentCache } from "./pagePreparationCache";
import { rotateCanvas90, type PageRotation } from "./pageRotation";

/** PDF points to pixels: about 160 dpi for a whole page, up to 360 dpi for a small document on it. */
const PAGE_SCALE = 2.2;
const MAX_CONTENT_SCALE = 5;
const PROBE_SIDE = 800;

/** One page of a document: a page of its file, or the area of that page holding one card. */
export interface DocPart {
  page: number;
  /** In fractions of the page. */
  box?: Box;
  /** The turn that sets the card in this box upright. */
  turn?: PageRotation;
}

export interface PageSource {
  file: File;
  /** Set when the document is only part of its file. */
  parts?: readonly DocPart[];
}

export interface RenderedPage {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
  pageCount: number;
  rotation: PageRotation;
  /** From canvas pixels to fractions of the page in the file. */
  toPage: Affine;
}

interface Drawn {
  canvas: HTMLCanvasElement;
  /** What was drawn, in fractions of the page. */
  area: Box;
}

const WHOLE_PAGE: Box = [0, 0, 1, 1];

function createCanvas(width: number, height: number, failure: string) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width));
  canvas.height = Math.max(1, Math.floor(height));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error(failure);
  return { canvas, ctx };
}

function release(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

function mapProbeBox(within: Box, box: Box | null, width: number, height: number): Box {
  if (!box) return within;
  return [
    within[0] + (box[0] / width) * within[2],
    within[1] + (box[1] / height) * within[3],
    (box[2] / width) * within[2],
    (box[3] / height) * within[3],
  ];
}

/** Looks for a small document in an area of the page, on a shrunken copy. Boxes are fractions of the page. */
function probeContent(source: HTMLCanvasElement | ImageBitmap, within: Box): Box {
  const [ax, ay, aw, ah] = [
    Math.max(0, within[0] * source.width),
    Math.max(0, within[1] * source.height),
    Math.max(1, within[2] * source.width),
    Math.max(1, within[3] * source.height),
  ];
  const scale = Math.min(1, PROBE_SIDE / Math.max(aw, ah));
  const { canvas, ctx } = createCanvas(aw * scale, ah * scale, "Unable to read this page.");
  let data: Uint8ClampedArray;
  let width: number;
  let height: number;
  try {
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, ax, ay, aw, ah, 0, 0, canvas.width, canvas.height);
    ({ data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height));
  } finally {
    release(canvas);
  }
  // An area already cut out for one card is drawn again in any case, so any trimming helps.
  return mapProbeBox(within, findContentBox(data, width, height, within !== WHOLE_PAGE), width, height);
}

/** Probes a sub-page PDF card box directly at probe scale without rendering the whole page first. */
async function probePdfRegion(
  page: PDFPageProxy,
  base: { width: number; height: number },
  within: Box,
  failure: string
): Promise<Box> {
  const wx = Math.max(0, within[0] * base.width);
  const wy = Math.max(0, within[1] * base.height);
  const ww = Math.max(1, within[2] * base.width);
  const wh = Math.max(1, within[3] * base.height);
  const probeScale = Math.min(PAGE_SCALE, PROBE_SIDE / Math.max(ww, wh));
  const probe = createCanvas(ww * probeScale, wh * probeScale, failure);
  let data: Uint8ClampedArray;
  let width: number;
  let height: number;
  try {
    const viewport = page.getViewport({
      scale: probeScale,
      offsetX: -wx * probeScale,
      offsetY: -wy * probeScale,
    });
    await page.render({ canvasContext: probe.ctx, viewport }).promise;
    ({ data, width, height } = probe.ctx.getImageData(0, 0, probe.canvas.width, probe.canvas.height));
  } finally {
    release(probe.canvas);
  }
  return mapProbeBox(within, findContentBox(data, width, height, true), width, height);
}

async function renderPdfPage(page: PDFPageProxy, within: Box): Promise<Drawn> {
  const failure = "Unable to render this PDF page.";
  const base = page.getViewport({ scale: 1 });
  let area: Box;
  if (within !== WHOLE_PAGE) {
    area = await probePdfRegion(page, base, within, failure);
  } else {
    const desired = boundedSize(base.width * PAGE_SCALE, base.height * PAGE_SCALE);
    const scale = Math.min(desired.width / base.width, desired.height / base.height);
    const viewport = page.getViewport({ scale });
    const whole = createCanvas(
      Math.min(desired.width, viewport.width),
      Math.min(desired.height, viewport.height),
      failure
    );
    try {
      await page.render({ canvasContext: whole.ctx, viewport }).promise;
      area = probeContent(whole.canvas, within);
    } catch (err) {
      release(whole.canvas);
      throw err;
    }
    if (area === WHOLE_PAGE) return { canvas: whole.canvas, area };
    release(whole.canvas);
  }

  const [x, y, w, h] = [
    area[0] * base.width,
    area[1] * base.height,
    Math.max(1, area[2] * base.width),
    Math.max(1, area[3] * base.height),
  ];
  const size = boundedSize(w * MAX_CONTENT_SCALE, h * MAX_CONTENT_SCALE);
  const zoom = Math.min(size.width / w, size.height / h);
  const part = createCanvas(w * zoom, h * zoom, failure);
  try {
    await page.render({
      canvasContext: part.ctx,
      viewport: page.getViewport({ scale: zoom, offsetX: -x * zoom, offsetY: -y * zoom }),
    }).promise;
  } catch (err) {
    release(part.canvas);
    throw err;
  }
  return { canvas: part.canvas, area };
}

async function renderImage(file: File, within: Box): Promise<Drawn> {
  const failure = "Unable to render this image.";
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error("This image could not be opened. Save it as JPG or PNG and open it again.");
  });
  try {
    if (bmp.width * bmp.height > LIMITS.sourcePixels) {
      throw new Error("This image exceeds 50 megapixels. Resize it before importing.");
    }
    let area: Box;
    if (within !== WHOLE_PAGE) {
      area = probeContent(bmp, within);
    } else {
      const target = boundedSize(bmp.width, bmp.height);
      const whole = createCanvas(target.width, target.height, failure);
      try {
        whole.ctx.drawImage(bmp, 0, 0, whole.canvas.width, whole.canvas.height);
        area = probeContent(whole.canvas, within);
      } catch (err) {
        release(whole.canvas);
        throw err;
      }
      if (area === WHOLE_PAGE) return { canvas: whole.canvas, area };
      release(whole.canvas);
    }
    const [x, y, w, h] = [
      area[0] * bmp.width,
      area[1] * bmp.height,
      Math.max(1, area[2] * bmp.width),
      Math.max(1, area[3] * bmp.height),
    ];
    const size = boundedSize(w, h);
    const part = createCanvas(size.width, size.height, failure);
    try {
      part.ctx.drawImage(bmp, x, y, w, h, 0, 0, part.canvas.width, part.canvas.height);
    } catch (err) {
      release(part.canvas);
      throw err;
    }
    return { canvas: part.canvas, area };
  } finally {
    bmp.close();
  }
}

export async function renderPage(
  docId: string,
  { file, parts }: PageSource,
  pdfCache: PdfDocumentCache,
  pageNumber = 1,
  rotation: PageRotation = 0
): Promise<RenderedPage> {
  validateFile(file);

  const part = parts?.[Math.max(1, Math.min(pageNumber, parts.length)) - 1];
  const within = part?.box ?? WHOLE_PAGE;
  let drawn: Drawn;
  let pageCount = 1;
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const pdf = await pdfCache.getDocument(docId, file);
    pageCount = pdf.numPages;
    if (pageCount > LIMITS.pages) {
      throw new Error(`This PDF exceeds ${LIMITS.pages} pages. Split it into smaller documents.`);
    }
    const page = await pdf.getPage(Math.max(1, Math.min(part?.page ?? pageNumber, pageCount)));
    try {
      drawn = await renderPdfPage(page, within);
    } finally {
      page.cleanup();
    }
  } else {
    drawn = await renderImage(file, within);
  }

  const canvas = rotateCanvas90(drawn.canvas, rotation);
  if (canvas !== drawn.canvas) release(drawn.canvas);
  const { width: w, height: h } = canvas;
  return {
    canvas,
    w,
    h,
    pageCount: parts?.length ?? pageCount,
    rotation,
    toPage: canvasToPage(drawn.area, rotation, w, h),
  };
}

/** Also gives the pixels to read and a preview address. */
export async function renderPageForReading(
  docId: string,
  source: PageSource,
  pdfCache: PdfDocumentCache,
  pageNumber = 1,
  rotation: PageRotation = 0
): Promise<{
  canvas: HTMLCanvasElement;
  rgba: ArrayBuffer;
  url: string;
  w: number;
  h: number;
  pageCount: number;
  rotation: PageRotation;
  toPage: Affine;
}> {
  const { canvas: rotatedCanvas, pageCount, toPage } = await renderPage(
    docId,
    source,
    pdfCache,
    pageNumber,
    rotation
  );
  const rotatedCtx = rotatedCanvas.getContext("2d", { willReadFrequently: true });
  if (!rotatedCtx) {
    rotatedCanvas.width = 0;
    rotatedCanvas.height = 0;
    throw new Error("Failed to acquire 2D canvas context.");
  }
  const url = await canvasToBlobUrl(rotatedCanvas, "image/jpeg", 0.9);
  try {
    const imgData = rotatedCtx.getImageData(0, 0, rotatedCanvas.width, rotatedCanvas.height);
    return {
      canvas: rotatedCanvas,
      rgba: imgData.data.buffer,
      url,
      w: rotatedCanvas.width,
      h: rotatedCanvas.height,
      pageCount,
      rotation,
      toPage,
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    rotatedCanvas.width = 0;
    rotatedCanvas.height = 0;
    throw err;
  }
}
