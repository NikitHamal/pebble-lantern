/* Sorts the citizenship cards in a file by person. Works on text that has already been read. */

import { chain, mapBoxToPage, turnOf, type Affine } from "./affine";
import { canvasToBlobUrl } from "./blobPreview";
import { ACT, BACK_MARKS, ENGLISH_NUMBER, FRONT_MARKS, marksIn, sideOf, TITLE, type Side } from "./cardSides";
import type { Box } from "./detect";
import { parseDocument, type ParsedDocument } from "./docParsers";
import type { LineResult } from "./ocrClient";
import type { PreparedCanvasEntry } from "./pagePreparationCache";
import type { DocPart } from "./pageRender";
import type { PageRotation } from "./pageRotation";
import { collectEntitiesFromFields, computeTranslationFingerprint } from "./translationGate";
import { defaultOfflineTranslator, translateTextWithProtection } from "./translator";

/** Marks wide enough that one card cannot have them on both its left and right halves. */
const WIDE_MARKS: readonly RegExp[] = [TITLE, ENGLISH_NUMBER, ACT];

const LETTERS = /[A-Za-z\u0904-\u0939]/g;

const top = (l: LineResult) => l.box[1];
const middle = (l: LineResult) => l.box[1] + l.box[3] / 2;

function median(values: number[]): number {
  return [...values].sort((a, b) => a - b)[values.length >> 1];
}

interface Group {
  lines: LineResult[];
  start: number;
  end: number;
}

function toGroup(lines: LineResult[], height: number): Group {
  return {
    lines,
    start: Math.min(...lines.map((l) => Math.max(top(l), middle(l) - height))),
    // A stray box can run far below its own text.
    end: Math.max(...lines.map((l) => Math.min(l.box[1] + l.box[3], middle(l) + height))),
  };
}

/** Two cards printed so close that no clear gap shows between them. */
function cutTouching(group: Group, height: number): Group[] {
  let best: { gap: number; parts: Group[] } | null = null;
  const lines = [...group.lines].sort((a, b) => middle(a) - middle(b));
  for (let i = 1; i < lines.length; i++) {
    const above = lines.slice(0, i);
    const below = lines.slice(i);
    const a = sideOf(above);
    const b = sideOf(below);
    if (!a || !b) continue;
    const marks = a === "front" ? FRONT_MARKS : BACK_MARKS;
    const other = a === "front" ? BACK_MARKS : FRONT_MARKS;
    const once = a === "front" ? TITLE : ENGLISH_NUMBER;
    const clean =
      a === b
        ? // The heading and the certificate number are each printed once per side.
          once.test(below[0].text) && above.some((l) => once.test(l.text))
        : marksIn(above, other).length === 0 && marksIn(below, marks).length === 0;
    if (!clean) continue;
    const parts = [toGroup(above, height), toGroup(below, height)];
    const gap = parts[1].start - parts[0].end;
    if (!best || gap > best.gap) best = { gap, parts };
  }
  return best ? best.parts.flatMap((part) => cutTouching(part, height)) : [group];
}

/** Lines of one column of cards, one group per card from the top down. */
function stack(lines: LineResult[], height: number): Group[] {
  const pieces: Group[] = [];
  for (const line of [...lines].sort((a, b) => top(a) - top(b))) {
    const next = toGroup([line], height);
    const last = pieces.at(-1);
    if (last && next.start - last.end < 2.2 * height) {
      last.lines.push(line);
      last.end = Math.max(last.end, next.end);
    } else {
      pieces.push(next);
    }
  }

  const cards: Group[] = [];
  let pending: Group | null = null;
  const join = (a: Group, b: Group): Group => ({
    lines: [...a.lines, ...b.lines],
    start: Math.min(a.start, b.start),
    end: Math.max(a.end, b.end),
  });
  for (const [i, piece] of pieces.entries()) {
    const side = sideOf(piece.lines);
    const last = cards.at(-1);
    if (!side) {
      // A heading or a signature on its own belongs to whichever card is nearer.
      const above = last ? piece.start - (pending ?? last).end : Infinity;
      const below = i + 1 < pieces.length ? pieces[i + 1].start - piece.end : Infinity;
      if (last && !pending && above <= below) cards[cards.length - 1] = join(last, piece);
      else pending = pending ? join(pending, piece) : piece;
      continue;
    }
    const whole: Group = pending ? join(pending, piece) : piece;
    pending = null;
    const marks = side === "front" ? FRONT_MARKS : BACK_MARKS;
    const seen = last && sideOf(last.lines) === side ? marksIn(last.lines, marks) : null;
    // The rest of the same card can only hold what is printed further down.
    const continues = seen !== null && marksIn(piece.lines, marks)[0] > seen[seen.length - 1];
    if (last && continues) cards[cards.length - 1] = join(last, whole);
    else cards.push(whole);
  }
  if (pending && cards.length) cards[cards.length - 1] = join(cards[cards.length - 1], pending);
  return cards.flatMap((card) => cutTouching(card, height));
}

