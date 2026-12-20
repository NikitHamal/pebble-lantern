import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Check, Copy, Download, FileText, Languages, Plus, Trash2 } from "lucide-react";
import {
  DOC_META,
  parseDocument,
  type DocType,
  type ExtractedField,
} from "./lib/docParsers";
import { applyFieldNormalization } from "./lib/fieldNormalizer";
import {
  buildActiveLearningBundle,
  downloadZipBytes,
  type ExportPageInput,
  type FieldEditDiff,
} from "./lib/datasetExport";
import {
  collectEntitiesFromFields,
  createHttpTranslationProvider,
  defaultOfflineTranslator,
  isValidHttpUrl,
  normalizeTableCellOffline,
  translateTables,
  translateTextWithProtection,
  type TranslationProvider,
} from "./lib/translator";
import { buildExportJson, buildMarkdown } from "./lib/export";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { canvasToBlobUrl, collectBlobUrls, revokeRemovedBlobUrls } from "./lib/blobPreview";
import { ocrClient, type LineResult, type TableResult } from "./lib/ocrClient";
import { boundedSize, LIMITS, validateFile } from "./lib/limits";
import { nextPageRotation, prepareCanvas, type PageRotation } from "./lib/preprocess";
import {
  ensureTableCells,
  rebuildTableDerived,
  stripMarkdownTables,
  updateTableCell,
} from "./lib/table";
import { ScanCanvas } from "./components/ScanCanvas";
import { FieldEditor } from "./components/FieldEditor";
import { CertificatePreview } from "./components/CertificatePreview";
import { TablePreview, type TableCellEditPatch } from "./components/TablePreview";

type OutputTab = "fields" | "tables" | "text" | "markdown" | "json" | "certificate";

interface PageCache {
  imageUrl: string;
  imageSize: { w: number; h: number };
  rotation: PageRotation;
  deskewAngle: number;
  lines: LineResult[];
  droppedLines: LineResult[];
  tables: TableResult[];
  plainText: string;
  proseText: string;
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
  rotations: Record<number, PageRotation>;
  pages: Record<number, PageCache>;
  scanningPage: number | null;
  statusText: string;
  liveLines: LineResult[];
  liveTables: TableResult[];
  liveImageUrl: string | null;
  liveImageSize: { w: number; h: number } | null;
}

const DOC_TYPES: DocType[] = ["citizenship", "lalpurja", "tax_receipt", "tax_clearance"];

function hydrateTablesOffline(
  tables: TableResult[],
  fields: readonly ExtractedField[]
): TableResult[] {
  if (!tables.length) return tables;
  const distField = fields.find((f) => f.key === "district");
  const district = distField?.english?.trim() || distField?.nepali?.trim() || undefined;
  const entities = collectEntitiesFromFields(fields);

  return tables.map((tbl) => {
    const cells = ensureTableCells(tbl);
    const headerByCol = new Map<number, string>();
    for (const cell of cells) {
      if (cell.row === 0 && cell.text.trim()) {
        const span = Math.max(1, cell.colSpan || 1);
        for (let c = cell.col; c < cell.col + span; c++) {
          headerByCol.set(c, cell.text.trim());
        }
      }
    }
    const hydratedCells = cells.map((cell) => {
      if (cell.englishOverridden && cell.english !== undefined) return cell;
      const header = cell.row > 0 ? headerByCol.get(cell.col) : undefined;
      return {
        ...cell,
        english: normalizeTableCellOffline(cell.text, { district, header, entities }),
      };
    });
    return rebuildTableDerived({ ...tbl, cells: hydratedCells });
  });
}

