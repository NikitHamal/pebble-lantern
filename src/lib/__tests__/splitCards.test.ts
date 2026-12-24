import { describe, expect, it } from "vitest";
import { canvasToPage, chain, mapBoxToPage, turnOf, undoTurn, type Affine } from "../affine";
import type { Box } from "../detect";
import type { LineResult } from "../ocrClient";
import { findCardFaces, separate, splitByPerson, type SplitPage } from "../splitCards";

// Every person here is invented.
const PITCH = 25;
const W = 1240;
const H = 1754;

function print(rows: string[], x: number, y: number): LineResult[] {
  return rows.map((text, i) => ({
    text,
    confidence: 0.9, ms: 1,
    box: [x, y + i * PITCH, Math.min(480, text.length * 11), 28] as Box,
  })) as LineResult[];
}

const front = (no: string, year: string) => [
  "नेपाल सरकार",
  "जिल्ला प्रशासन कार्यालय इलाम",
  "नेपाली नागरिकताको प्रमाणपत्र",
  `ना. प्र. नं. : ${no}`,
  "नाम थर: कमल राई",
  "जन्म स्थान: जिल्ला: इलाम",
  `जन्म मिति: साल: ${year} महिना: ०३ गते: ०५`,
  "बाबुको नाम थर: धन राई",
  "आमाको नाम थर: माया राई",
];
const back = (no: string, year: string) => [
  "Government of Nepal has issued this Citizenship Certificate",
  `Citizenship Certificate No.: ${no}`,
  "Full Name.: KAMAL RAI",
  `Date of Birth (AD): Year: ${year} Month: JUN Day: 19`,
  "नेपाल नागरिकता ऐन २०६३ बमोजिम यो नागरिकताको प्रमाणपत्र दिइएको छ",
  "औंठाको छाप",
  "प्रमाणपत्र जारी गर्ने अधिकारीको",
];
const oldBack = (no: string) => [
  "पति / पत्नीको नाम थर : धन राई",
  "नेपाल नागरिकता ऐन, २०६३ बमोजिम यो नागरिकताको प्रमाणपत्र दिइएको छ",
  "प्रमाणपत्र बाहकको नाम माया राई",
  "औंठाको छाप",
  `ना. प्र. प. नं. :- ${no}`,
  "प्रमाणपत्र दिने अधिकारीको :",
];

function page(number: number, ...cards: LineResult[][]): SplitPage {
  return { page: number, lines: cards.flat(), imageSize: { w: W, h: H }, toPage: [1 / W, 0, 0, 1 / H, 0, 0] };
}
const layout = (split: ReturnType<typeof splitByPerson>) =>
  split?.people.map((parts) => parts.map((p) => [p.page, p.box ? Math.round(p.box[1] * 10) / 10 : "whole"]));