/** The x position between two cards lying side by side, or null. */
function findColumnGap(lines: LineResult[]): number | null {
  const sorted = [...lines].sort((a, b) => a.box[0] - b.box[0]);
  let reach = -Infinity;
  let best: { gap: number; x: number } | null = null;
  for (const [i, line] of sorted.entries()) {
    const gap = line.box[0] - reach;
    if (i > 0 && gap > 0 && (!best || gap > best.gap)) {
      const halves = [sorted.slice(0, i), sorted.slice(i)];
      if (halves.every((half) => sideOf(half) && marksIn(half, WIDE_MARKS).length > 0)) {
        best = { gap, x: reach + gap / 2 };
      }
    }
    reach = Math.max(reach, line.box[0] + line.box[2]);
  }
  return best?.x ?? null;
}

export interface CardFace {
  side: Side;
  lines: LineResult[];
  /** In the pixels of the page image the lines were read from. */
  box: Box;
}

export function findCardFaces(allLines: readonly LineResult[], width: number, height: number): CardFace[] {
  const lines = allLines.filter((l) => (l.text.match(LETTERS)?.length ?? 0) >= 3 || /[०-९0-9]{3}/.test(l.text));
  if (!lines.length) return [];
  const lineHeight = median(lines.map((l) => l.box[3]));

  const columns = (part: LineResult[], x0: number, x1: number): CardFace[] => {
    const x = findColumnGap(part);
    if (x !== null) {
      return [
        ...columns(part.filter((l) => l.box[0] < x), x0, x),
        ...columns(part.filter((l) => l.box[0] >= x), x, x1),
      ];
    }
    const cards = stack(part, lineHeight);
    return cards.flatMap((card, i) => {
      const side = sideOf(card.lines);
      if (!side) return [];
      const y0 = i === 0 ? 0 : (cards[i - 1].end + card.start) / 2;
      const y1 = i === cards.length - 1 ? height : (card.end + cards[i + 1].start) / 2;
      return [{ side, lines: card.lines, box: [x0, y0, x1 - x0, y1 - y0] as Box }];
    });
  };
  return columns(lines, 0, width);
}

const toAscii = (text: string) => text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966));

/** Every number on a card with five or more digits, without its separators. */
function longNumbers(face: CardFace): Set<string> {
  const found = new Set<string>();
  for (const line of face.lines) {
    for (const [run] of toAscii(line.text).matchAll(/\d[\d\s/.-]*\d/g)) {
      const digits = run.replace(/\D/g, "");
      if (digits.length >= 5) found.add(digits);
    }
  }
  return found;
}

function birthYears(face: CardFace): number[] {
  const label = face.side === "front" ? /साल|जन्म/ : /Birth|Year/i;
  return face.lines
    .filter((l) => label.test(l.text))
    .flatMap((l) => toAscii(l.text).match(/(?<!\d)(?:19|20)\d\d(?!\d)/g) ?? [])
    .map(Number);
}

/** 2: same number. 1: birth years agree. 0: nothing to compare. -1: birth years differ. */
function likeness(front: CardFace, back: CardFace): number {
  const numbers = longNumbers(back);
  if ([...longNumbers(front)].some((n) => numbers.has(n))) return 2;
  const bs = birthYears(front);
  const ad = birthYears(back);
  if (!bs.length || !ad.length) return 0;
  // The front gives the year in B.S., 56 or 57 ahead of the A.D. year on the back.
  return bs.some((y) => ad.some((z) => y - z === 56 || y - z === 57)) ? 1 : -1;
}

