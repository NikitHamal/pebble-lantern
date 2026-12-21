import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Layers,
  RefreshCw,
  RotateCw,
  Upload,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { LineResult, TableResult } from "../lib/ocrClient";
import type { ExtractedField } from "../lib/docMeta";
import type { PageRotation } from "../lib/pageRotation";

interface ScanCanvasProps {
  imageUrl: string | null;
  imageSize: { w: number; h: number } | null;
  lines: LineResult[];
  tables?: TableResult[];
  fields: ExtractedField[];
  pageCount: number;
  currentPage: number;
  scannedPageCount?: number;
  isBatchScanning?: boolean;
  rotation: PageRotation;
  deskewAngle?: number;
  isRunning: boolean;
  statusText: string;
  blurBoost: boolean;
  onToggleBlurBoost: () => void;
  onRotate: () => void;
  notebookMode: boolean;
  onToggleNotebookMode: () => void;
  suppressStamps: boolean;
  onToggleStamps: () => void;
  onFileSelected: (file: File) => void;
  onPageChange: (page: number) => void;
  onScanAll?: () => void;
  onCancelBatchScan?: () => void;
  onAssignLineToField: (fieldKey: string, line: LineResult) => void;
  onRescan: () => void;
}

export const ScanCanvas: React.FC<ScanCanvasProps> = ({
  imageUrl,
  imageSize,
  lines,
  tables = [],
  fields,
  pageCount,
  currentPage,
  scannedPageCount = 0,
  isBatchScanning = false,
  rotation,
  deskewAngle = 0,
  isRunning,
  statusText,
  blurBoost,
  onToggleBlurBoost,
  onRotate,
  notebookMode,
  onToggleNotebookMode,
  suppressStamps,
  onToggleStamps,
  onFileSelected,
  onPageChange,
  onScanAll,
  onCancelBatchScan,
  onAssignLineToField,
  onRescan,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [showBoxes, setShowBoxes] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [assignKey, setAssignKey] = useState<string>("");

  useEffect(() => {
    setSelectedIdx(null);
  }, [imageUrl, currentPage]);

  const selectedLine = selectedIdx !== null ? lines[selectedIdx] ?? null : null;

  return (
    <div className="flex flex-col h-full bg-[#F3EFE8] rounded-2xl border border-[#DFD8CC] overflow-hidden">
      <input
        ref={fileRef}
        type="file"
        accept="image/*,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFileSelected(f);
          e.target.value = "";
        }}
      />

      {/* Compact single-row toolbar */}
      <div className="px-2.5 py-2 bg-[#EBE5DC] border-b border-[#DFD8CC] flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          {pageCount > 1 && (
            <>
              <div className="inline-flex items-center rounded-full bg-[#FAF8F5] border border-[#D8D0C5] px-1 py-0.5 text-xs font-semibold text-[#1B365D]">
                <button
                  type="button"
                  disabled={currentPage <= 1 || isRunning}
                  onClick={() => onPageChange(currentPage - 1)}
                  className="p-0.5 rounded-full hover:bg-[#EBE5DC] disabled:opacity-35 cursor-pointer"
                  title="Previous page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 tabular-nums">
                  {currentPage}/{pageCount}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= pageCount || isRunning}
                  onClick={() => onPageChange(currentPage + 1)}
                  className="p-0.5 rounded-full hover:bg-[#EBE5DC] disabled:opacity-35 cursor-pointer"
                  title="Next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <span
                className="px-2 py-0.5 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-[11px] font-medium text-[#4E5563] tabular-nums"
                title={`${scannedPageCount} of ${pageCount} pages scanned`}
              >
                {scannedPageCount}/{pageCount} scanned
              </span>

              {isBatchScanning ? (
                onCancelBatchScan && (
                  <button
                    type="button"
                    onClick={onCancelBatchScan}
                    className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F8DDD6] border border-[#EBC4BA] text-xs font-semibold text-[#7A2311] hover:bg-[#F3CFC5] cursor-pointer"
                    title="Stop batch scan after the current page finishes"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Cancel</span>
                  </button>
                )
              ) : (
                scannedPageCount < pageCount &&
                onScanAll && (
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={onScanAll}
                    className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1B365D] text-white text-xs font-semibold hover:bg-[#142847] disabled:opacity-40 cursor-pointer"
                    title="Scan all remaining unscanned pages sequentially"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>Scan All</span>
                  </button>
                )
              )}
            </>
          )}

          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
            className="p-1.5 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-[#1B365D] hover:bg-white cursor-pointer"
            title="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-semibold text-[#4E5563] tabular-nums w-9 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.25).toFixed(2)))}
            className="p-1.5 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-[#1B365D] hover:bg-white cursor-pointer"
            title="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowBoxes((v) => !v)}
            className={`m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer border ${
              showBoxes
                ? "bg-[#DCE5F2] border-[#C4D3E8] text-[#1B365D]"
                : "bg-[#FAF8F5] border-[#D8D0C5] text-[#4E5563]"
            }`}
          >
            {showBoxes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>Boxes</span>
          </button>

          <button
            type="button"
            onClick={onToggleBlurBoost}
            aria-pressed={blurBoost}
            title="Opt-in soft contrast boost for low-contrast blurry scans"
            className={`m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer border ${
              blurBoost
                ? "bg-[#F8DDD6] border-[#EBC4BA] text-[#7A2311]"
                : "bg-[#FAF8F5] border-[#D8D0C5] text-[#4E5563]"
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Boost</span>
          </button>

          <button
            type="button"
            onClick={onToggleNotebookMode}
            aria-pressed={notebookMode}
            title="Notebook red-line mode: suppress red margin lines and red-ink annotations"
            className={`m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer border ${
              notebookMode
                ? "bg-[#F8DDD6] border-[#EBC4BA] text-[#7A2311]"
                : "bg-[#FAF8F5] border-[#D8D0C5] text-[#4E5563]"
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Notebook</span>
          </button>

          <button
            type="button"
            onClick={onToggleStamps}
            aria-pressed={suppressStamps}
            title="Suppress stamps"
            className={`m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer border ${
              suppressStamps
                ? "bg-[#DCE5F2] border-[#C4D3E8] text-[#1B365D]"
                : "bg-[#FAF8F5] border-[#D8D0C5] text-[#4E5563]"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Stamps</span>
          </button>

          {imageUrl && (
            <button
              type="button"
              disabled={isRunning}
              onClick={onRotate}
              title={`Rotate page 90° clockwise (current: ${rotation}°)`}
              className={`m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer border disabled:opacity-40 ${
                rotation !== 0
                  ? "bg-[#DCE5F2] border-[#C4D3E8] text-[#1B365D]"
                  : "bg-[#FAF8F5] border-[#D8D0C5] text-[#1B365D] hover:bg-white"
              }`}
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>{rotation !== 0 ? `${rotation}°` : "Rotate"}</span>
            </button>
          )}

          {imageUrl && (
            <button
              type="button"
              disabled={isRunning}
              onClick={onRescan}
              title={
                Math.abs(deskewAngle) >= 0.5
                  ? `Rescan page (auto-deskewed ${deskewAngle > 0 ? "-" : "+"}${Math.abs(deskewAngle).toFixed(1)}°)`
                  : "Rescan page"
              }
              className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-xs font-medium text-[#1B365D] hover:bg-white disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRunning ? "animate-spin" : ""}`} />
              <span>Rescan</span>
            </button>
          )}
        </div>
      </div>

      {/* Canvas Viewport */}
      <div className="flex-1 overflow-auto relative bg-[#FAF8F5] flex items-start justify-center p-3">
        {!imageUrl ? (
          <div
            onClick={() => fileRef.current?.click()}
            className="m-auto w-full max-w-sm rounded-2xl border-2 border-dashed border-[#CFC6B8] bg-[#F3EFE8] hover:border-[#1B365D] p-8 text-center space-y-3 cursor-pointer m3-flat"
          >
            <div className="mx-auto h-11 w-11 rounded-2xl bg-[#DCE5F2] text-[#1B365D] flex items-center justify-center">
              <Upload className="w-5 h-5" />
            </div>
            <div className="text-sm font-semibold text-[#1B365D]">Open Image or PDF</div>
            {!isRunning && statusText && (
              <div className="text-xs font-medium text-[#B84228]" role="alert">
                {statusText}
              </div>
            )}
          </div>
        ) : (
          <div
            className="relative inline-block origin-top-left"
            style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: zoom === 1 ? "100%" : "none" }}
          >
            <img
              src={imageUrl}
              alt="Scan"
              className="block w-full h-auto rounded-lg border border-[#E2DBD0]"
              style={blurBoost ? { filter: "contrast(1.32) brightness(1.03)" } : undefined}
            />
            {showBoxes && imageSize && imageSize.w > 0 && (
              <svg
                viewBox={`0 0 ${imageSize.w} ${imageSize.h}`}
                className="absolute inset-0 w-full h-full"
              >
                {tables.map((tbl, tidx) => {
                  const [tx, ty, tw, th] = tbl.box;
                  return (
                    <rect
                      key={`tbl-${tidx}`}
                      x={tx}
                      y={ty}
                      width={tw}
                      height={th}
                      rx={4}
                      fill="rgba(20, 108, 67, 0.05)"
                      stroke="#146C43"
                      strokeDasharray="8 4"
                      strokeWidth={Math.max(2.5, imageSize.w / 600)}
                      className="pointer-events-none"
                    />
                  );
                })}
                {lines.map((ln, idx) => {
                  const [x, y, w, h] = ln.box;
                  const active = selectedIdx === idx;
                  const needsReview = Boolean(ln.review);
                  return (
                    <rect
                      key={idx}
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      rx={3}
                      fill={
                        active
                          ? "rgba(184, 66, 40, 0.22)"
                          : needsReview
                            ? "rgba(217, 119, 6, 0.14)"
                            : "rgba(27, 54, 93, 0.08)"
                      }
                      stroke={active ? "#B84228" : needsReview ? "#D97706" : "#1B365D"}
                      strokeDasharray={needsReview && !active ? "6 3" : undefined}
                      strokeWidth={Math.max(2, imageSize.w / 700)}
                      className="cursor-pointer"
                      onClick={() => {
                        setSelectedIdx(idx);
                        if (!assignKey && fields.length) setAssignKey(fields[0].key);
                      }}
                    />
                  );
                })}
              </svg>
            )}
          </div>
        )}

        {isRunning && (
          <div className="absolute bottom-3 left-3 right-3 rounded-xl bg-[#1B365D] text-white px-3 py-2 text-xs font-medium flex items-center justify-between gap-2">
            <span className="truncate">{statusText}</span>
            <div className="flex items-center gap-2 shrink-0">
              <span>
                {lines.length} lines{tables.length ? ` · ${tables.length} ${tables.length === 1 ? "table" : "tables"}` : ""}
              </span>
              {isBatchScanning && onCancelBatchScan && (
                <button
                  type="button"
                  onClick={onCancelBatchScan}
                  className="px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-[11px] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Compact Line Assign Bar (only shown when a box is clicked) */}
      {selectedLine && (
        <div className="px-3 py-2 bg-[#EBE5DC] border-t border-[#DFD8CC] flex flex-wrap items-center gap-2">
          <span className="font-ne text-xs font-medium text-[#191C20] truncate max-w-[220px]">
            {selectedLine.text}
          </span>
          {selectedLine.review && (
            <span className="px-1.5 py-0.5 rounded-full bg-[#FEF3C7] border border-[#F59E0B] text-[10px] font-semibold text-[#92400E]">
              Review ({Math.round(selectedLine.confidence * 100)}%)
            </span>
          )}
          <select
            value={assignKey}
            onChange={(e) => setAssignKey(e.target.value)}
            className="px-2 py-1 rounded-lg bg-white border border-[#D8D0C5] text-xs text-[#1B365D]"
          >
            {fields.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              if (assignKey) {
                onAssignLineToField(assignKey, selectedLine);
                setSelectedIdx(null);
              }
            }}
            className="px-3 py-1 rounded-full bg-[#1B365D] text-white text-xs font-semibold cursor-pointer"
          >
            Assign
          </button>
          <button
            type="button"
            onClick={() => setSelectedIdx(null)}
            className="px-2 py-1 text-xs text-[#5A606D] cursor-pointer"
          >
            Close
          </button>
        </div>
      )}
    </div>
  );
};
