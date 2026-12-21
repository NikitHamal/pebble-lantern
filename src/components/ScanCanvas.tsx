import React, { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  RotateCw,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { LineResult, TableResult } from "../lib/ocrClient";
import type { ExtractedField } from "../lib/docMeta";
import { Button, Checkbox, IconButton } from "./ui";

interface ScanCanvasProps {
  imageUrl: string | null;
  imageSize: { w: number; h: number } | null;
  lines: LineResult[];
  tables: TableResult[];
  fields: ExtractedField[];
  /** The field being edited: its source is marked and it is the default target for a chosen line. */
  focusedField: ExtractedField | null;
  hasFile: boolean;
  pageCount: number;
  currentPage: number;
  scannedPages: ReadonlySet<number>;
  isBatchScanning: boolean;
  /** This file is being read. */
  isRunning: boolean;
  /** Any file is being read, so a new scan cannot start. */
  isBusy: boolean;
  statusText: string;
  error: string | null;
  blurBoost: boolean;
  onToggleBlurBoost: () => void;
  notebookMode: boolean;
  onToggleNotebookMode: () => void;
  suppressStamps: boolean;
  onToggleStamps: () => void;
  onRotate: () => void;
  onOpenFiles: () => void;
  onPageChange: (page: number) => void;
  onScanAll: () => void;
  onCancelBatchScan: () => void;
  onAssignLineToField: (fieldKey: string, line: LineResult) => void;
  onRescan: () => void;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

export const ScanCanvas: React.FC<ScanCanvasProps> = ({
  imageUrl,
  imageSize,
  lines,
  tables,
  fields,
  focusedField,
  hasFile,
  pageCount,
  currentPage,
  scannedPages,
  isBatchScanning,
  isRunning,
  isBusy,
  statusText,
  error,
  blurBoost,
  onToggleBlurBoost,
  notebookMode,
  onToggleNotebookMode,
  suppressStamps,
  onToggleStamps,
  onRotate,
  onOpenFiles,
  onPageChange,
  onScanAll,
  onCancelBatchScan,
  onAssignLineToField,
  onRescan,
}) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [showBoxes, setShowBoxes] = useState(true);
  const [showOptions, setShowOptions] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [assignKey, setAssignKey] = useState("");
  const sourceBox = focusedField?.sourceBox ?? null;
  const focusedKey = focusedField?.key;

  useEffect(() => {
    if (focusedKey) setAssignKey(focusedKey);
  }, [focusedKey]);

  useEffect(() => {
    setSelectedIdx(null);
  }, [imageUrl, currentPage]);

  // Bring the source of the focused field into view without moving the rest of the page.
  useEffect(() => {
    const viewport = viewportRef.current;
    const page = pageRef.current;
    if (!viewport || !page || !sourceBox || !imageSize) return;
    const scale = page.clientWidth / imageSize.w;
    const [x, y, w, h] = sourceBox;
    const left = page.offsetLeft + x * scale;
    const top = page.offsetTop + y * scale;
    const visible =
      top >= viewport.scrollTop &&
      top + h * scale <= viewport.scrollTop + viewport.clientHeight &&
      left >= viewport.scrollLeft &&
      left + w * scale <= viewport.scrollLeft + viewport.clientWidth;
    if (visible) return;
    viewport.scrollTo({
      left: left + (w * scale) / 2 - viewport.clientWidth / 2,
      top: top + (h * scale) / 2 - viewport.clientHeight / 2,
      behavior: "smooth",
    });
  }, [sourceBox, imageSize]);

  const selectedLine = selectedIdx !== null ? lines[selectedIdx] ?? null : null;
  const assignTarget = fields.some((f) => f.key === assignKey) ? assignKey : fields[0]?.key ?? "";
  // While a batch runs, finished pages can be checked; unread pages would start a competing scan.
  const canGoTo = (page: number) =>
    page >= 1 && page <= pageCount && (!isBusy || (isBatchScanning && scannedPages.has(page)));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-13 shrink-0 flex-wrap items-center gap-x-2 border-b border-rule px-2 py-1.5">
        {pageCount > 1 && (
          <div className="flex items-center">
            <IconButton
              label="Previous page"
              disabled={!canGoTo(currentPage - 1)}
              onClick={() => onPageChange(currentPage - 1)}
            >
              <ChevronLeft className="size-4" />
            </IconButton>
            <span className="tabular-nums whitespace-nowrap">
              {currentPage} of {pageCount}
            </span>
            <IconButton
              label="Next page"
              disabled={!canGoTo(currentPage + 1)}
              onClick={() => onPageChange(currentPage + 1)}
            >
              <ChevronRight className="size-4" />
            </IconButton>
          </div>
        )}
        {!isBatchScanning && scannedPages.size < pageCount && pageCount > 1 && (
          <Button disabled={isBusy} onClick={onScanAll}>
            Read all
          </Button>
        )}
        <div className="ml-auto flex items-center">
          <IconButton
            label="Zoom out"
            disabled={!imageUrl || zoom <= MIN_ZOOM}
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 0.25))}
          >
            <ZoomOut className="size-4" />
          </IconButton>
          <button
            type="button"
            disabled={!imageUrl}
            title="Reset zoom"
            onClick={() => setZoom(1)}
            className="hidden h-9 w-12 rounded sm:block text-center tabular-nums enabled:hover:bg-tint disabled:opacity-45"
          >
            {Math.round(zoom * 100)}%
          </button>
          <IconButton
            label="Zoom in"
            disabled={!imageUrl || zoom >= MAX_ZOOM}
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 0.25))}
          >
            <ZoomIn className="size-4" />
          </IconButton>
          <IconButton label="Rotate page" disabled={!imageUrl || isBusy} onClick={onRotate}>
            <RotateCw className="size-4" />
          </IconButton>
          <IconButton
            label="Scan options"
            aria-expanded={showOptions}
            aria-controls="scan-options"
            className={showOptions ? "bg-desk" : ""}
            onClick={() => setShowOptions((v) => !v)}
          >
            <SlidersHorizontal className="size-4" />
          </IconButton>
        </div>
      </div>

      {showOptions && (
        <div
          id="scan-options"
          className="flex shrink-0 flex-wrap items-center gap-x-5 border-b border-rule px-3 py-1.5"
        >
          <Checkbox checked={showBoxes} onChange={setShowBoxes}>
            Outline text
          </Checkbox>
          <Checkbox checked={suppressStamps} disabled={isBusy} onChange={onToggleStamps}>
            Ignore stamps
          </Checkbox>
          <Checkbox checked={notebookMode} disabled={isBusy} onChange={onToggleNotebookMode}>
            Ignore red ink
          </Checkbox>
          <Checkbox checked={blurBoost} disabled={isBusy} onChange={onToggleBlurBoost}>
            Darken faint text
          </Checkbox>
          <Button className="ml-auto" disabled={!hasFile || isBusy} onClick={onRescan}>
            Read again
          </Button>
        </div>
      )}

      <div ref={viewportRef} className="relative min-h-0 flex-1 overflow-auto bg-desk">
        {imageUrl ? (
          <div className="min-w-fit p-3" style={{ width: `${zoom * 100}%` }}>
            <div ref={pageRef}>
              <div className="relative">
                <img
                  src={imageUrl}
                  alt={`Page ${currentPage}`}
                  className="block h-auto w-full"
                  style={blurBoost ? { filter: "contrast(1.32) brightness(1.03)" } : undefined}
                />
                {imageSize && imageSize.w > 0 && (
                  <svg
                    viewBox={`0 0 ${imageSize.w} ${imageSize.h}`}
                    className="absolute inset-0 h-full w-full mix-blend-multiply"
                  >
                    {sourceBox && (
                      <rect
                        x={sourceBox[0] - 6}
                        y={sourceBox[1] - 4}
                        width={sourceBox[2] + 12}
                        height={sourceBox[3] + 8}
                        className="pointer-events-none fill-marker"
                      />
                    )}
                    {showBoxes &&
                      tables.map((tbl, idx) => (
                        <rect
                          key={`table-${idx}`}
                          x={tbl.box[0]}
                          y={tbl.box[1]}
                          width={tbl.box[2]}
                          height={tbl.box[3]}
                          strokeWidth={2.5}
                          vectorEffect="non-scaling-stroke"
                          className="pointer-events-none fill-none stroke-action"
                        />
                      ))}
                    {showBoxes &&
                      lines.map((line, idx) => {
                        const selected = selectedIdx === idx;
                        return (
                          <rect
                            key={idx}
                            x={line.box[0]}
                            y={line.box[1]}
                            width={line.box[2]}
                            height={line.box[3]}
                            strokeWidth={selected ? 2.5 : line.review ? 2 : 1}
                            strokeDasharray={line.review && !selected ? "5 3" : undefined}
                            vectorEffect="non-scaling-stroke"
                            className={`cursor-pointer ${
                              selected
                                ? "fill-action/20 stroke-action"
                                : `fill-transparent hover:fill-action/15 ${
                                    line.review ? "stroke-review" : "stroke-action/60"
                                  }`
                            }`}
                            onClick={() => setSelectedIdx(selected ? null : idx)}
                          />
                        );
                      })}
                  </svg>
                )}
              </div>
            </div>
          </div>
        ) : (
          !error &&
          !isRunning && (
            <div className="flex h-full items-center justify-center p-6">
              {hasFile ? "Waiting to be read" : <Button onClick={onOpenFiles}>Open files</Button>}
            </div>
          )
        )}
      </div>

      {error && !isRunning && (
        <div role="alert" className="flex shrink-0 items-center gap-3 border-t border-rule px-3 py-2">
          <span className="min-w-0 flex-1 text-danger">{error}</span>
          <Button disabled={isBusy} onClick={onRescan}>
            Try again
          </Button>
        </div>
      )}

      {isRunning && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-t border-rule px-3 py-2">
          <LoaderCircle className="size-4 shrink-0 animate-spin" />
          <span className="min-w-0 flex-1 truncate">{statusText}</span>
          {isBatchScanning && <Button onClick={onCancelBatchScan}>Stop</Button>}
        </div>
      )}

      {selectedLine && !isRunning && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-rule px-3 py-2">
          <span className="min-w-0 flex-1 basis-40 truncate" title={selectedLine.text}>
            {selectedLine.text}
          </span>
          <select
            aria-label="Field to fill"
            value={assignTarget}
            onChange={(e) => setAssignKey(e.target.value)}
            className="control-input w-auto max-w-48"
          >
            {fields.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <Button
            variant="primary"
            disabled={!assignTarget}
            onClick={() => {
              onAssignLineToField(assignTarget, selectedLine);
              setSelectedIdx(null);
            }}
          >
            Fill field
          </Button>
          <IconButton label="Deselect line" onClick={() => setSelectedIdx(null)}>
            <X className="size-4" />
          </IconButton>
        </div>
      )}
    </div>
  );
};