export interface SplitPage {
  page: number;
  lines: readonly LineResult[];
  imageSize: { w: number; h: number };
  toPage: Affine;
}

export interface SplitResult {
  people: DocPart[][];
  /** Pages without a card on them. */
  otherPages: number[];
}

export interface CardCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Integer pixel crop bounds clamped inside a page canvas. */
export function computeCardCropRect(box: Box, pageW: number, pageH: number): CardCropRect {
  const safeW = Math.max(1, Math.floor(pageW));
  const safeH = Math.max(1, Math.floor(pageH));
  const x0 = Math.max(0, Math.min(safeW - 1, Math.floor(box[0])));
  const y0 = Math.max(0, Math.min(safeH - 1, Math.floor(box[1])));
  const x1 = Math.max(x0 + 1, Math.min(safeW, Math.ceil(box[0] + box[2])));
  const y1 = Math.max(y0 + 1, Math.min(safeH, Math.ceil(box[1] + box[3])));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function shiftBoxToCrop(box: Box, crop: CardCropRect): Box {
  const x0 = Math.max(0, Math.min(crop.w, box[0] - crop.x));
  const y0 = Math.max(0, Math.min(crop.h, box[1] - crop.y));
  const x1 = Math.max(x0, Math.min(crop.w, box[0] + box[2] - crop.x));
  const y1 = Math.max(y0, Math.min(crop.h, box[1] + box[3] - crop.y));
  return [x0, y0, x1 - x0, y1 - y0];
}

/** Shifts OCR line boxes (and optional recognitionBox) into card-local pixel coordinates. */
export function localizeLinesToCrop(lines: readonly LineResult[], crop: CardCropRect): LineResult[] {
  return lines.map((line) => ({
    ...line,
    box: shiftBoxToCrop(line.box, crop),
    ...(line.recognitionBox ? { recognitionBox: shiftBoxToCrop(line.recognitionBox, crop) } : {}),
  }));
}

/** Prepends the crop translation onto the source page's affine chain so card pixels map to exact page fractions. */
export function cardCropToPage(crop: CardCropRect, origToPage: readonly Affine[]): readonly Affine[] {
  return [[1, 0, 0, 1, crop.x, crop.y], ...origToPage];
}

/** True when a canvas's affine chain maps its full rectangle directly onto the unrotated [0, 1] x [0, 1] page. */
export function isFullPageAffine(toPage: readonly Affine[], w: number, h: number): boolean {
  if (!toPage.length || w <= 0 || h <= 0) return false;
  const [a, b, c, d, e, f] = toPage.reduce(chain);
  const tol = 0.005;
  return (
    Math.abs(e) <= tol &&
    Math.abs(f) <= tol &&
    Math.abs(a * w - 1) <= tol &&
    Math.abs(d * h - 1) <= tol &&
    Math.abs(b * w) <= tol &&
    Math.abs(c * h) <= tol
  );
}

export const SPLIT_REUSE_MIN_AVG_CONFIDENCE = 0.8;
export const SPLIT_REUSE_MIN_FIELD_CONFIDENCE = 0.75;

const FRONT_SECONDARY_KEYS = ["dateOfBirth", "district", "birthDistrict", "fatherName", "motherName"] as const;
const BACK_SECONDARY_KEYS = ["fullName", "dateOfBirth", "spouseName", "issueDate", "issuingOfficer"] as const;

/** Decides whether a split card's initial OCR lines are confident and complete enough to skip full rescanning. */
export function shouldReuseSplitCard(
  face: CardFace,
  parsed: Pick<ParsedDocument, "docType" | "fields" | "avgConfidence">,
  options?: { minAvgConfidence?: number; minFieldConfidence?: number }
): boolean {
  const minAvg = options?.minAvgConfidence ?? SPLIT_REUSE_MIN_AVG_CONFIDENCE;
  const minField = options?.minFieldConfidence ?? SPLIT_REUSE_MIN_FIELD_CONFIDENCE;

  if (face.lines.length < 3) return false;
  if (parsed.docType !== "citizenship") return false;
  if (parsed.avgConfidence < minAvg) return false;

  const hasConfidentField = (key: string): boolean => {
    const field = parsed.fields.find((f) => f.key === key);
    if (!field) return false;
    if (!field.english.trim() && !field.nepali.trim()) return false;
    if (field.sourceConfidence !== undefined && field.sourceConfidence < minField) return false;
    return true;
  };

  if (!hasConfidentField("citizenshipNo")) return false;
  if (face.side === "front") {
    return hasConfidentField("fullName") && FRONT_SECONDARY_KEYS.some(hasConfidentField);
  }
  return BACK_SECONDARY_KEYS.some(hasConfidentField);
}

interface DetailedSplitCard {
  part: DocPart;
  face: CardFace;
}

interface DetailedSplitResult {
  people: DetailedSplitCard[][];
  otherPages: number[];
}

function splitByPersonDetailed(pages: readonly SplitPage[]): DetailedSplitResult | null {
  const found = pages.map((pg) => ({
    pg,
    faces: findCardFaces(pg.lines, pg.imageSize.w, pg.imageSize.h),
  }));
  const all = found.flatMap(({ pg, faces }) =>
    faces.map((face, i) => {
      // Cards of the same side on this page: position only tells people apart among those.
      const same = faces.filter((f) => f.side === face.side);
      const part: DocPart =
        faces.length > 1
          ? { page: pg.page, box: mapBoxToPage(face.box, pg.toPage), turn: turnOf(pg.toPage) }
          : { page: pg.page };
      return { face, part, order: pg.page * 1000 + i, place: same.indexOf(face), count: same.length };
    })
  );
  const fronts = all.filter((c) => c.face.side === "front");
  const backs = all.filter((c) => c.face.side === "back");
  if (fronts.length < 2 && backs.length < 2) return null;

  const pairs = fronts
    .flatMap((front) =>
      backs.map((back) => ({
        front,
        back,
        score: likeness(front.face, back.face),
        distance: back.part.page - front.part.page,
        shift: Math.abs(front.place - back.place),
      }))
    )
    .filter(({ front, back, score, distance, shift }) => {
      if (score === 2) return true;
      const near = distance === 0 || distance === 1;
      return near && (score === 1 || (score === 0 && shift === 0 && front.count === back.count));
    })
    .sort((a, b) => b.score - a.score || Math.abs(a.distance) - Math.abs(b.distance) || a.shift - b.shift);

  const partner = new Map<object, (typeof all)[number]>();
  for (const { front, back } of pairs) {
    if (partner.has(front) || partner.has(back)) continue;
    partner.set(front, back);
    partner.set(back, front);
  }

  const people = all
    .filter((card) => card.face.side === "front" || !partner.has(card))
    .map((card) => [card, partner.get(card)].filter((c) => c !== undefined))
    .sort((a, b) => a[0].order - b[0].order)
    .map((cards) => cards.map((c) => ({ part: c.part, face: c.face })));
  if (people.length < 2) return null;
  return { people, otherPages: found.filter((f) => !f.faces.length).map((f) => f.pg.page) };
}

/** One entry per person, front before back, or null when the file does not hold several people. */
export function splitByPerson(pages: readonly SplitPage[]): SplitResult | null {
  const detailed = splitByPersonDetailed(pages);
  if (!detailed) return null;
  return {
    people: detailed.people.map((cards) => cards.map((c) => c.part)),
    otherPages: detailed.otherPages,
  };
}

type ReadPage = Omit<SplitPage, "page" | "toPage"> & { toPage: readonly Affine[] };

interface ReadDoc<P> {
  name: string;
  pages: Record<number, P>;
  rotations: Record<number, PageRotation>;
}

/** The documents to put in place of one whose pages have all been read, or null to leave it as it is.
 *  A page that is used whole keeps what was read from it. Cut-out cards also return their source CardFace. */
export function separate<P extends ReadPage>(doc: ReadDoc<P>) {
  const split = splitByPersonDetailed(
    Object.entries(doc.pages).map(([page, pg]) => ({
      page: Number(page),
      lines: pg.lines,
      imageSize: pg.imageSize,
      toPage: pg.toPage.reduce(chain),
    }))
  );
  if (!split) return null;

  const build = (items: ReadonlyArray<{ part: DocPart; face?: CardFace }>, name: string, isPerson: boolean) => {
    const parts: DocPart[] = [];
    const pages: Record<number, P> = {};
    const rotations: Record<number, PageRotation> = {};
    const cardFaces: Record<number, CardFace> = {};
    items.forEach(({ part, face }, i) => {
      parts.push(part);
      rotations[i + 1] = part.turn ?? doc.rotations[part.page] ?? 0;
      if (!part.box) pages[i + 1] = doc.pages[part.page];
      else if (face) cardFaces[i + 1] = face;
    });
    return { name, isPerson, parts, pages, rotations, pageCount: parts.length, cardFaces };
  };
  const docs = split.people.map((cards, i) => build(cards, `${i + 1}. ${doc.name}`, true));
  if (split.otherPages.length) {
    docs.push(build(split.otherPages.map((page) => ({ part: { page } })), doc.name, false));
  }
  return docs;
}

export interface ReusableSourcePage extends ReadPage {
  rotation: PageRotation;
  deskewAngle: number;
  droppedLines: LineResult[];
  blurBoost: boolean;
  suppressRedMarks: boolean;
  suppressStamps: boolean;
}

export interface BuiltReusedCardPage {
  imageUrl: string;
  imageSize: { w: number; h: number };
  toPage: readonly Affine[];
  rotation: PageRotation;
  deskewAngle: number;
  lines: LineResult[];
  droppedLines: LineResult[];
  tables: [];
  plainText: string;
  proseText: string;
  docType: ParsedDocument["docType"];
  fields: ParsedDocument["fields"];
  editDiffs: [];
  blurBoost: boolean;
  suppressRedMarks: boolean;
  suppressStamps: boolean;
  snappedCount: number;
  avgConfidence: number;
  elapsedMs: number;
  translatedText: string;
  translationProviderId: string;
  translationUsedFallback: boolean;
  translationFingerprint: string;
}

/** Collects cached whole-page canvases that are unrotated and aligned with [0, 1] x [0, 1] page fractions. */
export function collectAlignedProbeCanvases(
  pageCount: number,
  getCanvas: (pageNum: number) => PreparedCanvasEntry | undefined
): Map<number, HTMLCanvasElement> {
  const probeCanvases = new Map<number, HTMLCanvasElement>();
  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    const entry = getCanvas(pageNum);
    if (
      entry &&
      entry.canvas.width > 0 &&
      entry.canvas.height > 0 &&
      entry.rotation === 0 &&
      Math.abs(entry.deskewAngle) < 0.01 &&
      isFullPageAffine(entry.toPage, entry.w, entry.h)
    ) {
      probeCanvases.set(pageNum, entry.canvas);
    }
  }
  return probeCanvases;
}

