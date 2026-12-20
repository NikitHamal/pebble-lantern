import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, FileText, Languages, Plus, Trash2 } from "lucide-react";
import {
  buildMarkdown,
  DOC_META,
  parseDocument,
  type DocType,
  type ExtractedField,
} from "./lib/docParsers";
import { applyFieldNormalization } from "./lib/fieldNormalizer";
import {
  collectEntitiesFromFields,
  createHttpTranslationProvider,
  defaultOfflineTranslator,
  translateTextWithProtection,
  type TranslationProvider,
} from "./lib/translator";
import { ocrClient, type LineResult, type TableResult } from "./lib/ocrClient";
import { ScanCanvas } from "./components/ScanCanvas";
import { FieldEditor } from "./components/FieldEditor";
import { CertificatePreview } from "./components/CertificatePreview";

type OutputTab = "fields" | "text" | "markdown" | "json" | "certificate";

interface PageCache {
  imageUrl: string;
  imageSize: { w: number; h: number };
  lines: LineResult[];
  tables: TableResult[];
  plainText: string;
  docType: DocType;
  fields: ExtractedField[];
  snappedCount: number;
  avgConfidence: number;
  elapsedMs: number;
}

interface PacketDoc {
  id: string;
  name: string;
  file: File;
  pageCount: number;
  currentPage: number;
  pages: Record<number, PageCache>;
  scanningPage: number | null;
  statusText: string;
  liveLines: LineResult[];
  liveTables: TableResult[];
  liveImageUrl: string | null;
  liveImageSize: { w: number; h: number } | null;
}

const DOC_TYPES: DocType[] = ["citizenship", "lalpurja", "tax_receipt", "tax_clearance"];

async function renderPageToCanvas(
  file: File,
  pageNumber = 1
): Promise<{ canvas: HTMLCanvasElement; url: string; w: number; h: number; pageCount: number }> {
  let sourceCanvas: HTMLCanvasElement;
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
    await page.render({ canvasContext: sourceCanvas.getContext("2d")!, viewport: vp }).promise;
  } else {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
    sourceCanvas = document.createElement("canvas");
    sourceCanvas.width = Math.round(bmp.width * scale);
    sourceCanvas.height = Math.round(bmp.height * scale);
    sourceCanvas.getContext("2d")!.drawImage(bmp, 0, 0, sourceCanvas.width, sourceCanvas.height);
    bmp.close();
  }

  const url = sourceCanvas.toDataURL("image/jpeg", 0.9);
  return { canvas: sourceCanvas, url, w: sourceCanvas.width, h: sourceCanvas.height, pageCount };
}

