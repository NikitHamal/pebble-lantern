/* Sorts the citizenship cards in a file by person. Works on text that has already been read. */

import { chain, mapBoxToPage, turnOf, type Affine } from "./affine";
import { ACT, BACK_MARKS, ENGLISH_NUMBER, FRONT_MARKS, marksIn, sideOf, TITLE, type Side } from "./cardSides";
import type { Box } from "./detect";
import type { LineResult } from "./ocrClient";
import type { DocPart } from "./pageRender";
import type { PageRotation } from "./pageRotation";

/** Marks wide enough that one card cannot have them on both its left and right halves. */
const WIDE_MARKS: readonly RegExp[] = [TITLE, ENGLISH_NUMBER, ACT];

/** Header lines that can appear immediately above ACT on older Nepali-only backs. */
const OLD_BACK_HEADER = /पति|पत्नी|नेपाल\s*सरकार|गृह\s*मन्त्रालय|जिल्ला\s*प्रशासन/;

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
    let cut = i;
    if (a === b) {
      const once = a === "front" ? TITLE : ENGLISH_NUMBER;
      const primary = once.test(below[0].text) && above.some((l) => once.test(l.text));
      let fallbackAct = false;
      if (!primary && a === "back" && ACT.test(below[0].text)) {
        let lastAct = -1;
        for (let k = above.length - 1; k >= 0; k--) {
          if (ACT.test(above[k].text)) {
            lastAct = k;
            break;
          }
        }
        if (
          lastAct !== -1 &&
          !lines.slice(lastAct + 1).some((l) => ENGLISH_NUMBER.test(l.text))
        ) {
          fallbackAct = true;
        }
      }
      if (!primary && !fallbackAct) continue;
      const header = primary ? marks[0] : OLD_BACK_HEADER;
      while (cut > 0 && header.test(lines[cut - 1].text)) cut--;
      if (cut === 0) continue;
    } else if (marksIn(above, other).length > 0 || marksIn(below, marks).length > 0) {
      continue;
    }
    const cutAbove = cut === i ? above : lines.slice(0, cut);
    const cutBelow = cut === i ? below : lines.slice(cut);
    if (cut !== i && (sideOf(cutAbove) !== a || sideOf(cutBelow) !== b)) continue;
    const parts = [toGroup(cutAbove, height), toGroup(cutBelow, height)];
    const gap = parts[1].start - parts[0].end;
    if (!best || gap > best.gap) best = { gap, parts };
  }
  return best ? best.parts.flatMap((part) => cutTouching(part, height)) : [group];
}

/** Partitions lines into vertical bands separated by gaps of at least 2.2 * height. */
function rowBands(lines: LineResult[], height: number): Group[] {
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
  return pieces;
}

const joinGroups = (a: Group, b: Group): Group => ({
  lines: [...a.lines, ...b.lines],
  start: Math.min(a.start, b.start),
  end: Math.max(a.end, b.end),
});

/** Lines of one column of cards, one group per card from the top down. */
function stack(lines: LineResult[], height: number): Group[] {
  const pieces = rowBands(lines, height);

  const cards: Group[] = [];
  let pending: Group | null = null;
  for (const [i, piece] of pieces.entries()) {
    const side = sideOf(piece.lines);
    const last = cards.at(-1);
    if (!side) {
      // A heading or a signature on its own belongs to whichever card is nearer.
      const above = last ? piece.start - (pending ?? last).end : Infinity;
      const below = i + 1 < pieces.length ? pieces[i + 1].start - piece.end : Infinity;
      if (last && !pending && above <= below) cards[cards.length - 1] = joinGroups(last, piece);
      else pending = pending ? joinGroups(pending, piece) : piece;
      continue;
    }
    const whole: Group = pending ? joinGroups(pending, piece) : piece;
    pending = null;
    const marks = side === "front" ? FRONT_MARKS : BACK_MARKS;
    const seen = last && sideOf(last.lines) === side ? marksIn(last.lines, marks) : null;
    // The rest of the same card can only hold what is printed further down.
    const continues = seen !== null && marksIn(piece.lines, marks)[0] > seen[seen.length - 1];
    if (last && continues) cards[cards.length - 1] = joinGroups(last, whole);
    else cards.push(whole);
  }
  if (pending && cards.length) cards[cards.length - 1] = joinGroups(cards[cards.length - 1], pending);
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

  const columns = (part: LineResult[], x0: number, x1: number, yMin: number, yMax: number): CardFace[] => {
    const x = findColumnGap(part);
    if (x !== null) {
      return [
        ...columns(part.filter((l) => l.box[0] < x), x0, x, yMin, yMax),
        ...columns(part.filter((l) => l.box[0] >= x), x, x1, yMin, yMax),
      ];
    }
    const bands = rowBands(part, lineHeight);
    if (bands.length > 1 && bands.some((band) => findColumnGap(band.lines) !== null)) {
      const rows: Group[] = [];
      let pending: Group | null = null;
      for (const [i, band] of bands.entries()) {
        const hasCard = findColumnGap(band.lines) !== null || sideOf(band.lines) !== null;
        const last = rows.at(-1);
        if (!hasCard) {
          const above = last ? band.start - (pending ?? last).end : Infinity;
          const below = i + 1 < bands.length ? bands[i + 1].start - band.end : Infinity;
          if (last && !pending && above <= below) rows[rows.length - 1] = joinGroups(last, band);
          else pending = pending ? joinGroups(pending, band) : band;
          continue;
        }
        rows.push(pending ? joinGroups(pending, band) : band);
        pending = null;
      }
      if (pending && rows.length) rows[rows.length - 1] = joinGroups(rows[rows.length - 1], pending);
      return rows.flatMap((row, i) => {
        const bandY0 = i === 0 ? yMin : (rows[i - 1].end + row.start) / 2;
        const bandY1 = i === rows.length - 1 ? yMax : (row.end + rows[i + 1].start) / 2;
        return columns(row.lines, x0, x1, bandY0, bandY1);
      });
    }
    const cards = stack(part, lineHeight);
    return cards.flatMap((card, i) => {
      const side = sideOf(card.lines);
      if (!side) return [];
      const y0 = i === 0 ? yMin : Math.min(card.start, (cards[i - 1].end + card.start) / 2);
      const y1 = i === cards.length - 1 ? yMax : Math.max(card.end, (card.end + cards[i + 1].start) / 2);
      return [{ side, lines: card.lines, box: [x0, y0, x1 - x0, y1 - y0] as Box }];
    });
  };
  return columns(lines, 0, width, 0, height);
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

/** True when two digit strings differ by a single substitution, insertion, or deletion. */
function isOneEditAway(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    let diffs = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i] && ++diffs > 1) return false;
    }
    return diffs === 1;
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else if (skipped) {
      return false;
    } else {
      skipped = true;
      j++;
    }
  }
  return true;
}

