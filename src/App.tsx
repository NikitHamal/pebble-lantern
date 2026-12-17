import React, { useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  Building2,
  CreditCard,
  FileCheck2,
  Landmark,
  ReceiptText,
  Sparkles,
  Zap,
} from "lucide-react";
import {
  DOC_META,
  getDemoSample,
  parseDocument,
  type DocType,
  type ExtractedField,
  type ParsedDocument,
} from "./lib/docParsers";
import {
  bsToAd,
  convertNepalArea,
  neDigitsToAscii,
  nprToWords,
  snapDistrict,
  snapMunicipality,
  snapPersonName,
  transliterateDeva,
} from "./lib/nepaliGazetteer";
import { ocrClient, type LineResult } from "./lib/ocrClient";
import { ScanCanvas } from "./components/ScanCanvas";
import { FieldEditor } from "./components/FieldEditor";
import { CertificatePreview } from "./components/CertificatePreview";

const DOC_ICONS: Record<DocType, React.ReactNode> = {
  citizenship: <CreditCard className="w-4 h-4" />,
  lalpurja: <Landmark className="w-4 h-4" />,
  tax_receipt: <ReceiptText className="w-4 h-4" />,
  tax_clearance: <FileCheck2 className="w-4 h-4" />,
};

function enhanceBlurryCanvas(srcCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const outCanvas = document.createElement("canvas");
  outCanvas.width = w;
  outCanvas.height = h;
  const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true })!;
  const outCtx = outCanvas.getContext("2d", { willReadFrequently: true })!;
  const imgData = srcCtx.getImageData(0, 0, w, h);
  const src = imgData.data;

  let minL = 255;
  let maxL = 0;
  for (let i = 0; i < src.length; i += 16) {
    const l = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
  }
  const span = Math.max(40, maxL - minL);
  const stretched = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      stretched[i + c] = Math.max(0, Math.min(255, ((src[i + c] - minL) * 255) / span));
    }
    stretched[i + 3] = 255;
  }

  const out = new Uint8ClampedArray(src.length);
  const amount = 0.65;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        out[idx] = stretched[idx];
        out[idx + 1] = stretched[idx + 1];
        out[idx + 2] = stretched[idx + 2];
        out[idx + 3] = 255;
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const center = stretched[idx + c];
        const avg =
          (stretched[((y - 1) * w + x) * 4 + c] +
            stretched[((y + 1) * w + x) * 4 + c] +
            stretched[(y * w + (x - 1)) * 4 + c] +
            stretched[(y * w + (x + 1)) * 4 + c]) *
          0.25;
        out[idx + c] = Math.max(0, Math.min(255, center + (center - avg) * amount));
      }
      out[idx + 3] = 255;
    }
  }
  outCtx.putImageData(new ImageData(out, w, h), 0, 0);
  return outCanvas;
}

