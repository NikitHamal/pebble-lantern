import { describe, expect, it } from "vitest";
import type { DocType, ExtractedField } from "../docMeta";
import { parseDocument } from "../docParsers";
import { findDoubts, sameReading } from "../fieldDoubts";
import { mergePageFields, type CertificatePageInput } from "../fieldMerge";
import type { LineResult } from "../recognition";
import { ensureTableCells, type TableResult } from "../table";

const field = (key: string, english: string, extra: Partial<ExtractedField> = {}): ExtractedField => ({
  key,
  label: key,
  labelNe: "",
  nepali: "",
  english,
  group: "identity",
  ...extra,
});
const page = (n: number, fields: ExtractedField[], docType: DocType = "citizenship"): CertificatePageInput => ({
  page: n,
  docType,
  fields,
});
const doubtsOf = (pages: CertificatePageInput[], complete = true) =>
  findDoubts(mergePageFields(pages), pages, complete);

describe("sameReading", () => {
  it.each([
    ["fullName", "Bishnu Prasad Chhetri", "VISHNU PRASHAD CHETRI"],
    ["wardNo", "०७", "7"],
    ["citizenshipNo", "12-34-56-78901", "12345678901"],
    ["dateOfBirth", "2040-01-01 (April 14, 1983)", "1983-APR-14"],
    ["district", "Kavrepalanchok", "Kabhrepalanchok"],
    ["municipality", "Damak Municipality", "DAMAK"],
  ])("takes %s %s and %s as the same", (key, a, b) => expect(sameReading(key, a, b)).toBe(true));

  it.each([
    ["wardNo", "9", "3"],
    ["sex", "Male", "Female"],
    ["fullName", "Bishnu Chhetri", "Ramesh Gurung"],
    ["spouseName", "XXX", "Sita Rai"],
    ["district", "Jhapa", "Morang"],
    ["dateOfBirth", "2040-01-01 (April 14, 1983)", "1983-APR-15"],
  ])("tells %s %s and %s apart", (key, a, b) => expect(sameReading(key, a, b)).toBe(false));
});

