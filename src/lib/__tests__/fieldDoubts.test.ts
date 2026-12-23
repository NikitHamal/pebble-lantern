import { describe, expect, it } from "vitest";
import type { DocType, ExtractedField } from "../docMeta";
import { findConfirmedOtherPage, findDoubts, sameReading } from "../fieldDoubts";
import { mergePageFields, type CertificatePageInput } from "../fieldMerge";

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
});

describe("findConfirmedOtherPage", () => {
  it("returns the confirmed reading from another citizenship page on a non-winning page", () => {
    const pages = [
      page(1, [field("fullName", "Abhas Basnet", { nepali: "आभास बस्नेत", confirmed: false })]),
      page(2, [field("fullName", "ABHAS BASNET", { confirmed: true })]),
    ];

    expect(findConfirmedOtherPage(pages, 1, "fullName")).toEqual({
      page: 2,
      english: "ABHAS BASNET",
      nepali: "",
    });
    expect(findConfirmedOtherPage(pages, 2, "fullName")).toBeNull();
  });

  it("returns an empty reading when another page confirmed the field as blank", () => {
    const pages = [
      page(1, [field("spouseName", "Sita Rai", { confirmed: false })]),
      page(2, [field("spouseName", "", { confirmed: true })]),
    ];

    expect(findConfirmedOtherPage(pages, 1, "spouseName")).toEqual({
      page: 2,
      english: "",
      nepali: "",
    });
  });

  it("returns null for non-citizenship documents", () => {
    const pages = [
      page(1, [field("wardNo", "9")], "tax_clearance"),
      page(2, [field("wardNo", "3", { confirmed: true })], "tax_clearance"),
    ];

    expect(findConfirmedOtherPage(pages, 1, "wardNo")).toBeNull();
  });
});