/** Crops confident cut-out cards from cached whole-page canvases, parses fields, and runs offline translation. */
export async function buildReusedSplitCardPages<P extends ReusableSourcePage>(
  sourcePages: Record<number, P>,
  parts: readonly DocPart[],
  rotations: Record<number, PageRotation>,
  cardFaces: Record<number, CardFace>,
  getCanvas: (pageNum: number) => PreparedCanvasEntry | undefined,
  offlineProviderId: string
): Promise<{ pages: Record<number, BuiltReusedCardPage>; createdBlobUrls: string[] }> {
  const pages: Record<number, BuiltReusedCardPage> = {};
  const createdBlobUrls: string[] = [];

  for (const [partIdxKey, face] of Object.entries(cardFaces)) {
    const partIndex = Number(partIdxKey);
    const part = parts[partIndex - 1];
    if (!part?.box) continue;
    const origPage = sourcePages[part.page];
    const origCanvasEntry = getCanvas(part.page);
    if (
      !origPage ||
      !origCanvasEntry ||
      origCanvasEntry.canvas.width <= 0 ||
      origCanvasEntry.canvas.height <= 0 ||
      origCanvasEntry.w !== origPage.imageSize.w ||
      origCanvasEntry.h !== origPage.imageSize.h
    ) {
      continue;
    }

    const crop = computeCardCropRect(face.box, origPage.imageSize.w, origPage.imageSize.h);
    const localLines = localizeLinesToCrop(face.lines, crop);
    const parsed = parseDocument(localLines, "citizenship", []);
    if (!shouldReuseSplitCard(face, parsed)) continue;

    const cropCanvas = document.createElement("canvas");
    cropCanvas.width = crop.w;
    cropCanvas.height = crop.h;
    const cropCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
    if (!cropCtx) {
      cropCanvas.width = 0;
      cropCanvas.height = 0;
      continue;
    }
    cropCtx.drawImage(origCanvasEntry.canvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    let imageUrl: string;
    try {
      imageUrl = await canvasToBlobUrl(cropCanvas, "image/jpeg", 0.9);
    } finally {
      cropCanvas.width = 0;
      cropCanvas.height = 0;
    }
    createdBlobUrls.push(imageUrl);

    const plainText = localLines.map((l) => l.text).join("\n");
    const proseText = plainText;
    const entities = collectEntitiesFromFields(parsed.fields);
    const translated = await translateTextWithProtection(proseText, defaultOfflineTranslator, { entities });
    const translationFingerprint = computeTranslationFingerprint(proseText, parsed.fields, offlineProviderId);
    const localDropped = localizeLinesToCrop(
      origPage.droppedLines.filter((line) => {
        const cx = line.box[0] + line.box[2] / 2;
        const cy = line.box[1] + line.box[3] / 2;
        return (
          cx >= face.box[0] &&
          cx <= face.box[0] + face.box[2] &&
          cy >= face.box[1] &&
          cy <= face.box[1] + face.box[3]
        );
      }),
      crop
    );

    pages[partIndex] = {
      imageUrl,
      imageSize: { w: crop.w, h: crop.h },
      toPage: cardCropToPage(crop, origPage.toPage),
      rotation: rotations[partIndex] ?? origPage.rotation,
      deskewAngle: origPage.deskewAngle,
      lines: localLines,
      droppedLines: localDropped,
      tables: [],
      plainText,
      proseText,
      docType: parsed.docType,
      fields: parsed.fields,
      editDiffs: [],
      blurBoost: origPage.blurBoost,
      suppressRedMarks: origPage.suppressRedMarks,
      suppressStamps: origPage.suppressStamps,
      snappedCount: parsed.snappedCount,
      avgConfidence: parsed.avgConfidence,
      elapsedMs: 0,
      translatedText: translated.text,
      translationProviderId: translated.providerId,
      translationUsedFallback: translated.usedFallback,
      translationFingerprint,
    };
  }

  return { pages, createdBlobUrls };
}

/** Runs separate(), collects aligned whole-page probe canvases, and crops/reuses confident split cards. */
export async function prepareSeparatedDocs<P extends ReusableSourcePage>(
  doc: ReadDoc<P> & { pageCount: number },
  getCanvas: (pageNum: number) => PreparedCanvasEntry | undefined,
  offlineProviderId: string
) {
  const separated = separate(doc);
  if (!separated) return null;

  const probeCanvases = collectAlignedProbeCanvases(doc.pageCount, getCanvas);
  const createdBlobUrls: string[] = [];
  const docs = [];

  try {
    for (const { cardFaces, ...docPart } of separated) {
      const built = await buildReusedSplitCardPages(
        doc.pages,
        docPart.parts,
        docPart.rotations,
        cardFaces,
        getCanvas,
        offlineProviderId
      );
      createdBlobUrls.push(...built.createdBlobUrls);
      docs.push({
        ...docPart,
        pages: { ...docPart.pages, ...built.pages } as Record<number, P | BuiltReusedCardPage>,
      });
    }
  } catch (err) {
    for (const url of createdBlobUrls) {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
    throw err;
  }

  return {
    docs,
    probeCanvases,
    revoke: () => {
      for (const url of createdBlobUrls) {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      }
    },
  };
}