async function renderPdfPage(buf: ArrayBuffer, pageNum: number): Promise<{ url: string; canvas: HTMLCanvasElement; pageCount: number }> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;
  const pdf = await pdfjs.getDocument({ data: buf.slice(0) }).promise;
  const page = await pdf.getPage(Math.max(1, Math.min(pageNum, pdf.numPages)));
  const vp = page.getViewport({ scale: 2.0 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return { url: canvas.toDataURL("image/png"), canvas, pageCount: pdf.numPages };
}

export default function App() {
  const [docType, setDocType] = useState<DocType>("citizenship");
  const [mobileTab, setMobileTab] = useState<"scan" | "fields" | "certificate">("scan");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageSize, setImageSize] = useState<{ w: number; h: number } | null>(null);
  const rawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfBufRef = useRef<ArrayBuffer | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);

  const [blurBoost, setBlurBoost] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [statusText, setStatusText] = useState("Ready · Glyph Core 6M v3");
  const [cachedReady, setCachedReady] = useState(false);
  const [lines, setLines] = useState<LineResult[]>([]);
  const [parsed, setParsed] = useState<ParsedDocument>(() => getDemoSample("citizenship"));

  useEffect(() => {
    return ocrClient.subscribeCache((ok) => setCachedReady(ok));
  }, []);

  const runOcr = (canvas: HTMLCanvasElement, useBoost: boolean) => {
    setIsRunning(true);
    setLines([]);
    setStatusText("Running on-device Glyph Core 6M v3…");
    const targetCanvas = useBoost ? enhanceBlurryCanvas(canvas) : canvas;

    ocrClient.run(targetCanvas, "auto", {
      onStatus: (msg) => setStatusText(msg),
      onLine: (line) => setLines((prev) => [...prev, line]),
      onTable: () => {},
      onDone: (finalLines, _tables, _plainText, totalMs) => {
        setLines(finalLines);
        const nextParsed = parseDocument(finalLines);
        setDocType(nextParsed.docType);
        setParsed(nextParsed);
        setCachedReady(true);
        setStatusText(`Done in ${(totalMs / 1000).toFixed(2)}s · ${finalLines.length} lines`);
        setIsRunning(false);
        setMobileTab("fields");
      },
      onError: (msg) => {
        setStatusText(`OCR error: ${msg}`);
        setIsRunning(false);
      },
    });
  };

  const handleFileSelected = async (file: File) => {
    try {
      setStatusText("Preparing document…");
      if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
        const buf = await file.arrayBuffer();
        pdfBufRef.current = buf;
        const rendered = await renderPdfPage(buf, 1);
        setPageCount(rendered.pageCount);
        setCurrentPage(1);
        setImageUrl(rendered.url);
        setImageSize({ w: rendered.canvas.width, h: rendered.canvas.height });
        rawCanvasRef.current = rendered.canvas;
        runOcr(rendered.canvas, blurBoost);
        return;
      }

      pdfBufRef.current = null;
      setPageCount(1);
      setCurrentPage(1);
      const blobUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = blobUrl;
      });
      const maxSide = 2000;
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(32, Math.round(img.naturalWidth * scale));
      const h = Math.max(32, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d", { willReadFrequently: true })!.drawImage(img, 0, 0, w, h);
      setImageUrl(blobUrl);
      setImageSize({ w, h });
      rawCanvasRef.current = canvas;
      runOcr(canvas, blurBoost);
    } catch (err) {
      setStatusText(`Could not open file: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handlePageChange = async (nextPage: number) => {
    if (!pdfBufRef.current) return;
    setCurrentPage(nextPage);
    const rendered = await renderPdfPage(pdfBufRef.current, nextPage);
    setImageUrl(rendered.url);
    setImageSize({ w: rendered.canvas.width, h: rendered.canvas.height });
    rawCanvasRef.current = rendered.canvas;
    runOcr(rendered.canvas, blurBoost);
  };

  const handleDocSwitch = (nextType: DocType) => {
    setDocType(nextType);
    if (lines.length > 0) {
      setParsed(parseDocument(lines, nextType));
    } else {
      setParsed(getDemoSample(nextType));
    }
  };

  const handleFieldChange = (key: string, patch: Partial<ExtractedField>) => {
    setParsed((prev) => {
      const nextFields = prev.fields.map((f) => (f.key === key ? { ...f, ...patch } : f));
      return {
        ...prev,
        fields: nextFields,
        snappedCount: nextFields.filter((f) => f.snapped).length,
      };
    });
  };

  const handleAssignLineToField = (key: string, val: string) => {
    const patch: Partial<ExtractedField> = { nepali: val, rawOcr: val };
    if (key === "district" || key === "birthDistrict") {
      const s = snapDistrict(val);
      patch.nepali = s.nepali;
      patch.english = s.english;
      patch.snapped = s.snapped;
      patch.badge = s.meta;
    } else if (key === "municipality") {
      const s = snapMunicipality(val);
      patch.nepali = s.nepali;
      patch.english = s.english;
      patch.snapped = s.snapped;
    } else if (["fullName", "fatherName", "motherName", "spouseName", "ownerName", "taxpayerName", "applicantName"].includes(key)) {
      const s = snapPersonName(val);
      patch.nepali = s.nepali;
      patch.english = s.english;
      patch.snapped = s.snapped;
    } else if (["dateOfBirth", "issueDate", "paymentDate"].includes(key)) {
      const ad = bsToAd(val);
      patch.english = ad ? `${neDigitsToAscii(val)} B.S. (${ad})` : neDigitsToAscii(val);
      patch.badge = ad ? "B.S. → A.D." : undefined;
    } else if (key === "area") {
      const conv = convertNepalArea(val);
      patch.english = conv ? `${neDigitsToAscii(val)} (${conv})` : neDigitsToAscii(val);
      patch.badge = conv ? "Area Converted" : undefined;
    } else if (key === "totalPaid") {
      patch.english = `NPR ${neDigitsToAscii(val)}`;
      const w = nprToWords(val);
      if (w) handleFieldChange("amountWords", { english: w, badge: "Auto-Words" });
    } else {
      patch.english = transliterateDeva(val);
    }
    handleFieldChange(key, patch);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF8F4] text-[#1A1C1E]">
      <header className="no-print sticky top-0 z-30 bg-[#FAF8F4]/90 backdrop-blur-xl border-b border-[#E6DFD3]">
        <div className="max-w-[1680px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-[16px] bg-[#1D3557] text-white flex items-center justify-center shadow-sm">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-bold tracking-tight text-[#1D3557]">
                  Pebble Lantern
                </h1>
                <span className="px-2 py-0.5 rounded-full bg-[#FDE4DC] text-[#9A2E17] text-[10px] font-bold uppercase tracking-wider">
                  Studio v3
                </span>
              </div>
              <p className="text-[11px] text-[#666A73] hidden sm:block">
                Official Nepali → English Document Translation · 100% On-Device Glyph Core
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 p-1 rounded-full bg-[#ECE7DC] overflow-x-auto max-w-full">
            {(["citizenship", "lalpurja", "tax_receipt", "tax_clearance"] as DocType[]).map((dt) => {
              const active = docType === dt;
              return (
                <button
                  key={dt}
                  type="button"
                  onClick={() => handleDocSwitch(dt)}
                  className={`m3-spring inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-[#1D3557] text-white shadow-sm"
                      : "text-[#494E57] hover:bg-white/70"
                  }`}
                >
                  {DOC_ICONS[dt]}
                  <span>{DOC_META[dt].short}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setImageUrl(null);
                setLines([]);
                setPageCount(1);
                setCurrentPage(1);
                setParsed(getDemoSample(docType));
                setMobileTab("fields");
              }}
              className="m3-spring inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#D8E4F8] text-[#0D213F] text-xs font-semibold hover:bg-[#C6D8F5] cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Demo Sample</span>
            </button>
            <div className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white border border-[#E2DACD] text-[11px] font-medium text-[#353942]">
              {cachedReady ? (
                <BadgeCheck className="w-3.5 h-3.5 text-[#177245]" />
              ) : (
                <Zap className="w-3.5 h-3.5 text-[#C84B31]" />
              )}
              <span className="max-w-[200px] truncate">{statusText}</span>
            </div>
          </div>
        </div>

        <div className="lg:hidden px-4 pb-2.5 flex items-center gap-2">
          {(
            [
              ["scan", "1. Scan"],
              ["fields", `2. Verify (${parsed.fields.length})`],
              ["certificate", "3. Certificate"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMobileTab(id)}
              className={`m3-spring flex-1 py-2 rounded-full text-xs font-semibold cursor-pointer ${
                mobileTab === id
                  ? "bg-[#C84B31] text-white shadow-sm"
                  : "bg-[#ECE7DC] text-[#494E57]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className="no-print max-w-[1680px] w-full mx-auto px-4 sm:px-6 pt-4 pb-1">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-[22px] bg-[#F4F0E8] border border-[#E6DFD3]">
          <div className="flex items-center gap-2.5">
            <span className="px-2.5 py-1 rounded-full bg-white text-[#1D3557] text-xs font-bold shadow-2xs">
              {DOC_META[docType].title}
            </span>
            <span className="font-ne text-xs font-medium text-[#5A5F69]">
              {DOC_META[docType].titleNe}
            </span>
          </div>
          <span className="text-[11px] text-[#666A73]">{DOC_META[docType].subtitle}</span>
        </div>
      </div>

      <main className="flex-1 max-w-[1680px] w-full mx-auto p-4 sm:px-6 pb-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:h-[calc(100vh-158px)]">
          <section
            className={`no-print lg:col-span-4 h-full min-h-[420px] ${
              mobileTab === "scan" ? "block" : "hidden lg:block"
            }`}
          >
            <ScanCanvas
              imageUrl={imageUrl}
              imageSize={imageSize}
              lines={lines}
              fields={parsed.fields}
              pageCount={pageCount}
              currentPage={currentPage}
              isRunning={isRunning}
              statusText={statusText}
              blurBoost={blurBoost}
              onToggleBlurBoost={() => setBlurBoost((v) => !v)}
              onFileSelected={handleFileSelected}
              onPageChange={handlePageChange}
              onAssignLineToField={handleAssignLineToField}
              onRescan={() => {
                if (rawCanvasRef.current) runOcr(rawCanvasRef.current, blurBoost);
              }}
            />
          </section>

          <section
            className={`no-print lg:col-span-4 h-full min-h-[420px] ${
              mobileTab === "fields" ? "block" : "hidden lg:block"
            }`}
          >
            <FieldEditor
              fields={parsed.fields}
              snappedCount={parsed.snappedCount}
              avgConfidence={parsed.avgConfidence}
              onChangeField={handleFieldChange}
            />
          </section>

          <section
            className={`lg:col-span-4 h-full min-h-[420px] ${
              mobileTab === "certificate" ? "block" : "hidden lg:block"
            }`}
          >
            <CertificatePreview docType={docType} fields={parsed.fields} />
          </section>
        </div>
      </main>
    </div>
  );
}
