import React, { useState } from "react";
import { Check, Copy, Table2 } from "lucide-react";
import type { TableResult } from "../lib/ocrClient";
import { toMarkdownTable } from "../lib/table";

interface TablePreviewProps {
  tables: TableResult[];
  compact?: boolean;
}

export const TablePreview: React.FC<TablePreviewProps> = ({ tables, compact = false }) => {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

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
    const md = tbl.markdown?.trim() ? tbl.markdown : toMarkdownTable(tbl.grid);
    await navigator.clipboard.writeText(md);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1400);
  };

  return (
    <div className={compact ? "space-y-3" : "h-full overflow-y-auto px-3 py-2.5 space-y-3"}>
      {tables.map((tbl, idx) => {
        const hasStructuredCells = tbl.cells && tbl.cells.length > 0;
        const rows = Array.from({ length: tbl.rows || tbl.grid.length }, (_, r) => r);

        return (
          <div
            key={idx}
            className="rounded-2xl bg-[#F3EFE8] border border-[#DFD8CC] overflow-hidden"
          >
            <div className="px-3 py-1.5 bg-[#EBE5DC] border-b border-[#DFD8CC] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1B365D]">
                <Table2 className="w-3.5 h-3.5 text-[#B84228]" />
                <span>Table {idx + 1}</span>
                <span className="text-[11px] font-medium text-[#5A606D] tabular-nums">
                  ({tbl.rows} × {tbl.cols})
                </span>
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

            <div className="overflow-x-auto bg-[#FAF8F5]">
              <table className="w-full border-collapse text-xs">
                <tbody>
                  {rows.map((r) => {
                    const isHeader = r === 0;
                    if (hasStructuredCells) {
                      const rowCells = tbl.cells
                        .filter((c) => c.row === r)
                        .sort((a, b) => a.col - b.col);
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
                            return (
                              <Tag
                                key={`${cell.row}-${cell.col}`}
                                rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                                colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                                className="font-ne px-2.5 py-1.5 text-left align-top border-r last:border-r-0 border-[#E5DFD5] whitespace-pre-wrap"
                              >
                                {cell.text || <span className="text-[#9CA3AF]">—</span>}
                              </Tag>
                            );
                          })}
                        </tr>
                      );
                    }

                    const gridRow = tbl.grid[r] ?? [];
                    return (
                      <tr
                        key={r}
                        className={
                          isHeader
                            ? "bg-[#F3EFE8] font-semibold text-[#1B365D]"
                            : "border-t border-[#E5DFD5] hover:bg-white"
                        }
                      >
                        {gridRow.map((val, c) => {
                          const Tag = isHeader ? "th" : "td";
                          return (
                            <Tag
                              key={c}
                              className="font-ne px-2.5 py-1.5 text-left align-top border-r last:border-r-0 border-[#E5DFD5] whitespace-pre-wrap"
                            >
                              {val || <span className="text-[#9CA3AF]">—</span>}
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
        );
      })}
    </div>
  );
};
