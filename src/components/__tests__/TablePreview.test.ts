import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TablePreview, groupTableCellsByRow } from "../TablePreview";
import { ensureTableCells, updateTableCell, type TableCellResult, type TableResult } from "../../lib/table";

function legacyRowCells(table: TableResult, row: number): TableCellResult[] {
  return ensureTableCells(table)
    .filter((c) => c.row === row)
    .sort((a, b) => a.col - b.col);
}

describe("TablePreview row grouping and memoization", () => {
  it("wraps TablePreview in React.memo to skip re-renders when props are unchanged", () => {
    const memoSymbol = Symbol.for("react.memo");
    expect((TablePreview as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoSymbol);
  });

  it("matches prior .filter().sort() row and column order for out-of-order cells with rowSpan and colSpan", () => {
    const table: TableResult = {
      box: [0, 0, 600, 240],
      rows: 4,
      cols: 4,
      grid: [
        ["सि.नं.", "विवरण", "", "रकम"],
        ["१", "प्रथम किस्ता", "स्वीकृत", "१०,०००"],
        ["", "दोस्रो किस्ता", "बाँकी", "२०,०००"],
        ["", "", "", ""],
      ],
      cells: [
        // Deliberately scrambled order across rows and columns
        { row: 2, col: 3, rowSpan: 1, colSpan: 1, text: "२०,०००", english: "20,000" },
        { row: 0, col: 3, rowSpan: 1, colSpan: 1, text: "रकम", english: "Amount" },
        { row: 1, col: 2, rowSpan: 1, colSpan: 1, text: "स्वीकृत", english: "Approved" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 2, text: "विवरण", english: "Particulars" },
        { row: 1, col: 0, rowSpan: 3, colSpan: 1, text: "१", english: "1" },
        { row: 2, col: 1, rowSpan: 2, colSpan: 1, text: "दोस्रो किस्ता", english: "Second Installment" },
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "सि.नं.", english: "S.N." },
        { row: 1, col: 3, rowSpan: 1, colSpan: 1, text: "१०,०००", english: "10,000" },
        { row: 2, col: 2, rowSpan: 2, colSpan: 1, text: "बाँकी", english: "Pending" },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "प्रथम किस्ता", english: "First Installment" },
        // Row 3 has no cells of its own (covered by rowSpan from rows 1 and 2)
      ],
      markdown: "",
    };

    const grouped = groupTableCellsByRow(table);
    const rowCount = Math.max(table.rows, table.grid.length);
    for (let r = 0; r < rowCount; r++) {
      expect(grouped.get(r) ?? []).toEqual(legacyRowCells(table, r));
    }

    // Verify rendered HTML preserves exact row count, th/td tags, colSpan/rowSpan attributes, and cell order
    const html = renderToStaticMarkup(React.createElement(TablePreview, { tables: [table] }));
    const trMatches = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)];
    expect(trMatches).toHaveLength(4);

    // Row 0: <th> cells in col order 0, 1 (colSpan=2), 3
    expect(trMatches[0][1]).toContain("<th");
    expect(trMatches[0][1]).toContain('colSpan="2"');
    const row0Order = [
      trMatches[0][1].indexOf("S.N."),
      trMatches[0][1].indexOf("Particulars"),
      trMatches[0][1].indexOf("Amount"),
    ];
    expect(row0Order[0]).toBeGreaterThan(-1);
    expect(row0Order[0]).toBeLessThan(row0Order[1]);
    expect(row0Order[1]).toBeLessThan(row0Order[2]);

    // Row 1: <td> cells in col order 0 (rowSpan=3), 1, 2, 3
    expect(trMatches[1][1]).toContain('rowSpan="3"');
    const row1Order = [
      trMatches[1][1].indexOf("First Installment"),
      trMatches[1][1].indexOf("Approved"),
      trMatches[1][1].indexOf("10,000"),
    ];
    expect(row1Order[0]).toBeGreaterThan(-1);
    expect(row1Order[0]).toBeLessThan(row1Order[1]);
    expect(row1Order[1]).toBeLessThan(row1Order[2]);

    // Row 2: <td> cells in col order 1 (rowSpan=2), 2 (rowSpan=2), 3
    expect(trMatches[2][1]).toContain('rowSpan="2"');
    const row2Order = [
      trMatches[2][1].indexOf("Second Installment"),
      trMatches[2][1].indexOf("Pending"),
      trMatches[2][1].indexOf("20,000"),
    ];
    expect(row2Order[0]).toBeGreaterThan(-1);
    expect(row2Order[0]).toBeLessThan(row2Order[1]);
    expect(row2Order[1]).toBeLessThan(row2Order[2]);

    // Row 3: empty row (spanned from above)
    expect(trMatches[3][1]).toBe("");
  });

  it("synthesizes and groups cells identically when table.cells is empty", () => {
    const table: TableResult = {
      box: [0, 0, 300, 120],
      rows: 2,
      cols: 3,
      grid: [
        ["H1", "H2", "H3"],
        ["A", "B", "C"],
      ],
      cells: [],
      markdown: "",
    };

    const grouped = groupTableCellsByRow(table);
    for (let r = 0; r < 2; r++) {
      expect(grouped.get(r) ?? []).toEqual(legacyRowCells(table, r));
    }
  });

  it("does not render raw Devanagari in the read-only English view when a cell is cleared via englishOverridden", () => {
    const baseTable: TableResult = {
      box: [0, 0, 300, 120],
      rows: 2,
      cols: 2,
      grid: [
        ["विवरण", "रकम"],
        ["भूमि कर", "५,०००"],
      ],
      cells: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "विवरण", english: "Particulars" },
        { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "रकम", english: "Amount" },
        { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "भूमि कर", english: "Land Tax" },
        // Untranslated cell (englishOverridden not set) should still fall back to raw Nepali text
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "५,०००", english: "" },
      ],
      markdown: "",
    };

    const clearedTable = updateTableCell(baseTable, 1, 0, { english: "" });
    const html = renderToStaticMarkup(React.createElement(TablePreview, { tables: [clearedTable] }));

    const tdMatches = [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)];
    expect(tdMatches).toHaveLength(2);

    // Cleared cell: Nepali div shows raw text, English div stays empty (no Devanagari fallback)
    const clearedCellDivs = [...tdMatches[0][1].matchAll(/<div[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    expect(clearedCellDivs).toEqual(["भूमि कर", ""]);

    // Untranslated cell: both Nepali div and English fallback div show raw text
    const untranslatedCellDivs = [...tdMatches[1][1].matchAll(/<div[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    expect(untranslatedCellDivs).toEqual(["५,०००", "५,०००"]);
  });
});