describe("findCardFaces", () => {
  it("cuts a page of three cards between the cards", () => {
    const faces = findCardFaces(
      page(1, print(front("१२३४५", "२०४०"), 300, 100), print(front("३३३४४", "२०४१"), 300, 600), print(front("५५५६६", "२०४२"), 300, 1150)).lines,
      W,
      H
    );
    expect(faces.map((f) => f.side)).toEqual(["front", "front", "front"]);
    expect(faces[0].box[1]).toBe(0);
    expect(faces[1].box[1]).toBeGreaterThan(330);
    expect(faces[1].box[1]).toBeLessThan(600);
    expect(faces[2].box[1] + faces[2].box[3]).toBe(H);
  });

  it("keeps a heading that stands apart with the card below it", () => {
    const rows = front("१२३४५", "२०४०");
    const faces = findCardFaces(
      [...print(rows.slice(0, 1), 300, 100), ...print(rows.slice(2), 300, 220), ...print(front("३३३४४", "२०४१"), 300, 900)],
      W,
      H
    );
    expect(faces).toHaveLength(2);
    expect(faces[0].lines[0].text).toBe("नेपाल सरकार");
  });

  it("keeps a signature that stands apart with the card above it", () => {
    const faces = findCardFaces(
      [...print(back("12345", "1983"), 300, 100), ...print(["प्रशासकीय अधिकृत"], 700, 400), ...print(back("33344", "1984"), 300, 900)],
      W,
      H
    );
    expect(faces.map((f) => f.lines.length)).toEqual([8, 7]);
  });

  it("separates cards that touch and cards side by side", () => {
    const first = print(front("१२३४५", "२०४०"), 60, 100);
    const frontBack = findCardFaces([...first, ...print(back("12345", "1983"), 60, 100 + 9 * PITCH)], W, H);
    expect(frontBack.map((f) => f.side)).toEqual(["front", "back"]);
    expect(frontBack.map((f) => f.lines.length)).toEqual([9, 7]);

    const touchingFronts = findCardFaces([...first, ...print(front("३३३४४", "२०४१"), 60, 100 + 9 * PITCH)], W, H);
    expect(touchingFronts.map((f) => f.side)).toEqual(["front", "front"]);
    expect(touchingFronts.map((f) => f.lines.length)).toEqual([9, 9]);
    expect(touchingFronts[0].lines[0].text).toBe("नेपाल सरकार");
    expect(touchingFronts[0].lines.at(-1)?.text).toBe("आमाको नाम थर: माया राई");
    expect(touchingFronts[1].lines[0].text).toBe("नेपाल सरकार");
    expect(touchingFronts[1].lines.at(-1)?.text).toBe("आमाको नाम थर: माया राई");
    expect(touchingFronts[1].box[1]).toBeLessThanOrEqual(100 + 9 * PITCH);

    const beside = findCardFaces([...first, ...print(back("12345", "1983"), 660, 100)], W, H);
    expect(beside.map((f) => f.side)).toEqual(["front", "back"]);
    expect(beside[1].box[0]).toBeGreaterThan(500);
  });

  it("preserves headers when bilingual backs touch and splits touching Nepali-only oldBack cards", () => {
    const bilingual = findCardFaces(
      [...print(back("12345", "1983"), 60, 100), ...print(back("33344", "1984"), 60, 100 + 7 * PITCH)],
      W,
      H
    );
    expect(bilingual.map((f) => f.side)).toEqual(["back", "back"]);
    expect(bilingual.map((f) => f.lines.length)).toEqual([7, 7]);
    expect(bilingual[0].lines[0].text).toBe("Government of Nepal has issued this Citizenship Certificate");
    expect(bilingual[1].lines[0].text).toBe("Government of Nepal has issued this Citizenship Certificate");
    expect(bilingual[1].box[1]).toBeLessThanOrEqual(100 + 7 * PITCH);

    const oldBacks = findCardFaces(
      [...print(oldBack("१२३४५"), 60, 100), ...print(oldBack("३३३४४"), 60, 100 + 6 * PITCH)],
      W,
      H
    );
    expect(oldBacks.map((f) => f.side)).toEqual(["back", "back"]);
    expect(oldBacks.map((f) => f.lines.length)).toEqual([6, 6]);
    expect(oldBacks[0].lines[0].text).toBe("पति / पत्नीको नाम थर : धन राई");
    expect(oldBacks[0].lines.at(-1)?.text).toBe("प्रमाणपत्र दिने अधिकारीको :");
    expect(oldBacks[1].lines[0].text).toBe("पति / पत्नीको नाम थर : धन राई");
    expect(oldBacks[1].lines.at(-1)?.text).toBe("प्रमाणपत्र दिने अधिकारीको :");
    expect(oldBacks[1].box[1]).toBeLessThanOrEqual(100 + 6 * PITCH);
  });

  it("splits a misaligned 2x2 grid with cross-row horizontal overlap into four faces", () => {
    const topLeft = print(front("१२३४५", "२०४०"), 60, 100);
    const topRight = print(back("12345", "1983"), 660, 100);
    // Max width of front() lines is 418px; placing bottom-left at x=243 reaches x=661 (1px overlap with topRight x=660).
    const bottomLeft = print(front("५५५६६", "२०४२"), 243, 900);
    const bottomRight = print(back("55566", "1985"), 760, 900);
    expect(Math.max(...bottomLeft.map((l) => l.box[0] + l.box[2]))).toBe(661);
    const faces = findCardFaces([...topLeft, ...topRight, ...bottomLeft, ...bottomRight], W, H);
    expect(faces.map((f) => f.side)).toEqual(["front", "back", "front", "back"]);
    expect(faces[0].box[0]).toBe(0);
    expect(faces[0].box[2]).toBeGreaterThan(478);
    expect(faces[0].box[2]).toBeLessThan(660);
    expect(faces[1].box[0]).toBeGreaterThan(478);
    expect(faces[1].box[0]).toBeLessThan(660);
    expect(faces[2].box[0]).toBe(0);
    expect(faces[2].box[2]).toBeGreaterThan(661);
    expect(faces[2].box[2]).toBeLessThan(760);
    expect(faces[3].box[0]).toBeGreaterThan(661);
    expect(faces[3].box[0]).toBeLessThan(760);
    expect(faces[0].box[1]).toBe(0);
    expect(faces[2].box[1]).toBeGreaterThan(320);
    expect(faces[2].box[1]).toBeLessThan(900);
  });

  it("ignores scanner noise and pages without cards", () => {
    const noise = [".", "/", "-", "१", "|"].map((text, i) => ({ text, confidence: 0.4, ms: 1, box: [10, 90 * i, 10, 80] })) as LineResult[];
    expect(findCardFaces([...noise, ...print(front("१२३४५", "२०४०"), 300, 700)], W, H)).toHaveLength(1);
    expect(findCardFaces(print(["आन्तरिक राजस्व कार्यालय", "कर चुक्ता प्रमाणपत्र"], 300, 100), W, H)).toEqual([]);
  });
});

