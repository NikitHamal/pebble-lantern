import { describe, expect, it } from "vitest";
import { TABLE_TERMS, translateTableTerm } from "../tableTerms";
import {
  defaultOfflineTranslator,
  normalizeTableCellOffline,
  translateTable,
  type TranslationProvider,
} from "../translator";
import type { TableResult } from "../ocrClient";

const table = (grid: string[][]): TableResult => ({
  box: [0, 0, 400, 200],
  rows: grid.length,
  cols: grid[0].length,
  grid,
  cells: grid.flatMap((r, row) => r.map((text, col) => ({ row, col, rowSpan: 1, colSpan: 1, text }))),
  markdown: "",
});

describe("table terms", () => {
  it.each([
    ["सि.नं.", "S.N."],
    ["सि. नं", "S.N."],
    ["क्र.सं.", "S.N."],
    ["क्र. सं.", "S.N."],
    ["रकम", "Amount"],
    ["रकम रु.", "Amount (NPR)"],
    ["रकम (रु.)", "Amount (NPR)"],
    ["रु.", "NPR"],
    ["कैफियत", "Remarks"],
    ["कैफियत:", "Remarks:"],
    ["चुक्ता", "Paid"],
    ["विवरण", "Particulars"],
    ["बिबरण", "Particulars"],
    ["कर रकम", "Tax Amount"],
    ["कुल जम्मा", "Grand Total"],
    ["जम्मा रकम", "Total Amount"],
    ["जम्मा रु. १२,५००", "Total NPR 12,500"],
    ["बाँकी", "Pending"],
    ["बांकी", "Pending"],
    ["बक्यौता", "Arrears"],
    ["जरीवाना", "Fine"],
    ["मुल्याङ्कन", "Valuation"],
    ["मूल्यांकन रकम", "Assessed Value"],
    ["बैङ्क खाता नं.", "Bank Account No."],
    ["कि.नं.", "Plot (Kitta) No."],
    ["कित्ता नं.", "Plot (Kitta) No."],
    ["जग्गाको विवरण", "Land Details"],
    ["मोहीको नाम", "Tenant (Mohi) Name"],
    ["प्रथम किस्ता", "First Installment"],
    ["सम्पत्ति कर र जरिवाना", "Property Tax and Fine"],
    ["नाम / ठेगाना", "Name/Address"],
    ["स्वीकृत", "Approved"],
    ["आर्थिक वर्ष", "Fiscal Year"],
  ])("translates %s", (ne, en) => {
    expect(normalizeTableCellOffline(ne)).toBe(en);
  });

  it("leaves cells with any unknown word to the general translator", () => {
    expect(translateTableTerm("राम बहादुर श्रेष्ठ")).toBeNull();
    expect(translateTableTerm("जम्मा बहादुर")).toBeNull();
    expect(normalizeTableCellOffline("राम बहादुर श्रेष्ठ")).toBe("Ram Bahadur Shrestha");
    expect(translateTableTerm("१२,५००")).toBeNull();
  });

  it("has no terms that fold onto each other with different meanings", () => {
    for (const [ne, en] of Object.entries(TABLE_TERMS)) expect(translateTableTerm(ne), ne).toBe(en);
  });

  it("translates headers and statuses in a full table, offline and when a service fails", async () => {
    const source = table([
      ["सि.नं.", "आर्थिक वर्ष", "रकम", "कैफियत"],
      ["१", "२०७८/७९", "१२,५००", "चुक्ता"],
    ]);
    const failing: TranslationProvider = {
      id: "test",
      name: "Test",
      isOffline: false,
      translate: async () => {
        throw new Error("offline");
      },
    };
    for (const provider of [defaultOfflineTranslator, failing]) {
      const { table: out } = await translateTable(source, provider);
      expect(out.englishGrid?.[0]).toEqual(["S.N.", "Fiscal Year", "Amount", "Remarks"]);
      expect(out.englishGrid?.[1][3]).toBe("Paid");
    }
  });
});
