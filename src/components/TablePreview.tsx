import React, { useMemo, useState } from "react";
import type { TableResult } from "../lib/ocrClient";
import {
  ensureTableCells,
  getPreferredEnglishTableMarkdown,
  resolveCellEnglishText,
  toMarkdownTable,
  type TableCellResult,
} from "../lib/table";
import { Button, Segmented } from "./ui";

export type TableViewMode = "bilingual" | "english" | "nepali";

export interface TableCellEditPatch {
  text?: string;
  english?: string;
}

interface TablePreviewProps {
  tables: TableResult[];
  onChangeTableCell?: (tableIndex: number, row: number, col: number, patch: TableCellEditPatch) => void;
}

const VIEW_MODES: Array<[TableViewMode, string]> = [
  ["bilingual", "Both"],
  ["english", "English"],
  ["nepali", "Nepali"],
];

const CELL_INPUT =
  "block h-9 w-full min-w-24 bg-transparent px-2 hover:bg-tint focus:bg-paper focus:outline-2 focus:-outline-offset-2 focus:outline-action";

export function groupTableCellsByRow(table: TableResult): Map<number, TableCellResult[]> {
  const structuredCells = ensureTableCells(table);
  const byRow = new Map<number, TableCellResult[]>();
  for (const cell of structuredCells) {
    let rowCells = byRow.get(cell.row);
    if (!rowCells) {
      rowCells = [];
      byRow.set(cell.row, rowCells);
    }
    rowCells.push(cell);
  }
  for (const rowCells of byRow.values()) {
    rowCells.sort((a, b) => a.col - b.col);
  }
  return byRow;
}

export const TablePreview = React.memo(function TablePreview({
  tables,
  onChangeTableCell,
}: TablePreviewProps) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<TableViewMode>("bilingual");
  const preparedTables = useMemo(
    () =>
      tables.map((tbl) => {
        const rowCount = Math.max(tbl.rows || 0, tbl.grid.length);
        return {
          tbl,
          rows: Array.from({ length: rowCount }, (_, r) => r),
          rowsByIndex: groupTableCellsByRow(tbl),
        };
      }),
    [tables]
  );

  if (!tables.length) {
    return <div className="p-4 text-muted">No tables on this page</div>;
  }

  const copyMarkdown = async (tbl: TableResult, idx: number) => {
    const md =
      viewMode === "nepali"
        ? tbl.markdown?.trim() || toMarkdownTable(tbl.grid)
        : getPreferredEnglishTableMarkdown(tbl);
    await navigator.clipboard.writeText(md);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1400);
  };

  const showNepali = viewMode !== "english";
  const showEnglish = viewMode !== "nepali";

  return (
    <div className="space-y-6 p-4">
      <Segmented label="Table language" options={VIEW_MODES} value={viewMode} onChange={setViewMode} />
      {preparedTables.map(({ tbl, rows, rowsByIndex }, idx) => (
        <section key={idx}>
          <div className="mb-1.5 flex items-center justify-between">
            <h3 className="text-base font-semibold">Table {idx + 1}</h3>
            <Button onClick={() => copyMarkdown(tbl, idx)}>{copiedIdx === idx ? "Copied" : "Copy"}</Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <tbody>
                {rows.map((r) => {
                  const Tag = r === 0 ? "th" : "td";
                  return (
                    <tr key={r}>
                      {(rowsByIndex.get(r) ?? []).map((cell) => {
                        const position = `Table ${idx + 1} row ${cell.row + 1} column ${cell.col + 1}`;
                        return (
                          <Tag
                            key={`${cell.row}-${cell.col}`}
                            rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                            colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                            className={`border border-field p-0 text-left align-top ${
                              r === 0 ? "bg-tint font-semibold" : "font-normal"
                            }`}
                          >
                            {onChangeTableCell ? (
                              <>
                                {showNepali && (
                                  <input
                                    type="text"
                                    lang="ne"
                                    aria-label={`${position} Nepali`}
                                    value={cell.text}
                                    onChange={(e) =>
                                      onChangeTableCell(idx, cell.row, cell.col, { text: e.target.value })
                                    }
                                    className={CELL_INPUT}
                                  />
                                )}
                                {showEnglish && (
                                  <input
                                    type="text"
                                    aria-label={`${position} English`}
                                    value={cell.english ?? ""}
                                    onChange={(e) =>
                                      onChangeTableCell(idx, cell.row, cell.col, { english: e.target.value })
                                    }
                                    className={CELL_INPUT}
                                  />
                                )}
                              </>
                            ) : (
                              <>
                                {showNepali && <div className="px-2 py-1">{cell.text}</div>}
                                {showEnglish && <div className="px-2 py-1">{resolveCellEnglishText(cell)}</div>}
                              </>
                            )}
                          </Tag>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
});
