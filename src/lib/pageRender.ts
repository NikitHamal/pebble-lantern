/* Draws one page of a PDF or image onto a canvas for reading and preview. */

import type { PDFPageProxy } from "pdfjs-dist";
import { findContentBox } from "./contentBox";
import type { Box } from "./detect";
import { boundedSize, LIMITS, validateFile } from "./limits";
import type { PdfDocumentCache } from "./pagePreparationCache";
import { rotateCanvas90, type PageRotation } from "./pageRotation";

/** PDF points to pixels: about 160 dpi for a whole page, up to 360 dpi for a small document on it. */
const PAGE_SCALE = 2.2;
const MAX_CONTENT_SCALE = 5;
const PROBE_SIDE = 800;

export interface RenderedPage {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
  pageCount: number;
  rotation: PageRotation;
}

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

/** Looks for a small document on a shrunken copy of the page. The box is in the page's own pixels. */
function probeContent(page: HTMLCanvasElement): Box | null {
  const scale = Math.min(1, PROBE_SIDE / Math.max(page.width, page.height));
  const { canvas, ctx } = createCanvas(page.width * scale, page.height * scale, "Unable to read this page.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(page, 0, 0, canvas.width, canvas.height);
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  release(canvas);
  const box = findContentBox(data, width, height);
  if (!box) return null;
  const sx = page.width / width;
  const sy = page.height / height;
  return [box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy];
}

async function renderPdfPage(page: PDFPageProxy): Promise<HTMLCanvasElement> {
  const failure = "Unable to render this PDF page.";
  const base = page.getViewport({ scale: 1 });
  const desired = boundedSize(base.width * PAGE_SCALE, base.height * PAGE_SCALE);
  const scale = Math.min(desired.width / base.width, desired.height / base.height);
  const viewport = page.getViewport({ scale });
  const whole = createCanvas(
    Math.min(desired.width, viewport.width),
    Math.min(desired.height, viewport.height),
    failure
  );
  await page.render({ canvasContext: whole.ctx, viewport }).promise;

  const box = probeContent(whole.canvas);
  if (!box) return whole.canvas;
  const [x, y, w, h] = box.map((v) => v / scale);
  const size = boundedSize(w * MAX_CONTENT_SCALE, h * MAX_CONTENT_SCALE);
  const zoom = Math.min(size.width / w, size.height / h);
  release(whole.canvas);
  const part = createCanvas(w * zoom, h * zoom, failure);
  await page.render({
    canvasContext: part.ctx,
    viewport: page.getViewport({ scale: zoom, offsetX: -x * zoom, offsetY: -y * zoom }),
  }).promise;
  return part.canvas;
}

async function renderImage(file: File): Promise<HTMLCanvasElement> {
  const failure = "Unable to render this image.";
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error("This image could not be opened. Save it as JPG or PNG and open it again.");
  });
  try {
    if (bmp.width * bmp.height > LIMITS.sourcePixels) {
      throw new Error("This image exceeds 50 megapixels. Resize it before importing.");
    }
    const target = boundedSize(bmp.width, bmp.height);
    const whole = createCanvas(target.width, target.height, failure);
    whole.ctx.drawImage(bmp, 0, 0, whole.canvas.width, whole.canvas.height);

    const box = probeContent(whole.canvas);
    if (!box) return whole.canvas;
    const sx = bmp.width / whole.canvas.width;
    const sy = bmp.height / whole.canvas.height;
    const [x, y, w, h] = [box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy];
    const size = boundedSize(w, h);
    release(whole.canvas);
    const part = createCanvas(size.width, size.height, failure);
    part.ctx.drawImage(bmp, x, y, w, h, 0, 0, part.canvas.width, part.canvas.height);
    return part.canvas;
  } finally {
    bmp.close();
  }
}

export async function renderPage(
  docId: string,
  file: File,
  pdfCache: PdfDocumentCache,
  pageNumber = 1,
  rotation: PageRotation = 0
): Promise<RenderedPage> {
  validateFile(file);

  let source: HTMLCanvasElement;
  let pageCount = 1;
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const pdf = await pdfCache.getDocument(docId, file);
    pageCount = pdf.numPages;
    if (pageCount > LIMITS.pages) {
      throw new Error(`This PDF exceeds ${LIMITS.pages} pages. Split it into smaller documents.`);
    }
    const page = await pdf.getPage(Math.max(1, Math.min(pageNumber, pageCount)));
    try {
      source = await renderPdfPage(page);
    } finally {
      page.cleanup();
    }
  } else {
    source = await renderImage(file);
  }

  const canvas = rotateCanvas90(source, rotation);
  if (canvas !== source) release(source);
  return { canvas, w: canvas.width, h: canvas.height, pageCount, rotation };
}
