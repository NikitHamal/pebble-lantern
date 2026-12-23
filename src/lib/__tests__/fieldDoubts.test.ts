import { describe, expect, it } from "vitest";
import type { DocType, ExtractedField } from "../docMeta";
import { findDoubts, sameReading } from "../fieldDoubts";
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

  it("never compares citizenship fields against tax or land pages in a mixed PDF", () => {
    const citPage = page(
      1,
      [
        field("district", "Kaski", { sourceConfidence: 0.7 }),
        field("municipality", "Pokhara", { sourceConfidence: 0.7 }),
      ],
      "citizenship"
    );
    const taxPage = page(
      2,
      [
        field("district", "Kathmandu", { sourceConfidence: 0.95 }),
        field("municipality", "Lalitpur", { sourceConfidence: 0.95 }),
        field("panNo", ""),
      ],
      "tax_clearance"
    );
    const mixed = [citPage, taxPage];

    // Citizenship page should not conflict with tax clearance district/municipality.
    expect(findDoubts(citPage.fields, mixed, true).size).toBe(0);
    expect(findDoubts(mergePageFields([citPage]), mixed, true).size).toBe(0);

    // Tax clearance page should not conflict with citizenship or flag blank fields as unread.
    expect(findDoubts(taxPage.fields, mixed, true).size).toBe(0);
  });

  it("still detects cross-page conflicts within a two-page citizenship section of a mixed PDF", () => {
    const citFront = page(1, [field("district", "Kaski", { sourceConfidence: 0.8 })], "citizenship");
    const citBack = page(2, [field("district", "Jhapa", { sourceConfidence: 0.95 })], "citizenship");
    const taxPage = page(3, [field("district", "Kathmandu", { sourceConfidence: 0.99 })], "tax_clearance");
    const mixed = [citFront, citBack, taxPage];

    const citMerged = mergePageFields([citFront, citBack]);
    const doubts = findDoubts(citMerged, mixed, true);
    expect(doubts.get("district")).toEqual({
      kind: "conflict",
      others: [{ page: 1, english: "Kaski" }],
    });
    // Kathmandu from page 3 must not appear in citizenship conflict alternatives.
    expect(doubts.get("district")?.others.some((o) => o.page === 3)).toBe(false);
  });
});