function birthYears(face: CardFace): number[] {
  const label = face.side === "front" ? /साल|जन्म/ : /Birth|Year/i;
  return face.lines
    .filter((l) => label.test(l.text))
    .flatMap((l) => toAscii(l.text).match(/(?<!\d)(?:19|20)\d\d(?!\d)/g) ?? [])
    .map(Number);
}

/** 3: exact number. 2: one-edit fuzzy number. 1: birth years agree. 0: nothing to compare. -1: birth years differ. */
function likeness(front: CardFace, back: CardFace): number {
  const frontNumbers = [...longNumbers(front)];
  const backNumbers = longNumbers(back);
  if (frontNumbers.some((n) => backNumbers.has(n))) return 3;
  const bs = birthYears(front);
  const ad = birthYears(back);
  const yearsKnown = bs.length > 0 && ad.length > 0;
  // The front gives the year in B.S., 56 or 57 ahead of the A.D. year on the back.
  const yearsAgree = yearsKnown && bs.some((y) => ad.some((z) => y - z === 56 || y - z === 57));
  if (yearsKnown && !yearsAgree) return -1;
  const backList = [...backNumbers];
  if (frontNumbers.some((a) => backList.some((b) => isOneEditAway(a, b)))) return 2;
  return yearsAgree ? 1 : 0;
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

/** One entry per person, front before back, or null when the file does not hold several people. */
export function splitByPerson(pages: readonly SplitPage[]): SplitResult | null {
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

  const frontPages = [...new Set(fronts.map((c) => c.part.page))].sort((a, b) => a - b);
  const backPages = [...new Set(backs.map((c) => c.part.page))].sort((a, b) => a - b);
  const blocksDisjoint =
    frontPages.length > 0 &&
    frontPages.length === backPages.length &&
    (frontPages[frontPages.length - 1] < backPages[0] || backPages[backPages.length - 1] < frontPages[0]);
  const frontFirst = all[0]?.face.side === "front";
  const directionPenalty = (distance: number) => (frontFirst ? (distance < 0 ? 1 : 0) : distance > 0 ? 1 : 0);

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
      if (score === 3) return true;
      if (score < 0) return false;
      if (score >= 1) return true;
      const positional = blocksDisjoint
        ? frontPages.indexOf(front.part.page) === backPages.indexOf(back.part.page)
        : Math.abs(distance) <= 1;
      return positional && shift === 0 && front.count === back.count;
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        Math.abs(a.distance) - Math.abs(b.distance) ||
        directionPenalty(a.distance) - directionPenalty(b.distance) ||
        a.shift - b.shift
    );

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
    .map((cards) => cards.map((c) => c.part));
  if (people.length < 2) return null;
  return { people, otherPages: found.filter((f) => !f.faces.length).map((f) => f.pg.page) };
}

type ReadPage = Omit<SplitPage, "page" | "toPage"> & { toPage: readonly Affine[] };

interface ReadDoc<P> {
  name: string;
  pages: Record<number, P>;
  rotations: Record<number, PageRotation>;
}

/** The documents to put in place of one whose pages have all been read, or null to leave it as it is.
 *  A page that is used whole keeps what was read from it. */
export function separate<P extends ReadPage>(doc: ReadDoc<P>) {
  const split = splitByPerson(
    Object.entries(doc.pages).map(([page, pg]) => ({
      page: Number(page),
      lines: pg.lines,
      imageSize: pg.imageSize,
      toPage: pg.toPage.reduce(chain),
    }))
  );
  if (!split) return null;

  const build = (parts: DocPart[], name: string, isPerson: boolean) => {
    const pages: Record<number, P> = {};
    const rotations: Record<number, PageRotation> = {};
    parts.forEach((part, i) => {
      rotations[i + 1] = part.turn ?? doc.rotations[part.page] ?? 0;
      if (!part.box) pages[i + 1] = doc.pages[part.page];
    });
    return { name, isPerson, parts, pages, rotations, pageCount: parts.length };
  };
  const docs = split.people.map((parts, i) => build(parts, `${i + 1}. ${doc.name}`, true));
  if (split.otherPages.length) docs.push(build(split.otherPages.map((page) => ({ page })), doc.name, false));
  return docs;
}