async function renderPageToCanvas(
  file: File,
  pageNumber = 1,
  rotation: PageRotation = 0
): Promise<{
  canvas: HTMLCanvasElement;
  rgba: ArrayBuffer;
  url: string;
  w: number;
  h: number;
  pageCount: number;
  rotation: PageRotation;
  deskewAngle: number;
}> {
  validateFile(file);

  let sourceCanvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null;
  let pageCount = 1;

  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();
    const buf = await file.arrayBuffer();
    const loadingTask = pdfjs.getDocument({
      data: buf,
      isEvalSupported: false,
      maxImageSize: LIMITS.sourcePixels,
    });
    let pdf: PDFDocumentProxy | null = null;
    let page: PDFPageProxy | null = null;
    try {
      pdf = await loadingTask.promise;
      pageCount = pdf.numPages;
      if (pageCount > LIMITS.pages) {
        throw new Error(`This PDF exceeds ${LIMITS.pages} pages. Split it into smaller documents.`);
      }
      const clampedPage = Math.max(1, Math.min(pageNumber, pageCount));
      page = await pdf.getPage(clampedPage);
      const base = page.getViewport({ scale: 1 });
      const desired = boundedSize(base.width * 2.2, base.height * 2.2);
      const vp = page.getViewport({
        scale: Math.min(desired.width / base.width, desired.height / base.height),
      });
      sourceCanvas = document.createElement("canvas");
      sourceCanvas.width = Math.max(1, Math.min(desired.width, Math.floor(vp.width)));
      sourceCanvas.height = Math.max(1, Math.min(desired.height, Math.floor(vp.height)));
      ctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("Unable to render this PDF page.");
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    } finally {
      page?.cleanup();
      if (pdf) {
        await pdf.destroy().catch(() => {});
      } else {
        await loadingTask.destroy().catch(() => {});
      }
    }
  } else {
    const bmp = await createImageBitmap(file);
    try {
      if (bmp.width * bmp.height > LIMITS.sourcePixels) {
        throw new Error("This image exceeds 50 megapixels. Resize it before importing.");
      }
      const target = boundedSize(bmp.width, bmp.height);
      sourceCanvas = document.createElement("canvas");
      sourceCanvas.width = target.width;
      sourceCanvas.height = target.height;
      ctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("Unable to render this image.");
      ctx.drawImage(bmp, 0, 0, sourceCanvas.width, sourceCanvas.height);
    } finally {
      bmp.close();
    }
  }

  const prepared = prepareCanvas(sourceCanvas, rotation, true, 15);
  const preparedCtx = prepared.canvas.getContext("2d", { willReadFrequently: true });
  if (!preparedCtx) throw new Error("Failed to acquire 2D canvas context.");
  const url = await canvasToBlobUrl(prepared.canvas, "image/jpeg", 0.9);
  try {
    const imgData = preparedCtx.getImageData(0, 0, prepared.canvas.width, prepared.canvas.height);
    return {
      canvas: prepared.canvas,
      rgba: imgData.data.buffer,
      url,
      w: prepared.canvas.width,
      h: prepared.canvas.height,
      pageCount,
      rotation: prepared.rotation,
      deskewAngle: prepared.deskewAngle,
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

const TRANSLATOR_ENABLED_STORAGE_KEY = "pebble-lantern:externalTranslatorEnabled";
const TRANSLATOR_ENDPOINT_STORAGE_KEY = "pebble-lantern:externalTranslatorEndpoint";
const TRANSLATOR_API_KEY_SESSION_KEY = "pebble-lantern:externalTranslatorApiKey";
const EXTERNAL_TRANSLATION_DEBOUNCE_MS = 400;

function readStorageItem(storage: Storage | undefined, key: string): string {
  try {
    return storage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStorageItem(storage: Storage | undefined, key: string, value: string): void {
  try {
    if (!storage) return;
    if (value) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export default function App() {
  const [packet, setPacket] = useState<PacketDoc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<OutputTab>("fields");
  const [defaultDocType, setDefaultDocType] = useState<DocType>("citizenship");
  const [draftFieldsByType, setDraftFieldsByType] = useState<Partial<Record<DocType, ExtractedField[]>>>({});
  const [blurBoost, setBlurBoost] = useState(false);
  const [notebookMode, setNotebookMode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [isExportingDataset, setIsExportingDataset] = useState(false);

  // Optional external translator configuration (disabled by default -> 100% offline, zero PII leaves browser).
  const [showTranslatorConfig, setShowTranslatorConfig] = useState(false);
  const [externalEnabled, setExternalEnabled] = useState<boolean>(() =>
    readStorageItem(typeof window !== "undefined" ? window.localStorage : undefined, TRANSLATOR_ENABLED_STORAGE_KEY) ===
    "true"
  );
  const [externalEndpoint, setExternalEndpoint] = useState<string>(() =>
    readStorageItem(typeof window !== "undefined" ? window.localStorage : undefined, TRANSLATOR_ENDPOINT_STORAGE_KEY)
  );
  const [externalApiKey, setExternalApiKey] = useState<string>(() =>
    readStorageItem(typeof window !== "undefined" ? window.sessionStorage : undefined, TRANSLATOR_API_KEY_SESSION_KEY)
  );
  const [translatedText, setTranslatedText] = useState("");
  const [translationStatus, setTranslationStatus] = useState<{
    providerId: string;
    usedFallback: boolean;
    error?: string;
    loading: boolean;
  }>({ providerId: defaultOfflineTranslator.id, usedFallback: false, loading: false });
  const [textViewMode, setTextViewMode] = useState<"translated" | "raw">("translated");

  useEffect(() => {
    writeStorageItem(
      typeof window !== "undefined" ? window.localStorage : undefined,
      TRANSLATOR_ENABLED_STORAGE_KEY,
      externalEnabled ? "true" : ""
    );
  }, [externalEnabled]);

  useEffect(() => {
    writeStorageItem(
      typeof window !== "undefined" ? window.localStorage : undefined,
      TRANSLATOR_ENDPOINT_STORAGE_KEY,
      externalEndpoint
    );
  }, [externalEndpoint]);

  useEffect(() => {
    writeStorageItem(
      typeof window !== "undefined" ? window.sessionStorage : undefined,
      TRANSLATOR_API_KEY_SESSION_KEY,
      externalApiKey
    );
  }, [externalApiKey]);

  const hasValidExternalEndpoint = isValidHttpUrl(externalEndpoint);

  const activeProvider: TranslationProvider = useMemo(() => {
    if (externalEnabled && hasValidExternalEndpoint) {
      return createHttpTranslationProvider({
        endpointUrl: externalEndpoint.trim(),
        apiKey: externalApiKey.trim() || undefined,
      });
    }
    return defaultOfflineTranslator;
  }, [externalEnabled, hasValidExternalEndpoint, externalEndpoint, externalApiKey]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const rawCanvasesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const packetRef = useRef<PacketDoc[]>(packet);
  packetRef.current = packet;
  const mountedRef = useRef(true);
  const prevBlobUrlsRef = useRef<Set<string>>(new Set());
  const activeDoc = packet.find((d) => d.id === activeId) || packet[0] || null;
  const activePageCache = activeDoc ? activeDoc.pages[activeDoc.currentPage] ?? null : null;

  const fallbackParsed = parseDocument([], defaultDocType);
  const activeDocType = activePageCache?.docType ?? defaultDocType;
  const activeFields = activePageCache?.fields ?? draftFieldsByType[defaultDocType] ?? fallbackParsed.fields;
  const activeLines =
    activeDoc !== null && activeDoc.scanningPage === activeDoc.currentPage
      ? activeDoc.liveLines
      : activePageCache?.lines ?? [];
  const activeTables =
    activeDoc !== null && activeDoc.scanningPage === activeDoc.currentPage
      ? activeDoc.liveTables
      : activePageCache?.tables ?? [];
  const activeImageUrl =
    activeDoc !== null && activeDoc.scanningPage === activeDoc.currentPage
      ? activeDoc.liveImageUrl ?? activePageCache?.imageUrl ?? null
      : activePageCache?.imageUrl ?? activeDoc?.liveImageUrl ?? null;
  const activeImageSize =
    activeDoc !== null && activeDoc.scanningPage === activeDoc.currentPage
      ? activeDoc.liveImageSize ?? activePageCache?.imageSize ?? null
      : activePageCache?.imageSize ?? activeDoc?.liveImageSize ?? null;
  const activeRotation: PageRotation =
    activeDoc ? activeDoc.rotations[activeDoc.currentPage] ?? activePageCache?.rotation ?? 0 : 0;
  const activeDeskewAngle = activePageCache?.deskewAngle ?? 0;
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

  useEffect(() => {
    const currentUrls = collectBlobUrls(packet);
    revokeRemovedBlobUrls(prevBlobUrlsRef.current, currentUrls);
    prevBlobUrlsRef.current = currentUrls;
  }, [packet]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      revokeRemovedBlobUrls(prevBlobUrlsRef.current, new Set());
      prevBlobUrlsRef.current.clear();
    };
  }, []);

  const updateDoc = useCallback((id: string, updater: (doc: PacketDoc) => PacketDoc) => {
    setPacket((prev) => prev.map((d) => (d.id === id ? updater(d) : d)));
  }, []);

  const scanPage = useCallback(
    async (
      docId: string,
      file: File,
      pageNum: number,
      boost: boolean,
      forcedType?: DocType,
      rotation: PageRotation = 0,
      notebook = false
    ) => {
      updateDoc(docId, (d) => ({
        ...d,
        currentPage: pageNum,
        scanningPage: pageNum,
        rotations: { ...d.rotations, [pageNum]: rotation },
        statusText: `Preparing page ${pageNum}…`,
        liveLines: [],
        liveTables: [],
      }));

      try {
        const { canvas, rgba, url, w, h, pageCount, deskewAngle } = await renderPageToCanvas(
          file,
          pageNum,
          rotation
        );
        if (!mountedRef.current || !packetRef.current.some((d) => d.id === docId)) {
          if (url.startsWith("blob:")) URL.revokeObjectURL(url);
          canvas.width = 0;
          canvas.height = 0;
          return;
        }
        const clampedPage = Math.max(1, Math.min(pageNum, pageCount));
        storeRawCanvas(docId, clampedPage, canvas);
        updateDoc(docId, (d) => ({
          ...d,
          pageCount,
          currentPage: clampedPage,
          liveImageUrl: url,
          liveImageSize: { w, h },
          statusText:
            Math.abs(deskewAngle) >= 0.5
              ? `Deskewed ${deskewAngle > 0 ? "-" : "+"}${Math.abs(deskewAngle).toFixed(1)}° · Recognizing text…`
              : "Recognizing text…",
        }));

        const suppressRedMarks = notebook;
        await new Promise<void>((resolve, reject) => {
          const streamed: LineResult[] = [];
          const streamedTables: TableResult[] = [];
          ocrClient.run(
            { rgba, width: w, height: h, blurBoost: boost },
            notebook ? "notebook" : "auto",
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
              onDone: (finalLines, finalTables, plainText, totalMs, _cached, droppedLines, proseText) => {
                const parsed = parseDocument(finalLines, forcedType, finalTables);
                const hydratedTables = hydrateTablesOffline(finalTables, parsed.fields);
                const fallbackPlain = plainText || finalLines.map((l) => l.text).join("\n");
                const derivedProse =
                  proseText !== undefined
                    ? proseText
                    : finalTables.length > 0
                    ? finalLines
                        .filter((l) => !l.isTableCell)
                        .map((l) => l.text)
                        .join("\n")
                    : fallbackPlain;
                const pageData: PageCache = {
                  imageUrl: url,
                  imageSize: { w, h },
                  rotation,
                  deskewAngle,
                  lines: finalLines,
                  droppedLines,
                  tables: hydratedTables,
                  plainText: fallbackPlain,
                  proseText: derivedProse,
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
            { denoise: true, suppressRed: notebook, deskew: false, blurBoost: boost }
          );
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        updateDoc(docId, (d) => ({
          ...d,
          scanningPage: null,
          liveImageUrl: d.pages[pageNum]?.imageUrl ?? d.liveImageUrl,
          statusText: msg,
        }));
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
        rotations: { 1: 0 },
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
        await scanPage(doc.id, doc.file, 1, blurBoost, undefined, 0, notebookMode);
      }
    },
    [blurBoost, notebookMode, scanPage]
  );

  // Instant 0ms switch for already-scanned pages; only scans if not in page cache!
  const handlePageChange = (nextPage: number) => {
    if (!activeDoc) return;
    if (activeDoc.pages[nextPage]) {
      const cached = activeDoc.pages[nextPage];
      updateDoc(activeDoc.id, (d) => ({
        ...d,
        currentPage: nextPage,
        statusText: `${cached.lines.length} lines${cached.tables.length ? ` · ${cached.tables.length} ${cached.tables.length === 1 ? "table" : "tables"}` : ""} (cached)`,
      }));
    } else {
      const rot = activeDoc.rotations[nextPage] ?? 0;
      scanPage(activeDoc.id, activeDoc.file, nextPage, blurBoost, undefined, rot, notebookMode);
    }
  };

  const handleRotatePage = () => {
    if (!activeDoc || isScanning) return;
    const nextRot = nextPageRotation(activeRotation);
    scanPage(activeDoc.id, activeDoc.file, activeDoc.currentPage, blurBoost, activeDocType, nextRot, notebookMode);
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
    if (!activeDoc || !activePageCache) {
      setDraftFieldsByType((prev) => {
        const base = prev[defaultDocType] ?? parseDocument([], defaultDocType).fields;
        return {
          ...prev,
          [defaultDocType]: base.map((f) => (f.key === key ? { ...f, ...patch } : f)),
        };
      });
      return;
    }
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
      if (!pg.fields.some((f) => f.key === fieldKey)) return d;
      const text = line.text.trim();
      const nextFields = applyFieldNormalization(pg.fields, fieldKey, text, { recordRawOcr: true }).map((f) =>
        f.key === fieldKey
          ? {
              ...f,
              sourceBox: line.box,
              sourceRecognitionBox: line.recognitionBox,
              sourceConfidence: line.confidence,
              sourceRawConfidence: line.rawConfidence,
              sourceUsedPadTta: line.usedPadTta,
              initialRawOcr: text,
              userEdited: false,
            }
          : f
      );
      return {
        ...d,
        pages: {
          ...d.pages,
          [d.currentPage]: { ...pg, fields: nextFields, snappedCount: nextFields.filter((f) => f.snapped).length },
        },
      };
    });
  };

  const handleChangeTableCell = useCallback(
    (tableIndex: number, row: number, col: number, patch: TableCellEditPatch) => {
      if (!activeDoc || !activePageCache) return;
      updateDoc(activeDoc.id, (d) => {
        const pg = d.pages[d.currentPage];
        if (!pg || !pg.tables[tableIndex]) return d;
        const targetTable = pg.tables[tableIndex];

        let nextTable: TableResult;
        if (patch.text !== undefined) {
          const cells = ensureTableCells(targetTable);
          const headerCell =
            row > 0
              ? cells.find(
                  (c) => c.row === 0 && col >= c.col && col < c.col + Math.max(1, c.colSpan || 1)
                )
              : undefined;
          const distField = pg.fields.find((f) => f.key === "district");
          const district = distField?.english?.trim() || distField?.nepali?.trim() || undefined;
          const entities = collectEntitiesFromFields(pg.fields);
          const offlineEnglish = normalizeTableCellOffline(patch.text, {
            district,
            header: headerCell?.text,
            entities,
          });
          nextTable = updateTableCell(targetTable, row, col, {
            text: patch.text,
            english: offlineEnglish,
            englishOverridden: false,
          });
        } else if (patch.english !== undefined) {
          nextTable = updateTableCell(targetTable, row, col, {
            english: patch.english,
            englishOverridden: true,
          });
        } else {
          return d;
        }

        const nextTables = pg.tables.map((t, i) => (i === tableIndex ? nextTable : t));
        return {
          ...d,
          pages: {
            ...d.pages,
            [d.currentPage]: {
              ...pg,
              tables: nextTables,
            },
          },
        };
      });
    },
    [activeDoc, activePageCache, updateDoc]
  );

  const rawTextOut = activePageCache?.plainText || activeLines.map((l) => l.text).join("\n");
  const proseTextOut = useMemo(() => {
    if (activePageCache) {
      if (activePageCache.proseText !== undefined) {
        return activeTables.length > 0
          ? stripMarkdownTables(activePageCache.proseText)
          : activePageCache.proseText;
      }
      return activeTables.length > 0
        ? stripMarkdownTables(activePageCache.plainText)
        : activePageCache.plainText;
    }
    return activeLines
      .filter((l) => !l.isTableCell)
      .map((l) => l.text)
      .join("\n");
  }, [activePageCache, activeLines, activeTables.length]);

  const activeDistrictContext = useMemo(() => {
    const distField = activeFields.find((f) => f.key === "district");
    return distField?.english?.trim() || distField?.nepali?.trim() || undefined;
  }, [activeFields]);

  const tablesTranslationKey = useMemo(() => {
    if (!activeDoc || !activePageCache || !activeTables.length) return "";
    const cellSig = activeTables
      .map((t, ti) =>
        ensureTableCells(t)
          .map((c) => `${ti}:${c.row}:${c.col}:${c.text}:${c.englishOverridden ? 1 : 0}`)
          .join("|")
      )
      .join("||");
    return `${activeDoc.id}#${activeDoc.currentPage}#${activeProvider.id}#${externalEndpoint}#${activeDistrictContext ?? ""}#${cellSig}`;
  }, [activeDoc, activePageCache, activeTables, activeProvider.id, externalEndpoint, activeDistrictContext]);

  useEffect(() => {
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    if (!proseTextOut.trim()) {
      setTranslatedText("");
      setTranslationStatus({ providerId: activeProvider.id, usedFallback: false, loading: false });
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    const runTranslation = () => {
      if (cancelled) return;
      setTranslationStatus((prev) => ({ ...prev, loading: true }));
      const entities = collectEntitiesFromFields(activeFields);
      translateTextWithProtection(proseTextOut, activeProvider, {
        entities,
        signal: controller.signal,
      }).then((res) => {
        if (cancelled || controller.signal.aborted) return;
        setTranslatedText(res.text);
        setTranslationStatus({
          providerId: res.providerId,
          usedFallback: res.usedFallback,
          error: res.error,
          loading: false,
        });
      });
    };

    if (activeProvider.isOffline) {
      runTranslation();
    } else {
      setTranslationStatus((prev) => ({ ...prev, loading: true }));
      timerId = setTimeout(runTranslation, EXTERNAL_TRANSLATION_DEBOUNCE_MS);
    }

    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
      controller.abort();
    };
  }, [proseTextOut, activeFields, activeProvider]);

  useEffect(() => {
    if (!tablesTranslationKey || !activeDoc || !activePageCache || !activeTables.length) return;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const targetDocId = activeDoc.id;
    const targetPage = activeDoc.currentPage;
    const snapshotTables = activeTables;
    const entities = collectEntitiesFromFields(activeFields);

    const runTableTranslation = () => {
      if (cancelled) return;
      translateTables(snapshotTables, activeProvider, {
        entities,
        district: activeDistrictContext,
        signal: controller.signal,
      }).then((res) => {
        if (cancelled || controller.signal.aborted) return;
        updateDoc(targetDocId, (d) => {
          const pg = d.pages[targetPage];
          if (!pg || pg.tables.length !== res.tables.length) return d;
          let changed = false;
          const mergedTables = pg.tables.map((curTbl, ti) => {
            const translatedTbl = res.tables[ti];
            if (!translatedTbl) return curTbl;
            let tableChanged = false;
            const curCells = ensureTableCells(curTbl);
            const nextCells = curCells.map((cell) => {
              if (cell.englishOverridden) return cell;
              const match = translatedTbl.cells.find(
                (tc) => tc.row === cell.row && tc.col === cell.col && tc.text === cell.text
              );
              if (!match || match.english === undefined || match.english === cell.english) {
                return cell;
              }
              tableChanged = true;
              changed = true;
              return { ...cell, english: match.english };
            });
            return tableChanged ? rebuildTableDerived({ ...curTbl, cells: nextCells }) : curTbl;
          });
          if (!changed) return d;
          return {
            ...d,
            pages: {
              ...d.pages,
              [targetPage]: {
                ...pg,
                tables: mergedTables,
              },
            },
          };
        });
      });
    };

    if (activeProvider.isOffline) {
      runTableTranslation();
    } else {
      timerId = setTimeout(runTableTranslation, EXTERNAL_TRANSLATION_DEBOUNCE_MS);
    }

    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tablesTranslationKey, activeProvider]);

  const markdownOut = buildMarkdown(
    activeDoc?.name || "Document",
    activeDoc?.currentPage || 1,
    activeDocType,
    activeFields,
    activeLines,
    activeTables,
    translatedText
  );
  const jsonOut = buildExportJson({
    file: activeDoc?.name || null,
    page: activeDoc?.currentPage || 1,
    pageCount: activeDoc?.pageCount || 1,
    documentType: activeDocType,
    fields: activeFields,
    tables: activeTables,
    lines: activeLines,
    translationProvider: translationStatus.providerId,
    translatedText,
  });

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
            tables={activeTables}
            fields={activeFields}
            pageCount={activeDoc?.pageCount ?? 1}
            currentPage={activeDoc?.currentPage ?? 1}
            rotation={activeRotation}
            deskewAngle={activeDeskewAngle}
            isRunning={isScanning}
            statusText={activeDoc?.statusText ?? ""}
            blurBoost={blurBoost}
            onToggleBlurBoost={() => {
              const next = !blurBoost;
              setBlurBoost(next);
              if (activeDoc) {
                scanPage(activeDoc.id, activeDoc.file, activeDoc.currentPage, next, activeDocType, activeRotation, notebookMode);
              }
            }}
            notebookMode={notebookMode}
            onToggleNotebookMode={() => {
              const next = !notebookMode;
              setNotebookMode(next);
              if (activeDoc) {
                scanPage(activeDoc.id, activeDoc.file, activeDoc.currentPage, blurBoost, activeDocType, activeRotation, next);
              }
            }}
            onRotate={handleRotatePage}
            onFileSelected={(file) => handleFilesAdded([file])}
            onPageChange={handlePageChange}
            onAssignLineToField={handleAssignLineToField}
            onRescan={() => {
              if (activeDoc) {
                scanPage(activeDoc.id, activeDoc.file, activeDoc.currentPage, blurBoost, activeDocType, activeRotation, notebookMode);
              }
            }}
          />
        </section>

        {/* RIGHT PANE: Side OCR Output (Fields | Tables | Text | Markdown | JSON | Certificate) */}
        <section className="lg:col-span-7 min-h-[52vh] lg:min-h-0 lg:h-full flex flex-col bg-[#F3EFE8] rounded-2xl border border-[#DFD8CC] overflow-hidden">
          {/* Segmented Output Tabs */}
          <div className="no-print shrink-0 px-2.5 py-2 bg-[#EBE5DC] border-b border-[#DFD8CC] flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 overflow-x-auto">
              {(
                [
                  ["fields", "Fields"],
                  ["tables", activeTables.length ? `Tables (${activeTables.length})` : "Tables"],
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
                  {externalEnabled && hasValidExternalEndpoint
                    ? translationStatus.usedFallback
                      ? `Fallback to offline glossary (${translationStatus.error || "provider error"})`
                      : "Snapped places, names, B.S. dates & NPR amounts are locked before sending"
                    : externalEnabled && externalEndpoint.trim()
                    ? "Enter a complete http:// or https:// URL (offline glossary active)"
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
              <div className="h-full overflow-y-auto">
                <FieldEditor fields={activeFields} onChangeField={handleChangeField} />
                {activeTables.length > 0 && (
                  <div className="px-3 pb-3">
                    <div className="px-2 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#B84228]">
                      Detected Tables ({activeTables.length})
                    </div>
                    <TablePreview
                      tables={activeTables}
                      compact
                      onChangeTableCell={handleChangeTableCell}
                    />
                  </div>
                )}
              </div>
            )}

            {tab === "tables" && (
              <TablePreview tables={activeTables} onChangeTableCell={handleChangeTableCell} />
            )}

            {(tab === "text" || tab === "markdown" || tab === "json") && (
              <pre className="h-full overflow-auto p-3.5 text-xs leading-relaxed font-mono text-[#191C20] whitespace-pre-wrap break-words select-all">
                {activeRawContent || "Open an image or PDF to extract text."}
              </pre>
            )}

            {tab === "certificate" && (
              <CertificatePreview
                docType={activeDocType}
                fields={activeFields}
                tables={activeTables}
              />
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
