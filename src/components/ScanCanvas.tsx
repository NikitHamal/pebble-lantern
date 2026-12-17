import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  Eye,
  EyeOff,
  RotateCw,
  Sparkles,
  Upload,
  Wand2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { LineResult } from "../lib/ocrClient";

interface ScanCanvasProps {
  imageUrl: string | null;
  imageSize: { w: number; h: number } | null;
  lines: LineResult[];
  isRunning: boolean;
  statusText: string;
  blurBoost: boolean;
  onToggleBlurBoost: () => void;
  onFileSelected: (file: File) => void;
  onRescan: () => void;
}

export const ScanCanvas: React.FC<ScanCanvasProps> = ({
  imageUrl,
  imageSize,
  lines,
  isRunning,
  statusText,
  blurBoost,
  onToggleBlurBoost,
  onFileSelected,
  onRescan,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [showBoxes, setShowBoxes] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [rot, setRot] = useState(0);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    setSelectedIdx(null);
    setZoom(1);
    setRot(0);
  }, [imageUrl]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer.files?.[0];
    if (f) onFileSelected(f);
  };

  return (
    <div className="flex flex-col h-full bg-white rounded-[28px] border border-[#E6DFD3] shadow-[0_2px_16px_rgba(29,53,87,0.05)] overflow-hidden">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-[#F4F0E8]/70 border-b border-[#EAE3D7]">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#1D3557] text-white">
            <Sparkles className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-[#1D3557] leading-tight">Source Scan</h2>
            <p className="text-[11px] text-[#666A73] leading-tight">
              {lines.length > 0 ? `${lines.length} lines detected on-device` : "Private on-device OCR"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleBlurBoost}
            title="Enhances blurry phone photos & suppresses red stamps before OCR"
            className={`m3-spring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer ${
              blurBoost
                ? "bg-[#FDE4DC] text-[#9A2E17] ring-1 ring-[#C84B31]/30"
                : "bg-[#EAE5DD] text-[#4A4E57] hover:bg-[#DFD9CE]"
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Blur Boost {blurBoost ? "ON" : "OFF"}</span>
          </button>

          {imageUrl && (
            <>
              <button
                type="button"
                onClick={() => setShowBoxes((v) => !v)}
                className="m3-spring p-1.5 rounded-full bg-[#EAE5DD] text-[#353942] hover:bg-[#DDD6C9] cursor-pointer"
                title={showBoxes ? "Hide OCR boxes" : "Show OCR boxes"}
              >
                {showBoxes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.25).toFixed(2)))}
                className="m3-spring p-1.5 rounded-full bg-[#EAE5DD] text-[#353942] hover:bg-[#DDD6C9] cursor-pointer"
                title="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))}
                className="m3-spring p-1.5 rounded-full bg-[#EAE5DD] text-[#353942] hover:bg-[#DDD6C9] cursor-pointer"
                title="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setRot((r) => (r + 90) % 360)}
                className="m3-spring p-1.5 rounded-full bg-[#EAE5DD] text-[#353942] hover:bg-[#DDD6C9] cursor-pointer"
                title="Rotate 90°"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Canvas / Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
        className={`relative flex-1 min-h-[280px] overflow-auto flex items-center justify-center p-4 transition-colors ${
          dragActive ? "bg-[#D8E4F8]/40" : "bg-[#FAF8F4]"
        }`}
      >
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
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFileSelected(f);
            e.target.value = "";
          }}
        />

        {!imageUrl ? (
          <div className="w-full max-w-sm text-center py-8 px-6 rounded-[28px] border-2 border-dashed border-[#D3CBBF] bg-white/80">
            <div className="mx-auto mb-4 h-14 w-14 rounded-[20px] bg-[#D8E4F8] text-[#1D3557] flex items-center justify-center">
              <Upload className="w-7 h-7" />
            </div>
            <h3 className="text-base font-semibold text-[#1D3557]">Drop a Nepali document or photo</h3>
            <p className="mt-1.5 text-xs text-[#616670] leading-relaxed">
              Citizenship, Lalpurja, Tax Receipt, or Tax Clearance — JPG, PNG, or PDF. Runs 100% locally in your browser.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="m3-spring inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#1D3557] text-white text-xs font-semibold shadow-sm hover:bg-[#152843] cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                Upload File
              </button>
              <button
                type="button"
                onClick={() => cameraRef.current?.click()}
                className="m3-spring inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[#FDE4DC] text-[#9A2E17] text-xs font-semibold hover:bg-[#FAD4C8] cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                Camera
              </button>
            </div>
          </div>
        ) : (
          <div
            className="relative inline-block origin-center transition-transform duration-200"
            style={{ transform: `scale(${zoom}) rotate(${rot}deg)` }}
          >
            <img
              src={imageUrl}
              alt="Uploaded document"
              className={`max-h-[480px] w-auto rounded-2xl shadow-md block select-none ${
                blurBoost ? "contrast-115 saturate-90" : ""
              }`}
            />

            {/* Animated scanning beam */}
            {isRunning && (
              <div className="absolute inset-0 rounded-2xl overflow-hidden pointer-events-none">
                <div className="scan-beam w-full h-1.5 bg-gradient-to-r from-transparent via-[#C84B31] to-transparent shadow-[0_0_20px_#C84B31]" />
                <div className="absolute inset-x-3 bottom-3 px-3.5 py-2 rounded-full bg-[#1D3557]/90 text-white text-xs font-medium backdrop-blur-md text-center">
                  {statusText || "Running on-device Glyph Core OCR…"}
                </div>
              </div>
            )}

            {/* Interactive Bounding Boxes */}
            {showBoxes && imageSize && lines.length > 0 && (
              <svg
                viewBox={`0 0 ${imageSize.w} ${imageSize.h}`}
                className="absolute inset-0 w-full h-full rounded-2xl"
              >
                {lines.map((l, idx) => {
                  const [x, y, w, h] = l.box;
                  const active = selectedIdx === idx;
                  return (
                    <rect
                      key={idx}
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      rx={4}
                      onClick={() => setSelectedIdx(active ? null : idx)}
                      className="cursor-pointer transition-all"
                      fill={active ? "rgba(200, 75, 49, 0.25)" : "rgba(29, 53, 87, 0.08)"}
                      stroke={active ? "#C84B31" : "#1D3557"}
                      strokeWidth={active ? 3 : 1.5}
                    />
                  );
                })}
              </svg>
            )}
          </div>
        )}
      </div>

      {/* Bottom Action & Line Inspector Bar */}
      {imageUrl && (
        <div className="px-4 py-2.5 bg-[#F4F0E8]/70 border-t border-[#EAE3D7] flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-[#494E57] truncate max-w-[62%]">
            {selectedIdx !== null && lines[selectedIdx] ? (
              <span className="font-ne font-medium text-[#1D3557]">
                Line {selectedIdx + 1} ({Math.round(lines[selectedIdx].confidence * 100)}%):{" "}
                {lines[selectedIdx].text}
              </span>
            ) : (
              <span>Tap any highlighted box to inspect raw OCR line</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRescan}
              disabled={isRunning}
              className="m3-spring px-3.5 py-1.5 rounded-full bg-[#D8E4F8] text-[#0D213F] text-xs font-semibold hover:bg-[#C6D8F5] disabled:opacity-50 cursor-pointer"
            >
              Re-scan
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="m3-spring px-3.5 py-1.5 rounded-full bg-[#1D3557] text-white text-xs font-semibold hover:bg-[#152843] cursor-pointer"
            >
              New Scan
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