export default function App() {
  const [packet, setPacket] = useState<PacketDoc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<OutputTab>("fields");
  const [defaultDocType, setDefaultDocType] = useState<DocType>("citizenship");
  const [blurBoost, setBlurBoost] = useState(true);
  const [copiedCode, setCopiedCode] = useState(false);

  // Optional external translator configuration (disabled by default -> 100% offline, zero PII leaves browser).
  const [showTranslatorConfig, setShowTranslatorConfig] = useState(false);
  const [externalEnabled, setExternalEnabled] = useState(false);
  const [externalEndpoint, setExternalEndpoint] = useState("");
  const [externalApiKey, setExternalApiKey] = useState("");
  const [translatedText, setTranslatedText] = useState("");
  const [translationStatus, setTranslationStatus] = useState<{
    providerId: string;
    usedFallback: boolean;
    error?: string;
    loading: boolean;
  }>({ providerId: defaultOfflineTranslator.id, usedFallback: false, loading: false });
  const [textViewMode, setTextViewMode] = useState<"translated" | "raw">("translated");

  const activeProvider: TranslationProvider = useMemo(() => {
    if (externalEnabled && externalEndpoint.trim()) {
      return createHttpTranslationProvider({
        endpointUrl: externalEndpoint.trim(),
        apiKey: externalApiKey.trim() || undefined,
      });
    }
    return defaultOfflineTranslator;
  }, [externalEnabled, externalEndpoint, externalApiKey]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeDoc = packet.find((d) => d.id === activeId) || packet[0] || null;
  const activePageCache = activeDoc ? activeDoc.pages[activeDoc.currentPage] ?? null : null;

  const fallbackParsed = parseDocument([], defaultDocType);
  const activeDocType = activePageCache?.docType ?? defaultDocType;
  const activeFields = activePageCache?.fields ?? fallbackParsed.fields;
  const activeLines =
    activeDoc !== null && activeDoc.scanningPage === activeDoc.currentPage
      ? activeDoc.liveLines
      : activePageCache?.lines ?? [];
  const activeTables =
    activeDoc !== null && activeDoc.scanningPage === activeDoc.currentPage
      ? activeDoc.liveTables
      : activePageCache?.tables ?? [];
  const activeImageUrl = activePageCache?.imageUrl ?? activeDoc?.liveImageUrl ?? null;
  const activeImageSize = activePageCache?.imageSize ?? activeDoc?.liveImageSize ?? null;
  const isScanning = activeDoc !== null && activeDoc.scanningPage !== null;

  useEffect(() => {
    return ocrClient.subscribeCache(() => {});
  }, []);

  const updateDoc = useCallback((id: string, updater: (doc: PacketDoc) => PacketDoc) => {
    setPacket((prev) => prev.map((d) => (d.id === id ? updater(d) : d)));
  }, []);

  const scanPage = useCallback(
    async (docId: string, file: File, pageNum: number, boost: boolean, forcedType?: DocType) => {
      updateDoc(docId, (d) => ({
        ...d,
        currentPage: pageNum,
        scanningPage: pageNum,
        statusText: `Scanning page ${pageNum}…`,
        liveLines: [],
        liveTables: [],
      }));

      try {
        const { canvas, url, w, h, pageCount } = await renderPageToCanvas(file, pageNum);
        updateDoc(docId, (d) => ({
          ...d,
          pageCount,
          currentPage: Math.min(pageNum, pageCount),
          liveImageUrl: url,
          liveImageSize: { w, h },
          statusText: "Recognizing text…",
        }));

        await new Promise<void>((resolve, reject) => {
          const streamed: LineResult[] = [];
          const streamedTables: TableResult[] = [];
          ocrClient.run(
            canvas,
            "auto",
            {
              onStatus: (text) => updateDoc(docId, (d) => ({ ...d, statusText: text })),
              onLine: (line) => {
                streamed.push(line);
                updateDoc(docId, (d) => ({ ...d, liveLines: [...streamed] }));
              },
              onTable: (table) => {
                streamedTables.push(table);
                updateDoc(docId, (d) => ({ ...d, liveTables: [...streamedTables] }));
              },
              onDone: (finalLines, finalTables, plainText, totalMs) => {
                const parsed = parseDocument(finalLines, forcedType, finalTables);
                const pageData: PageCache = {
                  imageUrl: url,
                  imageSize: { w, h },
                  lines: finalLines,
                  tables: finalTables,
                  plainText: plainText || finalLines.map((l) => l.text).join("\n"),
                  docType: parsed.docType,
                  fields: parsed.fields,
                  snappedCount: parsed.snappedCount,
                  avgConfidence: parsed.avgConfidence,
                  elapsedMs: totalMs,
                };
                updateDoc(docId, (d) => ({
                  ...d,
                  pages: { ...d.pages, [pageNum]: pageData },
                  scanningPage: null,
                  statusText: `${finalLines.length} lines${finalTables.length ? ` · ${finalTables.length} ${finalTables.length === 1 ? "table" : "tables"}` : ""} · ${(totalMs / 1000).toFixed(1)}s`,
                }));
                resolve();
              },
              onError: (msg) => reject(new Error(msg)),
            },
            { denoise: boost, suppressRed: false, deskew: true }
          );
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        updateDoc(docId, (d) => ({ ...d, scanningPage: null, statusText: msg }));
      }
    },
    [updateDoc]
  );

  const handleFilesAdded = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith("image/") || f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
      );
      if (!files.length) return;

      const created: PacketDoc[] = files.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        file,
        pageCount: 1,
        currentPage: 1,
        pages: {},
        scanningPage: null,
        statusText: "",
        liveLines: [],
        liveTables: [],
        liveImageUrl: null,
        liveImageSize: null,
      }));

      setPacket((prev) => [...created, ...prev]);
      setActiveId(created[0].id);

      for (const doc of created) {
        await scanPage(doc.id, doc.file, 1, blurBoost);
      }
    },
    [blurBoost, scanPage]
  );

  // Instant 0ms switch for already-scanned pages; only scans if not in page cache!
  const handlePageChange = (nextPage: number) => {
    if (!activeDoc) return;
    if (activeDoc.pages[nextPage]) {
      updateDoc(activeDoc.id, (d) => ({
        ...d,
        currentPage: nextPage,
        statusText: `${d.pages[nextPage].lines.length} lines (cached)`,
      }));
    } else {
      scanPage(activeDoc.id, activeDoc.file, nextPage, blurBoost);
    }
  };

  const handleSwitchDocType = (newType: DocType) => {
    setDefaultDocType(newType);
    if (!activeDoc || !activePageCache) return;
    const parsed = parseDocument(activePageCache.lines, newType, activePageCache.tables);
    updateDoc(activeDoc.id, (d) => ({
      ...d,
      pages: {
        ...d.pages,
        [d.currentPage]: {
          ...d.pages[d.currentPage],
          docType: newType,
          fields: parsed.fields,
          snappedCount: parsed.snappedCount,
        },
      },
    }));
  };

  const handleChangeField = (key: string, patch: Partial<ExtractedField>) => {
    if (!activeDoc || !activePageCache) return;
    updateDoc(activeDoc.id, (d) => ({
      ...d,
      pages: {
        ...d.pages,
        [d.currentPage]: {
          ...d.pages[d.currentPage],
          fields: d.pages[d.currentPage].fields.map((f) => (f.key === key ? { ...f, ...patch } : f)),
        },
      },
    }));
  };

  const handleAssignLineToField = (fieldKey: string, text: string) => {
    if (!activeDoc || !activePageCache) return;
    updateDoc(activeDoc.id, (d) => {
      const pg = d.pages[d.currentPage];
      if (!pg.fields.some((f) => f.key === fieldKey)) return d;
      const nextFields = applyFieldNormalization(pg.fields, fieldKey, text, { recordRawOcr: true });
      return {
        ...d,
        pages: {
          ...d.pages,
          [d.currentPage]: { ...pg, fields: nextFields, snappedCount: nextFields.filter((f) => f.snapped).length },
        },
      };
    });
  };

  const rawTextOut = activePageCache?.plainText || activeLines.map((l) => l.text).join("\n");

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (!rawTextOut.trim()) {
      setTranslatedText("");
      setTranslationStatus({ providerId: activeProvider.id, usedFallback: false, loading: false });
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    setTranslationStatus((prev) => ({ ...prev, loading: true }));
    const entities = collectEntitiesFromFields(activeFields);
    translateTextWithProtection(rawTextOut, activeProvider, {
      entities,
      signal: controller.signal,
    }).then((res) => {
      if (cancelled) return;
      setTranslatedText(res.text);
      setTranslationStatus({
        providerId: res.providerId,
        usedFallback: res.usedFallback,
        error: res.error,
        loading: false,
      });
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [rawTextOut, activeFields, activeProvider]);

  const markdownOut = buildMarkdown(
    activeDoc?.name || "Document",
    activeDoc?.currentPage || 1,
    activeDocType,
    activeFields,
    activeLines,
    activeTables,
    translatedText
  );
  const jsonOut = JSON.stringify(
    {
      file: activeDoc?.name || null,
      page: activeDoc?.currentPage || 1,
      pageCount: activeDoc?.pageCount || 1,
      documentType: activeDocType,
      translationProvider: translationStatus.providerId,
      fields: Object.fromEntries(
        activeFields.map((f) => [
          f.key,
          {
            nepali: f.nepali,
            english: f.english,
            ...(f.snapped ? { snapped: true } : {}),
            ...(f.badge ? { badge: f.badge } : {}),
          },
        ])
      ),
      translatedText,
      tables: activeTables.map((t) => ({
        box: t.box,
        rows: t.rows,
        cols: t.cols,
        grid: t.grid,
        cells: t.cells,
        markdown: t.markdown,
      })),
      lines: activeLines.map((l) => ({
        text: l.text,
        confidence: +l.confidence.toFixed(3),
        box: l.box,
        ...(l.review ? { review: true } : {}),
      })),
    },
    null,
    2
  );

  const activeTextContent = textViewMode === "translated" && translatedText ? translatedText : rawTextOut;
  const activeRawContent = tab === "text" ? activeTextContent : tab === "markdown" ? markdownOut : jsonOut;

  const copyRaw = async () => {
    await navigator.clipboard.writeText(activeRawContent);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1400);
  };

  const downloadRaw = () => {
    const ext = tab === "text" ? "txt" : tab === "markdown" ? "md" : "json";
    const mime = tab === "json" ? "application/json" : "text/plain";
    const blob = new Blob([activeRawContent], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(activeDoc?.name || "ocr").replace(/\.[^.]+$/, "")}-p${activeDoc?.currentPage || 1}.${ext}`;
    a.click();
  };

  return (
    <div className="h-screen flex flex-col bg-[#FAF8F5] text-[#191C20] overflow-hidden">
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

      {/* COMPACT TOP BAR — zero taglines, zero shadows, zero status badges */}
      <header className="no-print shrink-0 px-3 py-2 bg-[#F3EFE8] border-b border-[#DFD8CC] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-bold tracking-tight text-[#1B365D] shrink-0">
            Pebble Lantern
          </span>

          {/* Compact Packet File Strip */}
          {packet.length > 0 && (
            <div className="flex items-center gap-1 overflow-x-auto max-w-[46vw]">
              {packet.map((doc) => {
                const active = doc.id === activeDoc?.id;
                return (
                  <div
                    key={doc.id}
                    onClick={() => setActiveId(doc.id)}
                    className={`m3-flat inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full text-xs font-medium cursor-pointer shrink-0 border ${
                      active
                        ? "bg-[#1B365D] border-[#1B365D] text-white"
                        : "bg-[#FAF8F5] border-[#D8D0C5] text-[#3F4552] hover:bg-white"
                    }`}
                  >
                    <FileText className="w-3 h-3 shrink-0" />
                    <span className="truncate max-w-[120px]">{doc.name}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPacket((prev) => {
                          const next = prev.filter((x) => x.id !== doc.id);
                          if (activeId === doc.id) setActiveId(next[0]?.id ?? null);
                          return next;
                        });
                      }}
                      className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="hidden sm:flex items-center gap-0.5 p-0.5 rounded-full bg-[#EBE5DC] border border-[#DFD8CC]">
            {DOC_TYPES.map((dt) => (
              <button
                key={dt}
                type="button"
                onClick={() => handleSwitchDocType(dt)}
                className={`m3-flat px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer ${
                  activeDocType === dt
                    ? "bg-[#1B365D] text-white"
                    : "text-[#4E5563] hover:bg-[#E2DBD0]"
                }`}
              >
                {DOC_META[dt].short}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="m3-flat inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#B84228] text-white text-xs font-semibold hover:bg-[#9D351E] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Open</span>
          </button>
        </div>
      </header>

      {/* SIDE-BY-SIDE COMPACT WORKSPACE: Scan Left | OCR Output Right */}
      <main className="flex-1 min-h-0 p-2.5 grid grid-cols-1 lg:grid-cols-12 gap-2.5 overflow-y-auto lg:overflow-hidden">
        {/* LEFT PANE: Scan & Interactive Boxes */}
        <section className="no-print lg:col-span-5 min-h-[44vh] lg:min-h-0 lg:h-full">
          <ScanCanvas
            imageUrl={activeImageUrl}
            imageSize={activeImageSize}
            lines={activeLines}
            fields={activeFields}
            pageCount={activeDoc?.pageCount ?? 1}
            currentPage={activeDoc?.currentPage ?? 1}
            isRunning={isScanning}
            statusText={activeDoc?.statusText ?? ""}
            blurBoost={blurBoost}
            onToggleBlurBoost={() => {
              const next = !blurBoost;
              setBlurBoost(next);
              if (activeDoc) {
                scanPage(activeDoc.id, activeDoc.file, activeDoc.currentPage, next, activeDocType);
              }
            }}
            onFileSelected={(file) => handleFilesAdded([file])}
            onPageChange={handlePageChange}
            onAssignLineToField={handleAssignLineToField}
            onRescan={() => {
              if (activeDoc) {
                scanPage(activeDoc.id, activeDoc.file, activeDoc.currentPage, blurBoost, activeDocType);
              }
            }}
          />
        </section>

        {/* RIGHT PANE: Side OCR Output (Fields | Text | Markdown | JSON | Certificate) */}
        <section className="lg:col-span-7 min-h-[52vh] lg:min-h-0 lg:h-full flex flex-col bg-[#F3EFE8] rounded-2xl border border-[#DFD8CC] overflow-hidden">
          {/* Segmented Output Tabs */}
          <div className="no-print shrink-0 px-2.5 py-2 bg-[#EBE5DC] border-b border-[#DFD8CC] flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 overflow-x-auto">
              {(
                [
                  ["fields", "Fields"],
                  ["text", "Text"],
                  ["markdown", "Markdown"],
                  ["json", "JSON"],
                  ["certificate", "Certificate"],
                ] as [OutputTab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`m3-flat px-3 py-1 rounded-full text-xs font-semibold cursor-pointer shrink-0 ${
                    tab === id
                      ? "bg-[#1B365D] text-white"
                      : "bg-[#FAF8F5] text-[#4E5563] border border-[#D8D0C5] hover:bg-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              {tab === "text" && rawTextOut && (
                <div className="flex items-center gap-0.5 p-0.5 rounded-full bg-[#DFD8CC]">
                  <button
                    type="button"
                    onClick={() => setTextViewMode("translated")}
                    className={`m3-flat px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer ${
                      textViewMode === "translated" ? "bg-[#1B365D] text-white" : "text-[#4E5563]"
                    }`}
                  >
                    English
                  </button>
                  <button
                    type="button"
                    onClick={() => setTextViewMode("raw")}
                    className={`m3-flat px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer ${
                      textViewMode === "raw" ? "bg-[#1B365D] text-white" : "text-[#4E5563]"
                    }`}
                  >
                    Raw OCR
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowTranslatorConfig((v) => !v)}
                title={
                  activeProvider.isOffline
                    ? "Offline Legal Glossary & 753-Level Gazetteer (click to configure optional external translator)"
                    : `External translator: ${activeProvider.name}`
                }
                className={`m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer border ${
                  !activeProvider.isOffline
                    ? "bg-[#DCE5F2] border-[#1B365D]/30 text-[#1B365D]"
                    : "bg-[#FAF8F5] border-[#D8D0C5] text-[#4E5563] hover:bg-white"
                }`}
              >
                <Languages className="w-3.5 h-3.5" />
                <span>{activeProvider.isOffline ? "Offline" : "External"}</span>
              </button>

              {(tab === "text" || tab === "markdown" || tab === "json") && (
                <>
                  <button
                    type="button"
                    onClick={copyRaw}
                    className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-xs font-medium text-[#1B365D] hover:bg-white cursor-pointer"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5 text-[#146C43]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCode ? "Copied" : "Copy"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={downloadRaw}
                    className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#DCE5F2] text-xs font-semibold text-[#1B365D] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Save</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {showTranslatorConfig && (
            <div className="no-print shrink-0 px-3 py-2 bg-[#F3EFE8] border-b border-[#DFD8CC] text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 font-medium text-[#1B365D] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={externalEnabled}
                    onChange={(e) => setExternalEnabled(e.target.checked)}
                    className="accent-[#1B365D]"
                  />
                  <span>Enable optional external prose translator (entity-locked)</span>
                </label>
                <span className="text-[11px] text-[#5C6370]">
                  {externalEnabled && externalEndpoint.trim()
                    ? translationStatus.usedFallback
                      ? `Fallback to offline glossary (${translationStatus.error || "provider error"})`
                      : "Snapped places, names, B.S. dates & NPR amounts are locked before sending"
                    : "100% offline · No document text leaves your browser"}
                </span>
              </div>
              {externalEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="url"
                    value={externalEndpoint}
                    onChange={(e) => setExternalEndpoint(e.target.value)}
                    placeholder="https://libretranslate.example/translate"
                    className="sm:col-span-8 px-2.5 py-1 rounded-lg bg-white border border-[#DED7CC] text-xs text-[#191C20] focus:outline-none focus:border-[#1B365D]"
                  />
                  <input
                    type="password"
                    value={externalApiKey}
                    onChange={(e) => setExternalApiKey(e.target.value)}
                    placeholder="Optional API key"
                    className="sm:col-span-4 px-2.5 py-1 rounded-lg bg-white border border-[#DED7CC] text-xs text-[#191C20] focus:outline-none focus:border-[#1B365D]"
                  />
                </div>
              )}
            </div>
          )}

          {/* Active Output Content */}
          <div className="flex-1 min-h-0 overflow-hidden bg-[#FAF8F5]">
            {tab === "fields" && (
              <FieldEditor fields={activeFields} onChangeField={handleChangeField} />
            )}

            {(tab === "text" || tab === "markdown" || tab === "json") && (
              <pre className="h-full overflow-auto p-3.5 text-xs leading-relaxed font-mono text-[#191C20] whitespace-pre-wrap break-words select-all">
                {activeRawContent || "Open an image or PDF to extract text."}
              </pre>
            )}

            {tab === "certificate" && (
              <CertificatePreview docType={activeDocType} fields={activeFields} />
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