describe("findDoubts", () => {
  it("reports what the other page says when the two sides disagree", () => {
    const pages = [
      page(1, [field("wardNo", "9", { sourceConfidence: 0.8 })]),
      page(2, [field("wardNo", "3", { sourceConfidence: 0.95 })]),
    ];
    expect(doubtsOf(pages).get("wardNo")).toEqual({ kind: "conflict", others: [{ page: 1, english: "9" }] });
    expect(findDoubts(pages[0].fields, pages, true).get("wardNo")?.others).toEqual([{ page: 2, english: "3" }]);
  });

  it("uses the confirmed page and drops the doubt", () => {
    const pages = [
      page(1, [field("wardNo", "9", { sourceConfidence: 0.8, confirmed: true })]),
      page(2, [field("wardNo", "3", { sourceConfidence: 0.95 })]),
    ];
    expect(mergePageFields(pages)[0].english).toBe("9");
    expect(doubtsOf(pages).size).toBe(0);
    expect(findDoubts(pages[1].fields, pages, true).size).toBe(0);
  });

  it("drops the doubt after an edit, and raises it again if two edits differ", () => {
    const one = page(1, [field("wardNo", "9", { userEdited: true })]);
    expect(doubtsOf([one, page(2, [field("wardNo", "3")])]).size).toBe(0);
    expect(doubtsOf([one, page(2, [field("wardNo", "3", { userEdited: true })])]).get("wardNo")?.kind).toBe("conflict");
  });

  it("reports a field no page gave, once every page is read", () => {
    const pages = [page(1, [field("wardNo", "9"), field("spouseName", ""), field("fatherCitizenshipNo", "")])];
    expect(doubtsOf(pages, false).size).toBe(0);
    expect([...doubtsOf(pages)]).toEqual([["spouseName", { kind: "unread", others: [] }]]);
    pages[0].fields[1] = field("spouseName", "", { confirmed: true });
    expect(doubtsOf(pages).size).toBe(0);
  });

  it("takes XXX as read", () => {
    expect(doubtsOf([page(1, [field("spouseName", "XXX")])]).size).toBe(0);
  });

  it("reports the assumed citizenship type but never lets it outvote a read one", () => {
    const assumed = field("citizenshipType", "Descent");
    const read = field("citizenshipType", "Naturalized", { sourceBox: [0, 0, 9, 9] as never });
    expect(doubtsOf([page(1, [assumed, field("wardNo", "9")])]).get("citizenshipType")?.kind).toBe("unread");
    const both = [page(1, [assumed]), page(2, [read])];
    expect(mergePageFields(both)[0].english).toBe("Naturalized");
    expect(doubtsOf(both).size).toBe(0);
  });

  it("reports text from an unclear line unless the other page says the same", () => {
    const box = [1, 2, 3, 4] as never;
    const lines = [{ box, review: true }] as never;
    const one = { ...page(1, [field("wardNo", "9", { sourceBox: box, sourceConfidence: 0.5 })]), lines };
    expect(doubtsOf([one, page(2, [field("wardNo", "")])]).get("wardNo")).toEqual({ kind: "unclear", others: [], page: 1 });
    expect(doubtsOf([one, page(2, [field("wardNo", "9")])]).size).toBe(0);
  });

  it("does not compare the pages of other papers", () => {
    const pages = [
      page(1, [field("wardNo", "9"), field("pan", "")], "tax_clearance"),
      page(2, [field("wardNo", "3")], "tax_clearance"),
    ];
    expect(findDoubts(pages[0].fields, pages, true).size).toBe(0);
  });

  it("flags century digit errors and B.S./A.D. mismatches while accepting equivalent B.S. and A.D. dates", () => {
    expect(sameReading("dateOfBirth", "1997-05-12", "2097-05-12")).toBe(false);
    expect(sameReading("dateOfBirth", "2054-05-12 B.S.", "1999-05-12 A.D.")).toBe(false);
    expect(sameReading("dateOfBirth", "2054-05-12 B.S.", "1997-08-28 A.D.")).toBe(true);
    expect(sameReading("dateOfBirth", "2040-01-01", "1983-04-14")).toBe(true);
    expect(sameReading("dateOfBirth", "2040-01-01 B.S.", "1983-04-14 A.D.")).toBe(true);
    expect(sameReading("dateOfBirth", "२०५४-०५-१२", "2054-05-12 B.S.")).toBe(true);
    expect(sameReading("dateOfBirth", "2054-05-12 B.S.", "2054-05-13 B.S.")).toBe(false);
    expect(sameReading("dateOfBirth", "2150-05-12 B.S.", "2150-05-12 B.S.")).toBe(true);
    expect(sameReading("dateOfBirth", "2150-05-12 B.S.", "2150-05-13 B.S.")).toBe(false);
    expect(sameReading("dateOfBirth", "2150-05-12 B.S.", "1997-05-12 A.D.")).toBe(false);
  });

  it("flags a merged two-box citizenship fullName as unclear when either source box needs review", () => {
    const lines: LineResult[] = [
      { box: [20, 100, 90, 24], text: "नाम थर:", confidence: 0.96, ms: 5, review: false },
      { box: [120, 100, 110, 24], text: "राम बहादुर", confidence: 0.95, ms: 5, review: false },
      { box: [240, 100, 90, 24], text: "श्रेष्ठ", confidence: 0.72, ms: 5, review: true },
    ];
    const parsed = parseDocument(lines, "citizenship");
    const fullName = parsed.fields.find((f) => f.key === "fullName");
    expect(fullName?.sourceBox).toEqual([120, 100, 210, 24]);
    expect(fullName?.sourceReview).toBe(true);

    const page1: CertificatePageInput = { page: 1, docType: "citizenship", fields: parsed.fields, lines };
    expect(findDoubts(parsed.fields, [page1], true).get("fullName")).toEqual({
      kind: "unclear",
      others: [],
      page: 1,
    });

    // Settled when a second citizenship page agrees with the reading
    const page2 = page(2, [field("fullName", fullName!.english, { sourceConfidence: 0.95 })]);
    expect(doubtsOf([page1, page2]).get("fullName")).toBeUndefined();
  });

  it("retains provenance and flags unclear for a lalpurja ownerName from a two-line table cell", () => {
    const table: TableResult = {
      box: [10, 10, 500, 120],
      rows: 2,
      cols: 2,
      grid: [
        ["जग्गाधनीको नाम थर", "जिल्ला"],
        ["हरि प्रसाद अधिकारी", "ललितपुर"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "जग्गाधनीको नाम थर", cropBoxes: [[12, 12, 180, 28]], confidence: 0.95, review: false },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "जिल्ला", cropBoxes: [[220, 12, 120, 28]], confidence: 0.96, review: false },
        {
          row: 1,
          col: 0,
          rowSpan: 1,
          colSpan: 1,
          text: "हरि प्रसाद अधिकारी",
          cropBoxes: [
            [12, 50, 120, 24],
            [12, 78, 110, 24],
          ],
          confidence: 0.78,
          review: true,
        },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "ललितपुर", cropBoxes: [[220, 50, 110, 24]], confidence: 0.94, review: false },
      ],
      markdown: "",
    };
    const rawLines: LineResult[] = [
      { box: [12, 50, 120, 24], text: "हरि प्रसाद", confidence: 0.91, ms: 5, review: false },
      { box: [12, 78, 110, 24], text: "अधिकारी", confidence: 0.65, ms: 5, review: true },
    ];
    const parsed = parseDocument(rawLines, "lalpurja", [table]);
    const owner = parsed.fields.find((f) => f.key === "ownerName");
    expect(owner?.sourceBox).toEqual([12, 50, 120, 52]);
    expect(owner?.sourceConfidence).toBeCloseTo(0.78, 5);
    expect(owner?.sourceReview).toBe(true);

    const pg: CertificatePageInput = { page: 1, docType: "lalpurja", fields: parsed.fields, lines: rawLines, tables: [table] };
    expect(findDoubts(parsed.fields, [pg], true).get("ownerName")).toEqual({
      kind: "unclear",
      others: [],
      page: 1,
    });
  });

  it("retains provenance and flags unclear for multi-row comma-joined table fields when any contributing cell needs review", () => {
    const table: TableResult = {
      box: [10, 10, 500, 180],
      rows: 3,
      cols: 2,
      grid: [
        ["कित्ता नं.", "क्षेत्रफल"],
        ["४८२", "०-४-२-०"],
        ["४८३", "०-२-१-०"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं.", cropBoxes: [[12, 12, 120, 24]], confidence: 0.96, review: false },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "क्षेत्रफल", cropBoxes: [[150, 12, 140, 24]], confidence: 0.96, review: false },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "४८२", cropBoxes: [[12, 50, 60, 24]], confidence: 0.95, review: false },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "०-४-२-०", cropBoxes: [[150, 50, 100, 24]], confidence: 0.93, review: false },
        { row: 2, col: 0, rowSpan: 1, colSpan: 1, text: "४८३", cropBoxes: [[12, 90, 60, 24]], confidence: 0.71, review: true },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1, text: "०-२-१-०", cropBoxes: [[150, 90, 100, 24]], confidence: 0.92, review: false },
      ],
      markdown: "",
    };
    const parsed = parseDocument([], "lalpurja", [table]);
    const kitta = parsed.fields.find((f) => f.key === "kittaNo");
    const area = parsed.fields.find((f) => f.key === "area");

    expect(kitta?.sourceBox).toEqual([12, 50, 60, 64]);
    expect(kitta?.sourceConfidence).toBeCloseTo(0.83, 5);
    expect(kitta?.sourceReview).toBe(true);
    expect(area?.sourceBox).toEqual([150, 50, 100, 64]);
    expect(area?.sourceReview).toBe(false);

    const pg: CertificatePageInput = { page: 1, docType: "lalpurja", fields: parsed.fields, tables: [table] };
    const doubts = findDoubts(parsed.fields, [pg], true);
    expect(doubts.get("kittaNo")).toEqual({ kind: "unclear", others: [], page: 1 });
    expect(doubts.get("area")).toBeUndefined();

    const clonedCells = ensureTableCells(table);
    expect(clonedCells.find((c) => c.row === 2 && c.col === 0)?.review).toBe(true);
    expect(clonedCells.find((c) => c.row === 2 && c.col === 1)?.review).toBe(false);
  });

  it("falls back to sourceConfidence when sourceReview is undefined and respects explicit sourceReview=false", () => {
    const box = [10, 20, 30, 40] as never;
    const lowConfPage = page(1, [field("wardNo", "9", { sourceBox: box, sourceConfidence: 0.7 })], "lalpurja");
    expect(findDoubts(lowConfPage.fields, [lowConfPage], true).get("wardNo")).toEqual({
      kind: "unclear",
      others: [],
      page: 1,
    });

    const clearedReviewPage = page(
      1,
      [field("wardNo", "9", { sourceBox: box, sourceConfidence: 0.7, sourceReview: false })],
      "lalpurja"
    );
    expect(findDoubts(clearedReviewPage.fields, [clearedReviewPage], true).get("wardNo")).toBeUndefined();
  });
});