describe("splitByPerson", () => {
  const f1 = print(front("१२३४५", "२०४०"), 300, 100);
  const f2 = print(front("३३३४४४/५५५", "२०४१"), 300, 600);
  const f3 = print(front("५५५६६", "२०४२"), 300, 1150);

  it("pairs fronts with the backs on the next page", () => {
    const split = splitByPerson([
      page(1, f1, f2, f3),
      page(2, print(back("12345", "1983"), 300, 100), print(oldBack("३३३४४४/५५५"), 300, 600), print(back("55566", "1985"), 300, 1150)),
      page(3, print(front("३०-०१-८०-०९९९९", "२०६०"), 300, 500)),
      page(4, print(back("30-01-80-09999", "2003"), 300, 500)),
      page(5, print(["मालपोत कार्यालय"], 300, 100)),
    ]);
    expect(layout(split)).toEqual([
      [[1, 0], [2, 0]],
      [[1, 0.3], [2, 0.3]],
      [[1, 0.6], [2, 0.5]],
      [[3, "whole"], [4, "whole"]],
    ]);
    expect(split?.otherPages).toEqual([5]);
  });

  it("follows the certificate number when the backs are in another order", () => {
    const split = splitByPerson([
      page(1, f1, f3),
      page(2, print(back("55566", "1985"), 300, 100), print(back("12345", "1983"), 300, 1150)),
    ]);
    expect(split?.people.map((p) => (p[1].box![1] === 0 ? "top" : "bottom"))).toEqual(["bottom", "top"]);
  });

  it("uses the birth year when a number was misread, and never joins two people whose years differ", () => {
    const split = splitByPerson([
      page(1, f1, f3),
      page(2, print(back("1Z3", "1985"), 300, 100), print(back("5S5", "1999"), 300, 1150)),
    ]);
    // The first back is the third person's. The other matches nobody, so it stands alone.
    expect(split?.people.map((p) => p.map((x) => x.page))).toEqual([[1], [1, 2], [2]]);
    expect(split?.people[1][1].box![1]).toBe(0);
  });

  it("leaves one person's file alone", () => {
    const b1 = print(back("12345", "1983"), 300, 900);
    expect(splitByPerson([page(1, f1), page(2, b1)])).toBeNull();
    expect(splitByPerson([page(1, f1, b1)])).toBeNull();
    // Even when a misread year makes the two sides look unrelated.
    expect(splitByPerson([page(1, f1), page(2, print(back("99999", "1950"), 300, 100))])).toBeNull();
  });

  it("splits sheets that each hold the front and back of one person", () => {
    const split = splitByPerson([
      page(1, f1, print(back("12345", "1983"), 300, 900)),
      page(2, print(front("५५५६६", "२०४२"), 300, 100), print(back("55566", "1985"), 300, 900)),
    ]);
    expect(split?.people.map((p) => p.map((x) => x.page))).toEqual([[1, 1], [2, 2]]);
  });

  it("pairs reversed-order packets with a one-digit OCR error into two two-page documents", () => {
    const split = splitByPerson([
      page(1, print(back("12346", "1983"), 300, 100)),
      page(2, print(front("१२३४५", "२०४०"), 300, 100)),
      page(3, print(back("55567", "1985"), 300, 100)),
      page(4, print(front("५५५६६", "२०४२"), 300, 100)),
    ]);
    expect(split?.people.map((p) => p.map((x) => x.page))).toEqual([[2, 1], [4, 3]]);
  });

  it("pairs grouped-page packets with a one-digit OCR error and symmetric blocks", () => {
    const frontsFirst = splitByPerson([
      page(1, print(front("१२३४५", "२०४०"), 300, 100)),
      page(2, print(front("५५५६६", "२०४२"), 300, 100)),
      page(3, print(back("12346", "1983"), 300, 100)),
      page(4, print(back("55567", "1985"), 300, 100)),
    ]);
    expect(frontsFirst?.people.map((p) => p.map((x) => x.page))).toEqual([[1, 3], [2, 4]]);

    const backsFirst = splitByPerson([
      page(1, print(oldBack("१२३४६"), 300, 100)),
      page(2, print(oldBack("५५५६७"), 300, 100)),
      page(3, print(front("१२३४५", "२०४०"), 300, 100)),
      page(4, print(front("५५५६६", "२०४२"), 300, 100)),
    ]);
    expect(backsFirst?.people.map((p) => p.map((x) => x.page))).toEqual([[3, 1], [4, 2]]);

    // Symmetric grouped blocks with no readable numbers and no birth years still pair by position.
    const symmetricFallback = splitByPerson([
      page(1, print(front("१२", "२०४०"), 300, 100)),
      page(2, print(front("३४", "२०४२"), 300, 100)),
      page(3, print(oldBack("९९"), 300, 100)),
      page(4, print(oldBack("८८"), 300, 100)),
    ]);
    expect(symmetricFallback?.people.map((p) => p.map((x) => x.page))).toEqual([[1, 3], [2, 4]]);
  });

  it("ranks exact matches above fuzzy one-edit matches and never pairs disagreeing birth years", () => {
    // Person 1 has 12345 (2040 BS), Person 2 has 12346 (2045 BS) — consecutive cert numbers!
    // Back on page 2 has 12346 (1988 AD -> 2045 BS), Back on page 4 has 12349 (1995 AD -> disagrees with both).
    const split = splitByPerson([
      page(1, print(front("१२३४५", "२०४०"), 300, 100)),
      page(2, print(back("12346", "1988"), 300, 100)),
      page(3, print(front("१२३४६", "२०४५"), 300, 100)),
      page(4, print(back("12349", "1995"), 300, 100)),
    ]);
    // Page 3 exact-matches page 2 (12346). Page 1 (12345, 2040) must NOT pair with page 4 (1995 AD).
    expect(split?.people.map((p) => p.map((x) => x.page))).toEqual([[1], [3, 2], [4]]);
  });

  it("places a non-citizenship cover sheet on page 1 into otherPages when separating", () => {
    const read = (pg: SplitPage) => ({ ...pg, toPage: [[1, 0, 0, 1, 0, 0] as const, pg.toPage] });
    const docs = separate({
      name: "packet.pdf",
      pages: {
        1: read(page(1, print(["आवेदन पत्र", "निवेदकको विवरण"], 300, 100))),
        2: read(page(2, print(front("१२३४५", "२०४०"), 300, 100))),
        3: read(page(3, print(back("12345", "1983"), 300, 100))),
        4: read(page(4, print(front("५५५६६", "२०४२"), 300, 100))),
        5: read(page(5, print(back("55566", "1985"), 300, 100))),
      },
      rotations: {},
    })!;
    expect(docs.map((d) => [d.name, d.isPerson, d.parts.map((p) => p.page)])).toEqual([
      ["1. packet.pdf", true, [2, 3]],
      ["2. packet.pdf", true, [4, 5]],
      ["packet.pdf", false, [1]],
    ]);
  });
});

