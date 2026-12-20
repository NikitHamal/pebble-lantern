import React, { useCallback, useEffect, useRef, useState } from "react";
import { Archive, Check, Copy, Download, FileText, Plus, Trash2 } from "lucide-react";
import {
  buildMarkdown,
  DOC_META,
  parseDocument,
  type DocType,
  type ExtractedField,
} from "./lib/docParsers";
import {
  buildActiveLearningBundle,
  downloadZipBytes,
  type ExportPageInput,
  type FieldEditDiff,
} from "./lib/datasetExport";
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
import { ocrClient, type LineResult, type TableResult } from "./lib/ocrClient";
import { ScanCanvas } from "./components/ScanCanvas";
import { FieldEditor } from "./components/FieldEditor";
import { CertificatePreview } from "./components/CertificatePreview";

type OutputTab = "fields" | "text" | "markdown" | "json" | "certificate";

interface PageCache {
  imageUrl: string;
  imageSize: { w: number; h: number };
  lines: LineResult[];
  droppedLines: LineResult[];
  tables: TableResult[];
  plainText: string;
  docType: DocType;
  fields: ExtractedField[];
  editDiffs: FieldEditDiff[];
  blurBoost: boolean;
  suppressRedMarks: boolean;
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

function buildFieldPatch(f: ExtractedField, rawText: string): Partial<ExtractedField> {
  const val = rawText.trim();
  const patch: Partial<ExtractedField> = { nepali: val, rawOcr: val, snapped: false };
  if (f.key === "district" || f.key === "birthDistrict") {
    const s = snapDistrict(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english || transliterateDeva(neDigitsToAscii(val));
    patch.snapped = s.snapped;
    patch.badge = s.meta;
  } else if (f.key === "municipality" || f.key === "birthMunicipality") {
    const s = snapMunicipality(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english || transliterateDeva(neDigitsToAscii(val));
    patch.snapped = s.snapped;
  } else if (
    ["fullName", "fatherName", "motherName", "spouseName", "issuingOfficer", "ownerName", "taxpayerName", "applicantName"].includes(f.key)
  ) {
    const s = snapPersonName(val);
    patch.nepali = s.nepali || val;
    patch.english = s.english || transliterateDeva(neDigitsToAscii(val));
    patch.snapped = s.snapped;
  } else if (["dateOfBirth", "issueDate", "paymentDate"].includes(f.key)) {
    const ad = bsToAd(val);
    patch.english = ad ? `${neDigitsToAscii(val)} B.S. (${ad})` : transliterateDeva(neDigitsToAscii(val));
    patch.badge = ad ? "B.S. → A.D." : undefined;
  } else if (f.key === "area") {
    const conv = convertNepalArea(val);
    patch.english = conv ? `${neDigitsToAscii(val)} (${conv})` : neDigitsToAscii(val);
  } else if (f.key === "totalPaid") {
    patch.english = val ? `NPR ${neDigitsToAscii(val)}` : "";
  } else if (
    ["citizenshipNo", "fatherCitizenshipNo", "wardNo", "birthWardNo", "sheetNo", "kittaNo", "receiptNo", "fiscalYear", "refNo", "dispatchNo", "panNo"].includes(f.key)
  ) {
    patch.english = neDigitsToAscii(val);
  } else {
    patch.english = transliterateDeva(neDigitsToAscii(val));
  }
  return patch;
}

export default function App() {
  const [packet, setPacket] = useState<PacketDoc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<OutputTab>("fields");
  const [defaultDocType, setDefaultDocType] = useState<DocType>("citizenship");
  const [blurBoost, setBlurBoost] = useState(true);
  const [copiedCode, setCopiedCode] = useState(false);
  const [isExportingDataset, setIsExportingDataset] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const rawCanvasesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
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
    const canvases = rawCanvasesRef.current;
    return () => {
      canvases.forEach((c) => {
        c.width = 0;
        c.height = 0;
      });
      canvases.clear();
    };
  }, []);

  useEffect(() => {
    return ocrClient.subscribeCache(() => {});
  }, []);

  const storeRawCanvas = useCallback((docId: string, pageNum: number, canvas: HTMLCanvasElement) => {
    const key = `${docId}:${pageNum}`;
    const prev = rawCanvasesRef.current.get(key);
    if (prev && prev !== canvas) {
      prev.width = 0;
      prev.height = 0;
    }
    rawCanvasesRef.current.set(key, canvas);
  }, []);

  const releaseDocCanvases = useCallback((docId: string) => {
    const prefix = `${docId}:`;
    for (const [key, canvas] of rawCanvasesRef.current.entries()) {
      if (key.startsWith(prefix)) {
        canvas.width = 0;
        canvas.height = 0;
        rawCanvasesRef.current.delete(key);
      }
    }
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
        const clampedPage = Math.max(1, Math.min(pageNum, pageCount));
        storeRawCanvas(docId, clampedPage, canvas);
        updateDoc(docId, (d) => ({
          ...d,
          pageCount,
          currentPage: clampedPage,
          liveImageUrl: url,
          liveImageSize: { w, h },
          statusText: "Recognizing text…",
        }));

        const suppressRedMarks = false;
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
              onDone: (finalLines, finalTables, plainText, totalMs, _cached, droppedLines) => {
                const parsed = parseDocument(finalLines, forcedType, finalTables);
                const pageData: PageCache = {
                  imageUrl: url,
                  imageSize: { w, h },
                  lines: finalLines,
                  droppedLines,
                  tables: finalTables,
                  plainText: plainText || finalLines.map((l) => l.text).join("\n"),
                  docType: parsed.docType,
                  fields: parsed.fields,
                  editDiffs: [],
                  blurBoost: boost,
                  suppressRedMarks,
                  snappedCount: parsed.snappedCount,
                  avgConfidence: parsed.avgConfidence,
                  elapsedMs: totalMs,
                };
                updateDoc(docId, (d) => ({
                  ...d,
                  pages: { ...d.pages, [clampedPage]: pageData },
                  scanningPage: null,
                  statusText: `${finalLines.length} lines${finalTables.length ? ` · ${finalTables.length} ${finalTables.length === 1 ? "table" : "tables"}` : ""} · ${(totalMs / 1000).toFixed(1)}s`,
                }));
                resolve();
              },
              onError: (msg) => reject(new Error(msg)),
            },
            { denoise: boost, suppressRed: suppressRedMarks, deskew: true }
          );
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        updateDoc(docId, (d) => ({ ...d, scanningPage: null, statusText: msg }));
      }
    },
    [storeRawCanvas, updateDoc]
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
    updateDoc(activeDoc.id, (d) => {
      const pg = d.pages[d.currentPage];
      if (!pg) return d;
      const prevField = pg.fields.find((f) => f.key === key);
      if (!prevField) return d;

      const initialRawOcr =
        prevField.initialRawOcr ?? patch.initialRawOcr ?? prevField.rawOcr ?? prevField.nepali;
      const isNepaliChanged = patch.nepali !== undefined && patch.nepali !== prevField.nepali;
      const nextField: ExtractedField = {
        ...prevField,
        ...patch,
        ...(initialRawOcr ? { initialRawOcr } : {}),
        ...(isNepaliChanged ? { userEdited: true } : {}),
      };

      const nextDiffs: FieldEditDiff[] = isNepaliChanged
        ? [
            ...pg.editDiffs,
            {
              fieldKey: key,
              fieldLabel: prevField.label,
              initialRawOcr: initialRawOcr || "",
              previousNepali: prevField.nepali,
              correctedNepali: nextField.nepali,
              previousEnglish: prevField.english,
              correctedEnglish: nextField.english,
              sourceBox: nextField.sourceBox,
              sourceConfidence: nextField.sourceConfidence,
              editedAt: new Date().toISOString(),
            },
          ]
        : pg.editDiffs;

      return {
        ...d,
        pages: {
          ...d.pages,
          [d.currentPage]: {
            ...pg,
            fields: pg.fields.map((f) => (f.key === key ? nextField : f)),
            editDiffs: nextDiffs,
          },
        },
      };
    });
  };

  const handleAssignLineToField = (fieldKey: string, line: LineResult) => {
    if (!activeDoc || !activePageCache) return;
    updateDoc(activeDoc.id, (d) => {
      const pg = d.pages[d.currentPage];
      const target = pg.fields.find((f) => f.key === fieldKey);
      if (!target) return d;
      const text = line.text.trim();
      const patch: Partial<ExtractedField> = {
        ...buildFieldPatch(target, text),
        sourceBox: line.box,
        sourceRecognitionBox: line.recognitionBox,
        sourceConfidence: line.confidence,
        sourceRawConfidence: line.rawConfidence,
        sourceUsedPadTta: line.usedPadTta,
        initialRawOcr: text,
        userEdited: false,
      };
      let nextFields = pg.fields.map((f) => (f.key === fieldKey ? { ...f, ...patch } : f));
      if (fieldKey === "totalPaid") {
        const words = nprToWords(text);
        if (words) nextFields = nextFields.map((f) => (f.key === "amountWords" ? { ...f, english: words } : f));
      }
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
  const markdownOut = buildMarkdown(
    activeDoc?.name || "Document",
    activeDoc?.currentPage || 1,
    activeDocType,
    activeFields,
    activeLines,
    activeTables
  );
  const jsonOut = JSON.stringify(
    {
      file: activeDoc?.name || null,
      page: activeDoc?.currentPage || 1,
      pageCount: activeDoc?.pageCount || 1,
      documentType: activeDocType,
      fields: Object.fromEntries(
        activeFields.map((f) => [f.key, { nepali: f.nepali, english: f.english }])
      ),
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

  const activeRawContent = tab === "text" ? rawTextOut : tab === "markdown" ? markdownOut : jsonOut;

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

  const datasetItemCounts = packet.reduce(
    (acc, doc) => {
      for (const pg of Object.values(doc.pages)) {
        acc.verified += pg.fields.filter((f) => f.userEdited && f.nepali.trim() && f.sourceBox).length;
        acc.hard += pg.droppedLines.length;
      }
      return acc;
    },
    { verified: 0, hard: 0 }
  );
  const totalExportItems = datasetItemCounts.verified + datasetItemCounts.hard;

  const handleExportDataset = async () => {
    if (isExportingDataset || packet.length === 0) return;
    setIsExportingDataset(true);
    try {
      const pageInputs: ExportPageInput[] = [];
      for (const doc of packet) {
        for (const [pageKey, pg] of Object.entries(doc.pages)) {
          const pageNumber = Number(pageKey);
          pageInputs.push({
            docId: doc.id,
            docName: doc.name,
            pageNumber,
            docType: pg.docType,
            blurBoost: pg.blurBoost,
            suppressRedMarks: pg.suppressRedMarks,
            fields: pg.fields,
            droppedLines: pg.droppedLines,
            rawCanvas: rawCanvasesRef.current.get(`${doc.id}:${pageNumber}`) ?? null,
          });
        }
      }
      const bundle = await buildActiveLearningBundle(pageInputs);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      downloadZipBytes(bundle.zipBytes, `pebble-lantern-dataset-${stamp}.zip`);
    } finally {
      setIsExportingDataset(false);
    }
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
                        releaseDocCanvases(doc.id);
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
              <button
                type="button"
                disabled={isExportingDataset || packet.length === 0}
                onClick={handleExportDataset}
                title={
                  packet.length === 0
                    ? "Open and edit a document to export an active-learning dataset bundle"
                    : `Export ZIP (${datasetItemCounts.verified} verified edits, ${datasetItemCounts.hard} dropped lines)`
                }
                className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-xs font-semibold text-[#1B365D] hover:bg-white disabled:opacity-45 cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>{isExportingDataset ? "Exporting…" : "Export Dataset"}</span>
                {totalExportItems > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-[#1B365D] text-white text-[10px] tabular-nums">
                    {totalExportItems}
                  </span>
                )}
              </button>
            </div>
          </div>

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
