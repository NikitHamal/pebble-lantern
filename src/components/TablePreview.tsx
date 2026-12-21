import React, { useMemo, useState } from "react";
import { Check, Copy, Table2 } from "lucide-react";
import type { TableResult } from "../lib/ocrClient";
import {
  ensureTableCells,
  getPreferredEnglishTableMarkdown,
  toMarkdownTable,
  type TableCellResult,
} from "../lib/table";

export type TableViewMode = "bilingual" | "english" | "nepali";

export interface TableCellEditPatch {
  text?: string;
  english?: string;
}

interface TablePreviewProps {
  tables: TableResult[];
  compact?: boolean;
  onChangeTableCell?: (tableIndex: number, row: number, col: number, patch: TableCellEditPatch) => void;
}

const VIEW_MODES: Array<[TableViewMode, string]> = [
  ["bilingual", "Bilingual"],
  ["english", "English"],
  ["nepali", "Nepali"],
];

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
  compact = false,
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
    if (compact) return null;
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center text-[#5A606D] space-y-2">
        <div className="h-10 w-10 rounded-2xl bg-[#EBE5DC] text-[#1B365D] flex items-center justify-center">
          <Table2 className="w-5 h-5" />
        </div>
        <div className="text-sm font-semibold text-[#1B365D]">No bordered tables detected</div>
        <div className="text-xs max-w-xs">
          Bordered schedules from Lalpurja, tax receipts, and tax clearance certificates will appear here automatically.
        </div>
      </div>
    );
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

  return (
    <div className={compact ? "space-y-3" : "h-full overflow-y-auto px-3 py-2.5 space-y-3"}>
      {preparedTables.map(({ tbl, rows, rowsByIndex }, idx) => (
          <div
            key={idx}
            className="rounded-2xl bg-[#F3EFE8] border border-[#DFD8CC] overflow-hidden"
          >
            <div className="px-3 py-1.5 bg-[#EBE5DC] border-b border-[#DFD8CC] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1B365D]">
                <Table2 className="w-3.5 h-3.5 text-[#B84228]" />
                <span>Table {idx + 1}</span>
                <span className="text-[11px] font-medium text-[#5A606D] tabular-nums">
                  ({tbl.rows} × {tbl.cols})
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <div
                  className="flex items-center gap-0.5 p-0.5 rounded-full bg-[#DFD8CC]"
                  role="group"
                  aria-label="Table language view"
                >
                  {VIEW_MODES.map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setViewMode(mode)}
                      className={`m3-flat px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer ${
                        viewMode === mode ? "bg-[#1B365D] text-white" : "text-[#4E5563]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => copyMarkdown(tbl, idx)}
                  className="m3-flat inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-[11px] font-medium text-[#1B365D] hover:bg-white cursor-pointer"
                >
                  {copiedIdx === idx ? (
                    <Check className="w-3 h-3 text-[#146C43]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedIdx === idx ? "Copied" : "Copy MD"}</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto bg-[#FAF8F5]">
              <table className="w-full border-collapse text-xs">
                <tbody>
                  {rows.map((r) => {
                    const isHeader = r === 0;
                    const rowCells = rowsByIndex.get(r) ?? [];

                    return (
                      <tr
                        key={r}
                        className={
                          isHeader
                            ? "bg-[#F3EFE8] font-semibold text-[#1B365D]"
                            : "border-t border-[#E5DFD5] hover:bg-white"
                        }
                      >
                        {rowCells.map((cell) => {
                          const Tag = isHeader ? "th" : "td";
                          const englishVal = cell.english ?? "";
                          const inputBaseClass =
                            "w-full min-w-[72px] px-1.5 py-0.5 rounded bg-white/80 border border-transparent hover:border-[#D8D0C5] focus:bg-white focus:border-[#1B365D] focus:outline-none text-xs";

                          return (
                            <Tag
                              key={`${cell.row}-${cell.col}`}
                              rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                              colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                              className="px-2 py-1.5 text-left align-top border-r last:border-r-0 border-[#E5DFD5] whitespace-pre-wrap"
                            >
                              {onChangeTableCell ? (
                                <div className="space-y-1">
                                  {(viewMode === "nepali" || viewMode === "bilingual") && (
                                    <input
                                      type="text"
                                      aria-label={`Table ${idx + 1} row ${cell.row + 1} column ${cell.col + 1} Nepali`}
                                      value={cell.text}
                                      onChange={(e) =>
                                        onChangeTableCell(idx, cell.row, cell.col, {
                                          text: e.target.value,
                                        })
                                      }
                                      placeholder="—"
                                      className={`${inputBaseClass} font-ne ${
                                        isHeader ? "font-semibold text-[#1B365D]" : "text-[#191C20]"
                                      }`}
                                    />
                                  )}
                                  {(viewMode === "english" || viewMode === "bilingual") && (
                                    <input
                                      type="text"
                                      aria-label={`Table ${idx + 1} row ${cell.row + 1} column ${cell.col + 1} English`}
                                      value={englishVal}
                                      onChange={(e) =>
                                        onChangeTableCell(idx, cell.row, cell.col, {
                                          english: e.target.value,
                                        })
                                      }
                                      placeholder={cell.text ? "Translating…" : "—"}
                                      className={`${inputBaseClass} ${
                                        isHeader
                                          ? "font-semibold text-[#1B365D]"
                                          : "font-medium text-[#1B365D]"
                                      }`}
                                    />
                                  )}
                                </div>
                              ) : (
                                <div className="space-y-0.5">
                                  {(viewMode === "nepali" || viewMode === "bilingual") && (
                                    <div className="font-ne">
                                      {cell.text || <span className="text-[#9CA3AF]">—</span>}
                                    </div>
                                  )}
                                  {(viewMode === "english" || viewMode === "bilingual") && (
                                    <div className="font-medium text-[#1B365D]">
                                      {englishVal || cell.text || (
                                        <span className="text-[#9CA3AF]">—</span>
                                      )}
                                    </div>
                                  )}
                                </div>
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
          </div>
      ))}
    </div>
  );
});