it("keeps what was read from pages used whole and turns cut-out cards upright", () => {
  const turned = canvasToPage([0, 0, 1, 1], 90, W, H);
  const read = (pg: SplitPage, toPage: Affine) => ({ ...pg, toPage: [[1, 0, 0, 1, 0, 0] as const, toPage] });
  const pages = {
    1: read(page(1, print(front("१२३४५", "२०४०"), 300, 100), print(front("५५५६६", "२०४२"), 300, 900)), turned),
    2: read(page(2, print(front("७७७८८", "२०५०"), 300, 100)), [1 / W, 0, 0, 1 / H, 0, 0]),
    3: read(page(3, print(["मालपोत कार्यालय"], 300, 100)), [1 / W, 0, 0, 1 / H, 0, 0]),
  };
  const docs = separate({ name: "scan.pdf", pages, rotations: { 1: 0, 2: 180 } })!;
  expect(docs.map((d) => [d.name, d.isPerson, d.rotations[1], Object.keys(d.pages).length])).toEqual([
    ["1. scan.pdf", true, 90, 0],
    ["2. scan.pdf", true, 90, 0],
    ["3. scan.pdf", true, 180, 1],
    ["scan.pdf", false, 0, 1],
  ]);
  expect(docs[2].pages[1]).toBe(pages[2]);
});

