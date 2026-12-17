import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  Cpu,
  FileBadge2,
  FileCheck2,
  FileSpreadsheet,
  FolderOpen,
  Landmark,
  Layers,
  Loader2,
  Plus,
  Receipt,
  ScanLine,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import {
  DOC_META,
  parseDocument,
  type DocType,
  type ExtractedField,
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

type WorkspaceView = "home" | "scan" | "review" | "studio";

interface PacketDoc {
  id: string;
  name: string;
  file: File;
  imageUrl: string | null;
  imageSize: { w: number; h: number } | null;
  pageCount: number;
  currentPage: number;
  docType: DocType;
  fields: ExtractedField[];
  snappedCount: number;
  avgConfidence: number;
  lines: LineResult[];
  status: "queued" | "scanning" | "ready" | "error";
  statusText: string;
}

const DOC_TYPES: DocType[] = ["citizenship", "lalpurja", "tax_receipt", "tax_clearance"];

const DOC_ICONS: Record<DocType, React.ReactNode> = {
  citizenship: <FileBadge2 className="w-5 h-5" />,
  lalpurja: <Landmark className="w-5 h-5" />,
  tax_receipt: <Receipt className="w-5 h-5" />,
  tax_clearance: <FileCheck2 className="w-5 h-5" />,
};

const DOC_TONES: Record<DocType, { bg: string; iconBg: string; text: string }> = {
  citizenship: { bg: "bg-[#EEF3FC]", iconBg: "bg-[#D6E3FF] text-[#071E3F]", text: "text-[#1B365D]" },
  lalpurja: { bg: "bg-[#FDF1EC]", iconBg: "bg-[#FFDAD1] text-[#3B0902]", text: "text-[#9A331C]" },
  tax_receipt: { bg: "bg-[#EDF8F2]", iconBg: "bg-[#D1F4E0] text-[#0B5330]", text: "text-[#146C43]" },
  tax_clearance: { bg: "bg-[#F4F1FA]", iconBg: "bg-[#E5DCFA] text-[#29175A]", text: "text-[#462F8A]" },
};

async function preprocessImageToBlob(
  file: File,
  blurBoost: boolean,
  pageNumber = 1
): Promise<{ canvas: HTMLCanvasElement; url: string; w: number; h: number; pageCount: number }> {
  let sourceCanvas: HTMLCanvasElement | null = null;
  let pageCount = 1;

  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();
    const buf = await file.arrayBuffer();
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    pageCount = pdf.numPages;
    const clampedPage = Math.max(1, Math.min(pageNumber, pageCount));
    const page = await pdf.getPage(clampedPage);
    const vp = page.getViewport({ scale: 2.2 });
    sourceCanvas = document.createElement("canvas");
    sourceCanvas.width = vp.width;
    sourceCanvas.height = vp.height;
    const ctx = sourceCanvas.getContext("2d")!;
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
  } else {
    const bmp = await createImageBitmap(file);
    const maxDim = 2200;
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    sourceCanvas = document.createElement("canvas");
    sourceCanvas.width = Math.round(bmp.width * scale);
    sourceCanvas.height = Math.round(bmp.height * scale);
    const ctx = sourceCanvas.getContext("2d")!;
    ctx.drawImage(bmp, 0, 0, sourceCanvas.width, sourceCanvas.height);
    bmp.close();
  }

  if (blurBoost) {
    const ctx = sourceCanvas.getContext("2d")!;
    const imgData = ctx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        let v = (d[i + c] - 128) * 1.32 + 132;
        d[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const url = sourceCanvas!.toDataURL("image/jpeg", 0.92);
  return { canvas: sourceCanvas!, url, w: sourceCanvas.width, h: sourceCanvas.height, pageCount };
}

function buildFieldPatch(f: ExtractedField, rawText: string): Partial<ExtractedField> {
  const val = rawText.trim();
  const patch: Partial<ExtractedField> = { nepali: val, rawOcr: val, snapped: false };
  if (f.key === "district" || f.key === "birthDistrict") {
    const s = snapDistrict(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english;
    patch.snapped = s.snapped;
    patch.badge = s.meta;
  } else if (f.key === "municipality" || f.key === "birthMunicipality") {
    const s = snapMunicipality(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english;
    patch.snapped = s.snapped;
  } else if (
    ["fullName", "fatherName", "motherName", "spouseName", "issuingOfficer", "ownerName", "taxpayerName", "applicantName"].includes(f.key)
  ) {
    const s = snapPersonName(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english;
    patch.snapped = s.snapped;
  } else if (["dateOfBirth", "issueDate", "paymentDate"].includes(f.key)) {
    const ad = bsToAd(val);
    patch.english = ad ? `${neDigitsToAscii(val)} B.S. (${ad})` : neDigitsToAscii(val);
    patch.badge = ad ? "B.S. → A.D." : undefined;
  } else if (f.key === "area") {
    const conv = convertNepalArea(val);
    patch.english = conv ? `${neDigitsToAscii(val)} (${conv})` : neDigitsToAscii(val);
    patch.badge = conv ? "Area Converted" : undefined;
  } else if (f.key === "totalPaid") {
    patch.english = val ? `NPR ${neDigitsToAscii(val)}` : "";
  } else if (
    ["citizenshipNo", "fatherCitizenshipNo", "wardNo", "birthWardNo", "sheetNo", "kittaNo", "receiptNo", "fiscalYear", "refNo", "dispatchNo", "panNo"].includes(f.key)
  ) {
    patch.english = neDigitsToAscii(val);
  } else {
    patch.english = transliterateDeva(val);
  }
  return patch;
}

export default function App() {
  const [view, setView] = useState<WorkspaceView>("home");
  const [packet, setPacket] = useState<PacketDoc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [defaultDocType, setDefaultDocType] = useState<DocType>("citizenship");
  const [blurBoost, setBlurBoost] = useState(true);
  const [modelState, setModelState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [modelStatusMsg, setModelStatusMsg] = useState("On-device ONNX engine");
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeDoc = packet.find((d) => d.id === activeId) || packet[0] || null;

  // Fallback empty parsed doc when no file is uploaded yet
  const fallbackParsed = parseDocument([], defaultDocType);
  const activeDocType = activeDoc?.docType ?? defaultDocType;
  const activeFields = activeDoc?.fields ?? fallbackParsed.fields;

  // Pre-warm on-device ONNX OCR engine & subscribe to cache status
  useEffect(() => {
    setModelState("ready");
    setModelStatusMsg("On-Device Ready");
    return ocrClient.subscribeCache((cached) => {
      setModelState("ready");
      setModelStatusMsg(cached ? "Offline Cached" : "On-Device Ready");
    });
  }, []);

  const updateDoc = useCallback((id: string, updater: (doc: PacketDoc) => PacketDoc) => {
    setPacket((prev) => prev.map((d) => (d.id === id ? updater(d) : d)));
  }, []);

  const runOcrForDoc = useCallback(
    async (docId: string, file: File, boost: boolean, pageNum = 1, forcedType?: DocType) => {
      updateDoc(docId, (d) => ({
        ...d,
        status: "scanning",
        statusText: pageNum > 1 ? `Rendering PDF page ${pageNum}…` : "Preparing scan…",
      }));
      try {
        const { canvas, url, w, h, pageCount } = await preprocessImageToBlob(file, boost, pageNum);
        updateDoc(docId, (d) => ({
          ...d,
          imageUrl: url,
          imageSize: { w, h },
          pageCount,
          currentPage: Math.min(pageNum, pageCount),
          lines: [],
          statusText: "Running on-device Nepali OCR…",
        }));

        await new Promise<void>((resolve, reject) => {
          const streamed: LineResult[] = [];
          ocrClient.run(canvas, "auto", {
            onStatus: (text) => {
              updateDoc(docId, (d) => ({ ...d, statusText: text }));
            },
            onLine: (line) => {
              streamed.push(line);
              updateDoc(docId, (d) => ({ ...d, lines: [...streamed] }));
            },
            onTable: () => {},
            onDone: (finalLines, _tables, _plainText, totalMs) => {
              const parsed = parseDocument(finalLines, forcedType);
              updateDoc(docId, (d) => ({
                ...d,
                lines: finalLines,
                docType: parsed.docType,
                fields: parsed.fields,
                snappedCount: parsed.snappedCount,
                avgConfidence: parsed.avgConfidence,
                status: "ready",
                statusText: `${finalLines.length} lines · ${(totalMs / 1000).toFixed(1)}s`,
              }));
              setModelState("ready");
              resolve();
            },
            onError: (message) => reject(new Error(message)),
          });
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        updateDoc(docId, (d) => ({
          ...d,
          status: "error",
          statusText: `OCR error: ${msg}`,
        }));
      }
    },
    [updateDoc]
  );

  const handleFilesAdded = useCallback(
    async (fileList: FileList | File[], presetType?: DocType) => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith("image/") || f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
      );
      if (!files.length) return;

      const newDocs: PacketDoc[] = files.map((file) => {
        const dt = presetType || defaultDocType;
        const empty = parseDocument([], dt);
        return {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          file,
          imageUrl: null,
          imageSize: null,
          pageCount: 1,
          currentPage: 1,
          docType: dt,
          fields: empty.fields,
          snappedCount: 0,
          avgConfidence: 0,
          lines: [],
          status: "queued",
          statusText: "Queued for OCR…",
        };
      });

      setPacket((prev) => [...newDocs, ...prev]);
      setActiveId(newDocs[0].id);
      setView("scan");

      for (const nd of newDocs) {
        await runOcrForDoc(nd.id, nd.file, blurBoost, 1, presetType);
      }
    },
    [blurBoost, defaultDocType, runOcrForDoc]
  );

  const handleSwitchDocType = (newType: DocType) => {
    setDefaultDocType(newType);
    if (activeDoc) {
      const parsed = parseDocument(activeDoc.lines, newType);
      updateDoc(activeDoc.id, (d) => ({
        ...d,
        docType: newType,
        fields: parsed.fields,
        snappedCount: parsed.snappedCount,
      }));
    }
  };

  const handleChangeField = (key: string, patch: Partial<ExtractedField>) => {
    if (!activeDoc) return;
    updateDoc(activeDoc.id, (d) => ({
      ...d,
      fields: d.fields.map((f) => (f.key === key ? { ...f, ...patch } : f)),
    }));
  };

  const handleAssignLineToField = (fieldKey: string, text: string) => {
    if (!activeDoc) return;
    updateDoc(activeDoc.id, (d) => {
      const target = d.fields.find((f) => f.key === fieldKey);
      if (!target) return d;
      const patch = buildFieldPatch(target, text);
      let nextFields = d.fields.map((f) => (f.key === fieldKey ? { ...f, ...patch } : f));
      if (fieldKey === "totalPaid") {
        const words = nprToWords(text);
        if (words) {
          nextFields = nextFields.map((f) =>
            f.key === "amountWords" ? { ...f, english: words, badge: "Auto-Words" } : f
          );
        }
      }
      return {
        ...d,
        fields: nextFields,
        snappedCount: nextFields.filter((f) => f.snapped).length,
      };
    });
  };

  const handleRemoveDoc = (id: string) => {
    setPacket((prev) => {
      const next = prev.filter((d) => d.id !== id);
      if (activeId === id) setActiveId(next[0]?.id ?? null);
      return next;
    });
  };

  const navItems: { id: WorkspaceView; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: "home", label: "Queue", icon: <FolderOpen className="w-5 h-5" />, badge: packet.length || undefined },
    { id: "scan", label: "Inspect", icon: <ScanLine className="w-5 h-5" /> },
    { id: "review", label: "Fields", icon: <SlidersHorizontal className="w-5 h-5" /> },
    { id: "studio", label: "Studio", icon: <FileSpreadsheet className="w-5 h-5" /> },
  ];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#FCF9F4] text-[#191C20]">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) handleFilesAdded(e.target.files);
          e.target.value = "";
        }}
      />

      {/* DESKTOP MATERIAL 3 EXPRESSIVE NAVIGATION RAIL */}
      <aside className="no-print hidden lg:flex lg:flex-col lg:items-center lg:w-[92px] lg:shrink-0 bg-[#F6F2EA] border-r border-[#E7E0D4] py-5 px-2.5 justify-between sticky top-0 h-screen z-30">
        <div className="flex flex-col items-center gap-6 w-full">
          {/* Brand Emblem */}
          <button
            type="button"
            onClick={() => setView("home")}
            className="m3-spring h-12 w-12 rounded-[18px] bg-[#1B365D] text-white flex items-center justify-center shadow-sm cursor-pointer"
            title="Pebble Lantern"
          >
            <Layers className="w-6 h-6" />
          </button>

          {/* Expressive FAB */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="m3-spring h-14 w-14 rounded-[20px] bg-[#FFDAD1] text-[#3B0902] hover:bg-[#FFC7B8] shadow-sm flex items-center justify-center cursor-pointer"
            title="Upload scan or PDF packet"
          >
            <Plus className="w-6 h-6 stroke-[2.5]" />
          </button>

          {/* Nav Destinations */}
          <nav className="flex flex-col items-center gap-3 w-full pt-1">
            {navItems.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className="group flex flex-col items-center gap-1 w-full cursor-pointer"
                >
                  <span
                    className={`m3-spring relative flex items-center justify-center w-14 h-8 rounded-full ${
                      active
                        ? "bg-[#D6E3FF] text-[#071E3F]"
                        : "text-[#515D76] group-hover:bg-[#EAE3D7]"
                    }`}
                  >
                    {item.icon}
                    {item.badge ? (
                      <span className="absolute -top-1 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#C4492D] text-white text-[10px] font-bold flex items-center justify-center">
                        {item.badge}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={`text-[11px] font-semibold tracking-tight ${
                      active ? "text-[#1B365D]" : "text-[#636976]"
                    }`}
                  >
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Engine Status Indicator */}
        <div
          title={modelStatusMsg}
          className={`h-10 w-10 rounded-full flex items-center justify-center border ${
            modelState === "ready"
              ? "bg-[#D1F4E0] border-[#B4E8CB] text-[#146C43]"
              : modelState === "loading"
              ? "bg-[#D6E3FF] border-[#BDD3FF] text-[#1B365D]"
              : "bg-[#FFDAD1] border-[#F8BFB2] text-[#9A331C]"
          }`}
        >
          {modelState === "loading" ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Cpu className="w-4 h-4" />
          )}
        </div>
      </aside>

      {/* MAIN WORKSPACE COLUMN */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* TOP CONTEXTUAL APP BAR */}
        <header className="no-print sticky top-0 z-20 bg-[#FCF9F4]/90 backdrop-blur-md border-b border-[#EAE3D7] px-4 sm:px-7 py-3.5">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="lg:hidden h-9 w-9 rounded-[14px] bg-[#1B365D] text-white flex items-center justify-center shrink-0">
                <Layers className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="text-base sm:text-lg font-bold tracking-tight text-[#1B365D] truncate">
                    {activeDoc ? activeDoc.name : "Pebble Lantern"}
                  </h1>
                  {activeDoc && (
                    <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#D6E3FF] text-[#071E3F] text-[11px] font-semibold shrink-0">
                      {DOC_META[activeDocType].short}
                    </span>
                  )}
                </div>
                <p className="text-[11px] sm:text-xs text-[#646A76] truncate">
                  {activeDoc ? activeDoc.statusText : "Official Nepali → English Document Translation Studio"}
                </p>
              </div>
            </div>

            {/* Contextual Right Controls */}
            <div className="flex items-center gap-2 shrink-0">
              {/* Document Type Selector Pill (visible on Inspect / Fields / Studio) */}
              {view !== "home" && (
                <div className="hidden md:flex items-center gap-1 p-1 rounded-full bg-[#EFEAE0]">
                  {DOC_TYPES.map((dt) => {
                    const active = activeDocType === dt;
                    return (
                      <button
                        key={dt}
                        type="button"
                        onClick={() => handleSwitchDocType(dt)}
                        className={`m3-spring px-3 py-1 rounded-full text-xs font-semibold cursor-pointer ${
                          active
                            ? "bg-[#1B365D] text-white shadow-xs"
                            : "text-[#4D5462] hover:bg-[#E4DDD0]"
                        }`}
                      >
                        {DOC_META[dt].short}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Engine pill */}
              <div
                className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border ${
                  modelState === "ready"
                    ? "bg-[#D1F4E0]/80 border-[#B4E8CB] text-[#0B5330]"
                    : modelState === "loading"
                    ? "bg-[#D6E3FF]/80 border-[#BDD3FF] text-[#071E3F]"
                    : "bg-[#FFDAD1]/80 border-[#F8BFB2] text-[#3B0902]"
                }`}
              >
                {modelState === "loading" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <BadgeCheck className="w-3.5 h-3.5" />
                )}
                <span>{modelState === "ready" ? "On-Device Ready" : modelStatusMsg}</span>
              </div>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="m3-spring inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#1B365D] text-white text-xs sm:text-sm font-semibold hover:bg-[#142847] shadow-xs cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span className="hidden sm:inline">Add Scan / PDF</span>
                <span className="sm:hidden">Scan</span>
              </button>
            </div>
          </div>

          {/* Mobile Document-Type Strip on non-home views */}
          {view !== "home" && (
            <div className="md:hidden flex items-center gap-1.5 overflow-x-auto pt-2.5 pb-0.5">
              {DOC_TYPES.map((dt) => {
                const active = activeDocType === dt;
                return (
                  <button
                    key={dt}
                    type="button"
                    onClick={() => handleSwitchDocType(dt)}
                    className={`m3-spring shrink-0 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer ${
                      active
                        ? "bg-[#1B365D] text-white"
                        : "bg-[#EFEAE0] text-[#4D5462]"
                    }`}
                  >
                    {DOC_META[dt].short}
                  </button>
                );
              })}
            </div>
          )}
        </header>

        {/* WORKSPACE CONTENT AREA */}
        <main className="flex-1 px-4 sm:px-7 py-6 pb-28 lg:pb-8">
          {/* VIEW 1: QUEUE & DASHBOARD (HOME) */}
          {view === "home" && (
            <div className="max-w-6xl mx-auto space-y-8">
              {/* Expressive Hero & Batch Dropzone */}
              <section
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  if (e.dataTransfer.files?.length) handleFilesAdded(e.dataTransfer.files);
                }}
                className={`m3-spring rounded-[36px] p-6 sm:p-10 border-2 transition-all ${
                  dragActive
                    ? "bg-[#EEF3FC] border-[#1B365D] border-dashed scale-[1.01]"
                    : "bg-[#F6F2EA] border-[#E7E0D4]"
                }`}
              >
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                  <div className="lg:col-span-7 space-y-4">
                    <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-[#E4DDD0] text-xs font-semibold text-[#1B365D]">
                      <Sparkles className="w-3.5 h-3.5 text-[#C4492D]" />
                      <span>100% On-Device Private OCR · Nepali Gazetteer Auto-Snap</span>
                    </div>
                    <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#1B365D] leading-[1.15]">
                      Turn Nepali official scans into notarized English certificates.
                    </h2>
                    <p className="text-sm sm:text-base text-[#565D6B] max-w-xl leading-relaxed">
                      Upload a single phone photo or an entire multi-page PDF packet. Everything runs privately inside your browser with automatic 77-District, Municipality, Caste, and B.S. → A.D. verification.
                    </p>
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="m3-spring inline-flex items-center gap-2 px-6 py-3.5 rounded-full bg-[#1B365D] text-white text-sm font-semibold hover:bg-[#142847] shadow-md cursor-pointer"
                      >
                        <Upload className="w-4 h-4" />
                        <span>Upload Scans or PDF Packet</span>
                      </button>
                      {activeDoc && (
                        <button
                          type="button"
                          onClick={() => setView("review")}
                          className="m3-spring inline-flex items-center gap-2 px-5 py-3.5 rounded-full bg-[#D6E3FF] text-[#071E3F] text-sm font-semibold hover:bg-[#C3D7FF] cursor-pointer"
                        >
                          <span>Resume Active Doc</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Interactive Drop Target Card */}
                  <div className="lg:col-span-5">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="m3-spring w-full rounded-[28px] bg-white border-2 border-dashed border-[#CFC6B8] hover:border-[#1B365D] p-7 text-center space-y-3 cursor-pointer shadow-xs"
                    >
                      <div className="mx-auto h-14 w-14 rounded-[20px] bg-[#FFDAD1] text-[#3B0902] flex items-center justify-center">
                        <ScanLine className="w-7 h-7" />
                      </div>
                      <div className="text-base font-bold text-[#1B365D]">
                        Drop JPG, PNG, or Multi-Page PDF
                      </div>
                      <p className="text-xs text-[#6B717E] leading-relaxed">
                        Supports batch client packets · Works offline once loaded · Zero data leaves your device
                      </p>
                    </button>
                  </div>
                </div>
              </section>

              {/* Active Client Packet Queue */}
              {packet.length > 0 && (
                <section className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-bold text-[#1B365D]">
                      Client Packet Queue ({packet.length})
                    </h3>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs font-semibold text-[#1B365D] hover:underline cursor-pointer"
                    >
                      + Add another document
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {packet.map((doc) => {
                      const isSelected = doc.id === activeDoc?.id;
                      const filled = doc.fields.filter((f) => f.english.trim()).length;
                      return (
                        <div
                          key={doc.id}
                          onClick={() => {
                            setActiveId(doc.id);
                            setView("review");
                          }}
                          className={`m3-spring rounded-[28px] bg-white p-5 border cursor-pointer flex flex-col justify-between gap-4 ${
                            isSelected
                              ? "border-[#1B365D] ring-2 ring-[#1B365D]/15 shadow-md"
                              : "border-[#E7E0D4] hover:border-[#C5BBA9]"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className={`h-11 w-11 rounded-[16px] flex items-center justify-center shrink-0 ${DOC_TONES[doc.docType].iconBg}`}>
                                {DOC_ICONS[doc.docType]}
                              </div>
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-[#1B365D] truncate">{doc.name}</div>
                                <div className="text-xs text-[#666C79]">
                                  {DOC_META[doc.docType].short}
                                  {doc.pageCount > 1 ? ` · ${doc.pageCount} pages` : ""}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveDoc(doc.id);
                              }}
                              className="p-1.5 rounded-full text-[#8C919D] hover:bg-[#FFDAD1] hover:text-[#3B0902] cursor-pointer"
                              title="Remove from packet"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="flex items-center justify-between text-xs">
                            <span className="inline-flex items-center gap-1.5 font-medium text-[#4F5664]">
                              {doc.status === "scanning" ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1B365D]" />
                                  <span>{doc.statusText}</span>
                                </>
                              ) : doc.status === "ready" ? (
                                <>
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[#146C43]" />
                                  <span>{filled}/{doc.fields.length} fields · {doc.avgConfidence}%</span>
                                </>
                              ) : (
                                <span>{doc.statusText}</span>
                              )}
                            </span>
                            <span className="font-semibold text-[#1B365D]">Open →</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* 4 Official Document Templates Grid */}
              <section className="space-y-4">
                <div>
                  <h3 className="text-lg font-bold text-[#1B365D]">Supported Official Nepali Documents</h3>
                  <p className="text-xs sm:text-sm text-[#646A76]">
                    Select a document type to start scanning or jump straight into manual entry &amp; notarized export.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {DOC_TYPES.map((dt) => {
                    const meta = DOC_META[dt];
                    const tone = DOC_TONES[dt];
                    return (
                      <div
                        key={dt}
                        onClick={() => {
                          setDefaultDocType(dt);
                          fileInputRef.current?.click();
                        }}
                        className={`m3-spring rounded-[28px] ${tone.bg} border border-[#E7E0D4] p-6 cursor-pointer hover:shadow-md flex items-start gap-4`}
                      >
                        <div className={`h-12 w-12 rounded-[18px] ${tone.iconBg} flex items-center justify-center shrink-0`}>
                          {DOC_ICONS[dt]}
                        </div>
                        <div className="space-y-1.5 min-w-0">
                          <div className={`text-base font-bold ${tone.text}`}>{meta.title}</div>
                          <div className="font-ne text-xs text-[#5B6270]">{meta.titleNe}</div>
                          <p className="text-xs text-[#555C6A] leading-relaxed pt-1">{meta.subtitle}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {/* VIEW 2: FULL-VIEWPORT SCAN INSPECTOR */}
          {view === "scan" && (
            <div className="max-w-6xl mx-auto space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-[#1B365D]">
                    Scan &amp; OCR Inspector
                  </h2>
                  <p className="text-xs sm:text-sm text-[#646A76]">
                    Tap any detected Nepali line on the scan to inspect confidence or assign it directly to a field.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setView("review")}
                  className="m3-spring inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#1B365D] text-white text-xs sm:text-sm font-semibold hover:bg-[#142847] cursor-pointer"
                >
                  <span>Review Extracted Fields</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>

              <div className="min-h-[68vh]">
                <ScanCanvas
                  imageUrl={activeDoc?.imageUrl ?? null}
                  imageSize={activeDoc?.imageSize ?? null}
                  lines={activeDoc?.lines ?? []}
                  fields={activeFields}
                  pageCount={activeDoc?.pageCount ?? 1}
                  currentPage={activeDoc?.currentPage ?? 1}
                  isRunning={activeDoc?.status === "scanning"}
                  statusText={activeDoc?.statusText ?? "Upload a scan or PDF to start"}
                  blurBoost={blurBoost}
                  onToggleBlurBoost={() => {
                    const next = !blurBoost;
                    setBlurBoost(next);
                    if (activeDoc) {
                      runOcrForDoc(activeDoc.id, activeDoc.file, next, activeDoc.currentPage, activeDoc.docType);
                    }
                  }}
                  onFileSelected={(file) => handleFilesAdded([file])}
                  onPageChange={(p) => {
                    if (activeDoc) {
                      runOcrForDoc(activeDoc.id, activeDoc.file, blurBoost, p, activeDoc.docType);
                    }
                  }}
                  onAssignLineToField={handleAssignLineToField}
                  onRescan={() => {
                    if (activeDoc) {
                      runOcrForDoc(activeDoc.id, activeDoc.file, blurBoost, activeDoc.currentPage, activeDoc.docType);
                    }
                  }}
                />
              </div>
            </div>
          )}

          {/* VIEW 3: SPACIOUS STRUCTURED FIELD REVIEW */}
          {view === "review" && (
            <FieldEditor
              fields={activeFields}
              snappedCount={activeDoc?.snappedCount ?? 0}
              avgConfidence={activeDoc?.avgConfidence ?? 0}
              onChangeField={handleChangeField}
              onOpenStudio={() => setView("studio")}
            />
          )}

          {/* VIEW 4: FULL-SCREEN NOTARIZED A4 STUDIO */}
          {view === "studio" && (
            <div className="max-w-4xl mx-auto">
              <CertificatePreview docType={activeDocType} fields={activeFields} />
            </div>
          )}
        </main>
      </div>

      {/* MOBILE MATERIAL 3 EXPRESSIVE FLOATING ACTION BUTTON */}
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        className="no-print lg:hidden fixed right-4 bottom-24 z-40 m3-spring h-14 px-5 rounded-[20px] bg-[#FFDAD1] text-[#3B0902] shadow-lg flex items-center gap-2 font-semibold text-sm cursor-pointer"
      >
        <Plus className="w-5 h-5 stroke-[2.5]" />
        <span>Scan</span>
      </button>

      {/* MOBILE MATERIAL 3 EXPRESSIVE BOTTOM NAVIGATION BAR */}
      <nav className="no-print lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#F6F2EA]/95 backdrop-blur-md border-t border-[#E7E0D4] px-2 py-2 grid grid-cols-4">
        {navItems.map((item) => {
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              className="flex flex-col items-center gap-1 py-1 cursor-pointer"
            >
              <span
                className={`m3-spring relative flex items-center justify-center w-14 h-8 rounded-full ${
                  active ? "bg-[#D6E3FF] text-[#071E3F]" : "text-[#515D76]"
                }`}
              >
                {item.icon}
                {item.badge ? (
                  <span className="absolute -top-1 right-0 min-w-[16px] h-[16px] px-1 rounded-full bg-[#C4492D] text-white text-[9px] font-bold flex items-center justify-center">
                    {item.badge}
                  </span>
                ) : null}
              </span>
              <span className={`text-[11px] font-semibold ${active ? "text-[#1B365D]" : "text-[#636976]"}`}>
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