describe("page geometry", () => {
  const at = (m: Affine, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

  it.each([
    [0, [0.1, 0.2]],
    [90, [0.2, 0.9]],
    [180, [0.9, 0.8]],
    [270, [0.8, 0.1]],
  ] as const)("finds a point again after turning the page by %i degrees", (rotation, page) => {
    const [w, h] = rotation % 180 ? [400, 200] : [200, 400];
    const [x, y] = at(canvasToPage([0, 0, 1, 1], rotation, w, h), 0.1 * w, 0.2 * h);
    expect(x).toBeCloseTo(page[0]);
    expect(y).toBeCloseTo(page[1]);
    expect(turnOf(chain(undoTurn(-2, w, h, w, h), canvasToPage([0.2, 0.1, 0.5, 0.3], rotation, w, h)))).toBe(rotation);
  });

  it("follows a crop and a slight turn on a shrunken canvas", () => {
    const rad = (5 * Math.PI) / 180;
    const fullW = 300 * Math.cos(rad) + 500 * Math.sin(rad);
    const fullH = 300 * Math.sin(rad) + 500 * Math.cos(rad);
    // The point (40, 60) of a 300 x 500 image, turned 5 degrees clockwise and drawn at half size.
    const x = ((40 - 150) * Math.cos(rad) - (60 - 250) * Math.sin(rad) + fullW / 2) / 2;
    const y = ((40 - 150) * Math.sin(rad) + (60 - 250) * Math.cos(rad) + fullH / 2) / 2;
    const back = chain(undoTurn(5, 300, 500, fullW / 2, fullH / 2), [1, 0, 0, 1, 7, 9]);
    const [px, py] = at(back, x, y);
    expect(px).toBeCloseTo(47);
    expect(py).toBeCloseTo(69);
  });

  it("keeps a mapped box inside the page", () => {
    expect(mapBoxToPage([-10, 50, 300, 100], [0.01, 0, 0, 0.01, 0, 0])).toEqual([0, 0.5, 1, 0.5]);
  });
});
