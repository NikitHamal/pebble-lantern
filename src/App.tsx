import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Check, Copy, Download, FileText, Languages, Plus, Trash2 } from "lucide-react";
import {
  DOC_META,
  createEmptyFields,
  type DocType,
  type ExtractedField,
} from "./lib/docMeta";
import type {
  DatasetExportSelection,
  ExportPageFailure,
  ExportPageInput,
  FieldEditDiff,
} from "./lib/datasetExport";
import type { DatasetItemCounts } from "./lib/datasetCounts";
import type { TranslationProvider } from "./lib/translator";
import {
  collectEntitiesFromFields,
  computeEntitySignature,
  computeTableCellProvenance,
  computeTablesTranslationFingerprint,
  computeTranslationFingerprint,
  createFrameLineBatcher,
  createTableTranslationController,
  createTranslationController,
  extractCanonicalProseText,
  isValidHttpUrl,
  mergeTranslatedTables,
  type OutputTab,
  type TableTranslationController,
  type TextViewMode,
  type TranslationController,
} from "./lib/translationGate";
import type { ExportPageData, ExportScope } from "./lib/export";
import type { CertificatePageInput } from "./lib/fieldMerge";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { canvasToBlobUrl, collectBlobUrls, revokeRemovedBlobUrls } from "./lib/blobPreview";
import { ocrClient, type LineResult, type TableResult } from "./lib/ocrClient";
import { boundedSize, LIMITS, validateFile } from "./lib/limits";
import {
  PdfDocumentCache,
  evictOldestPreparedCanvases,
  getMatchingPreparedCanvas,
  preparedCanvasKey,
  releaseAllPreparedCanvases,
  releasePreparedDocCanvases,
  storePreparedCanvasEntry,
  type PreparedCanvasEntry,
} from "./lib/pagePreparationCache";
import { nextPageRotation, rotateCanvas90, type PageRotation } from "./lib/pageRotation";
import type { PageTranslationCoordinator } from "./lib/translationPipeline";
import {
  ensureTableCells,
  rebuildTableDerived,
  resolveColumnHeaderContext,
  updateTableCell,
} from "./lib/table";
import { ScanCanvas } from "./components/ScanCanvas";
import type { TableCellEditPatch } from "./components/TablePreview";

const FieldEditor = React.lazy(() =>
  import("./components/FieldEditor").then((m) => ({ default: m.FieldEditor }))
);
const CertificatePreview = React.lazy(() =>
  import("./components/CertificatePreview").then((m) => ({ default: m.CertificatePreview }))
);
const TablePreview = React.lazy(() =>
  import("./components/TablePreview").then((m) => ({ default: m.TablePreview }))
);
const DatasetExportDialog = React.lazy(() =>
  import("./components/DatasetExportDialog").then((m) => ({ default: m.DatasetExportDialog }))
);

const OFFLINE_PROVIDER_ID = "offline-glossary";
const EXTERNAL_PROVIDER_ID = "custom-http";
const EXTERNAL_PROVIDER_NAME = "Custom Translation Endpoint";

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
  suppressStamps: boolean;
  snappedCount: number;
  avgConfidence: number;
  elapsedMs: number;
  translatedText?: string;
  translationProviderId?: string;
  translationUsedFallback?: boolean;
  translationError?: string;
  translationFingerprint?: string;
  tablesTranslationFingerprint?: string;
}

const MAX_CACHED_RAW_CANVASES = 12;

interface PageTranslationPatch {
  translatedText: string;
  translationProviderId: string;
  translationUsedFallback: boolean;
  translationError?: string;
  translationFingerprint: string;
}

function parsePageKey(pageKey: string | null): { docId: string; pageNum: number } | null {
  if (!pageKey) return null;
  const sep = pageKey.lastIndexOf(":");
  if (sep <= 0) return null;
  const docId = pageKey.slice(0, sep);
  const pageNum = Number(pageKey.slice(sep + 1));
  if (!docId || !Number.isInteger(pageNum) || pageNum < 1) return null;
  return { docId, pageNum };
}

function needsAllPagesExportPrep(doc: PacketDoc, providerKey: string): boolean {
  if (Object.keys(doc.pages).length < doc.pageCount) return true;
  for (const [pageKey, pg] of Object.entries(doc.pages)) {
    const prose = extractCanonicalProseText(pg);
    const expectedProseFp = computeTranslationFingerprint(prose, pg.fields, providerKey);
    if (pg.translatedText === undefined || pg.translationFingerprint !== expectedProseFp) {
      return true;
    }
    if (pg.tables.length > 0) {
      const distField = pg.fields.find((f) => f.key === "district");
      const district = distField?.english?.trim() || distField?.nepali?.trim() || undefined;
      const entitySignature = computeEntitySignature(collectEntitiesFromFields(pg.fields));
      const expectedTablesFp = computeTablesTranslationFingerprint({
        docId: doc.id,
        pageNum: Number(pageKey),
        tables: pg.tables,
        providerKey,
        district,
        entitySignature,
      });
      if (pg.tablesTranslationFingerprint !== expectedTablesFp) {
        return true;
      }
    }
  }
  return false;
}

function buildDocExportPages(pages: Record<number, PageCache>): ExportPageData[] {
  return Object.entries(pages)
    .map(([pageKey, pg]): ExportPageData => ({
      page: Number(pageKey),
      documentType: pg.docType,
      fields: pg.fields,
      tables: pg.tables,
      lines: pg.lines,
      plainText: pg.plainText,
      translationProvider: pg.translationProviderId,
      translatedText: pg.translatedText,
    }))
    .sort((a, b) => a.page - b.page);
}

function buildDocCertificatePages(pages: Record<number, PageCache>): CertificatePageInput[] {
  return Object.entries(pages)
    .map(([pageKey, pg]): CertificatePageInput => ({
      page: Number(pageKey),
      docType: pg.docType,
      fields: pg.fields,
      tables: pg.tables,
    }))
    .sort((a, b) => a.page - b.page);
}

const EMPTY_DATASET_ITEM_COUNTS: DatasetItemCounts = {
  verified: 0,
  hard: 0,
  verifiedFields: 0,
  verifiedTableCells: 0,
  ambiguousEdits: 0,
  droppedLines: 0,
  reviewLines: 0,
};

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
  liveDeskewAngle: number;
}

const DOC_TYPES: DocType[] = ["citizenship", "lalpurja", "tax_receipt", "tax_clearance"];

function hydrateTablesOffline(
  tables: TableResult[],
  fields: readonly ExtractedField[],
  normalizeCell: typeof import("./lib/translator").normalizeTableCellOffline
): TableResult[] {
  if (!tables.length) return tables;
  const distField = fields.find((f) => f.key === "district");
  const district = distField?.english?.trim() || distField?.nepali?.trim() || undefined;
  const entities = collectEntitiesFromFields(fields);
  const entitySignature = computeEntitySignature(entities);

  return tables.map((tbl) => {
    const cells = ensureTableCells(tbl);
    const hydratedCells = cells.map((cell) => {
      if (cell.englishOverridden && cell.english !== undefined) return cell;
      const header = resolveColumnHeaderContext(cells, cell.row, cell.col);
      return {
        ...cell,
        english: normalizeCell(cell.text, { district, header, entities }),
        translationProvenance: computeTableCellProvenance({
          providerKey: OFFLINE_PROVIDER_ID,
          district,
          entitySignature,
          header,
          text: cell.text,
        }),
      };
    });
    return rebuildTableDerived({ ...tbl, cells: hydratedCells });
  });
}

async function renderPageCanvasOnly(
  docId: string,
  file: File,
  pdfCache: PdfDocumentCache,
  pageNumber = 1,
  rotation: PageRotation = 0
): Promise<{
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
  pageCount: number;
  rotation: PageRotation;
}> {
  validateFile(file);

  let sourceCanvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null;
  let pageCount = 1;

  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const pdf = await pdfCache.getDocument(docId, file);
    pageCount = pdf.numPages;
    if (pageCount > LIMITS.pages) {
      throw new Error(`This PDF exceeds ${LIMITS.pages} pages. Split it into smaller documents.`);
    }
    const clampedPage = Math.max(1, Math.min(pageNumber, pageCount));
    let page: PDFPageProxy | null = null;
    try {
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

  const rotatedCanvas = rotateCanvas90(sourceCanvas, rotation);
  if (rotatedCanvas !== sourceCanvas) {
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
  }
  return {
    canvas: rotatedCanvas,
    w: rotatedCanvas.width,
    h: rotatedCanvas.height,
    pageCount,
    rotation,
  };
}

async function renderPageToCanvas(
  docId: string,
  file: File,
  pdfCache: PdfDocumentCache,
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
}> {
  const { canvas: rotatedCanvas, pageCount } = await renderPageCanvasOnly(
    docId,
    file,
    pdfCache,
    pageNumber,
    rotation
  );
  const rotatedCtx = rotatedCanvas.getContext("2d", { willReadFrequently: true });
  if (!rotatedCtx) {
    rotatedCanvas.width = 0;
    rotatedCanvas.height = 0;
    throw new Error("Failed to acquire 2D canvas context.");
  }
  const url = await canvasToBlobUrl(rotatedCanvas, "image/jpeg", 0.9);
  try {
    const imgData = rotatedCtx.getImageData(0, 0, rotatedCanvas.width, rotatedCanvas.height);
    return {
      canvas: rotatedCanvas,
      rgba: imgData.data.buffer,
      url,
      w: rotatedCanvas.width,
      h: rotatedCanvas.height,
      pageCount,
      rotation,
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    rotatedCanvas.width = 0;
    rotatedCanvas.height = 0;
    throw err;
  }
}

const TRANSLATOR_ENABLED_STORAGE_KEY = "pebble-lantern:externalTranslatorEnabled";
const TRANSLATOR_ENDPOINT_STORAGE_KEY = "pebble-lantern:externalTranslatorEndpoint";
const TRANSLATOR_API_KEY_SESSION_KEY = "pebble-lantern:externalTranslatorApiKey";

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
  const [suppressStamps, setSuppressStamps] = useState(true);
  const suppressStampsRef = useRef(suppressStamps);
  suppressStampsRef.current = suppressStamps;
  const [copiedCode, setCopiedCode] = useState(false);
  const [isExportingDataset, setIsExportingDataset] = useState(false);
  const [showDatasetExportDialog, setShowDatasetExportDialog] = useState(false);
  const [exportFailedPages, setExportFailedPages] = useState<ExportPageFailure[]>([]);
  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [batchScanningDocId, setBatchScanningDocId] = useState<string | null>(null);
  const [isPreparingExport, setIsPreparingExport] = useState(false);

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
  const [translationStatus, setTranslationStatus] = useState<{
    providerId: string;
    usedFallback: boolean;
    error?: string;
    loading: boolean;
  }>({ providerId: OFFLINE_PROVIDER_ID, usedFallback: false, loading: false });
  const [textViewMode, setTextViewMode] = useState<TextViewMode>("translated");

  const hasValidExternalEndpoint = isValidHttpUrl(externalEndpoint);

  const activeProviderKey = useMemo(() => {
    const endpoint = externalEndpoint.trim();
    if (externalEnabled && hasValidExternalEndpoint) {
      return `http:${endpoint}:${externalApiKey.trim()}`;
    }
    return OFFLINE_PROVIDER_ID;
  }, [externalEnabled, hasValidExternalEndpoint, externalEndpoint, externalApiKey]);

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

  const activeProvider: TranslationProvider = useMemo(() => {
    if (externalEnabled && hasValidExternalEndpoint) {
      const endpointUrl = externalEndpoint.trim();
      const apiKey = externalApiKey.trim() || undefined;
      return {
        id: EXTERNAL_PROVIDER_ID,
        name: EXTERNAL_PROVIDER_NAME,
        isOffline: false,
        translate: async (text, options) => {
          const { createHttpTranslationProvider } = await import("./lib/translator");
          return createHttpTranslationProvider({ endpointUrl, apiKey }).translate(text, options);
        },
      };
    }
    return {
      id: OFFLINE_PROVIDER_ID,
      name: "Offline Legal Glossary",
      isOffline: true,
      translate: async (text, options) => {
        const { defaultOfflineTranslator } = await import("./lib/translator");
        return defaultOfflineTranslator.translate(text, options);
      },
    };
  }, [externalEnabled, hasValidExternalEndpoint, externalEndpoint, externalApiKey]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const rawCanvasesRef = useRef<Map<string, PreparedCanvasEntry>>(new Map());
  const pdfCacheRef = useRef<PdfDocumentCache>(new PdfDocumentCache());
  const scanTokenRef = useRef(0);
  const packetRef = useRef<PacketDoc[]>(packet);
  packetRef.current = packet;
  const activeProviderRef = useRef<TranslationProvider>(activeProvider);
  activeProviderRef.current = activeProvider;
  const translatorModRef = useRef<typeof import("./lib/translator") | null>(null);
  const activeProviderKeyRef = useRef<string>(activeProviderKey);
  activeProviderKeyRef.current = activeProviderKey;
  const translationCoordinatorRef = useRef<PageTranslationCoordinator | null>(null);
  const translationCoordinatorPromiseRef = useRef<Promise<PageTranslationCoordinator> | null>(null);
  const getTranslationCoordinator = useCallback((): Promise<PageTranslationCoordinator> => {
    if (translationCoordinatorRef.current) {
      return Promise.resolve(translationCoordinatorRef.current);
    }
    if (!translationCoordinatorPromiseRef.current) {
      translationCoordinatorPromiseRef.current = import("./lib/translationPipeline").then((mod) => {
        const coord = mod.createPageTranslationCoordinator();
        translationCoordinatorRef.current = coord;
        return coord;
      });
    }
    return translationCoordinatorPromiseRef.current;
  }, []);
  const batchCancelRef = useRef<Set<string>>(new Set());
  const batchAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const exportAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const mountedRef = useRef(true);
  const prevBlobUrlsRef = useRef<Set<string>>(new Set());
  const activeDoc = packet.find((d) => d.id === activeId) || packet[0] || null;
  const activePageCache = activeDoc ? activeDoc.pages[activeDoc.currentPage] ?? null : null;

  const fallbackFields = useMemo(() => createEmptyFields(defaultDocType), [defaultDocType]);
  const activeDocType = activePageCache?.docType ?? defaultDocType;
  const activeFields = activePageCache?.fields ?? draftFieldsByType[defaultDocType] ?? fallbackFields;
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
  const activeDeskewAngle =
    activeDoc !== null && activeDoc.scanningPage === activeDoc.currentPage
      ? activeDoc.liveDeskewAngle
      : activePageCache?.deskewAngle ?? 0;
  const isScanning = activeDoc !== null && activeDoc.scanningPage !== null;

  useEffect(() => {
    const canvases = rawCanvasesRef.current;
    const pdfCache = pdfCacheRef.current;
    const batchControllers = batchAbortControllersRef.current;
    const exportControllers = exportAbortControllersRef.current;
    return () => {
      ocrClient.cancel();
      for (const ctrl of batchControllers.values()) ctrl.abort();
      batchControllers.clear();
      for (const ctrl of exportControllers.values()) ctrl.abort();
      exportControllers.clear();
      translationCoordinatorRef.current?.abortAll();
      releaseAllPreparedCanvases(canvases);
      void pdfCache.releaseAll();
    };
  }, []);

  useEffect(() => {
    return ocrClient.subscribeCache(() => {});
  }, []);

  const storeRawCanvas = useCallback((docId: string, pageNum: number, entry: PreparedCanvasEntry) => {
    const key = preparedCanvasKey(docId, pageNum);
    storePreparedCanvasEntry(rawCanvasesRef.current, docId, pageNum, entry);
    // Refresh insertion order for LRU eviction
    const current = rawCanvasesRef.current.get(key);
    if (current) {
      rawCanvasesRef.current.delete(key);
      rawCanvasesRef.current.set(key, current);
    }
    evictOldestPreparedCanvases(rawCanvasesRef.current, MAX_CACHED_RAW_CANVASES, key);
  }, []);

  const releaseDocCanvases = useCallback((docId: string) => {
    releasePreparedDocCanvases(rawCanvasesRef.current, docId);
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

  const translateAndCachePage = useCallback(
    async (
      docId: string,
      pageNum: number,
      canonicalProseText: string,
      fields: readonly ExtractedField[],
      provider: TranslationProvider,
      providerKey: string,
      signal?: AbortSignal
    ): Promise<PageTranslationPatch | null> => {
      const fingerprint = computeTranslationFingerprint(canonicalProseText, fields, providerKey);
      const existing = packetRef.current.find((d) => d.id === docId)?.pages[pageNum];
      if (existing && existing.translationFingerprint === fingerprint && existing.translatedText !== undefined) {
        return {
          translatedText: existing.translatedText,
          translationProviderId: existing.translationProviderId ?? provider.id,
          translationUsedFallback: Boolean(existing.translationUsedFallback),
          translationError: existing.translationError,
          translationFingerprint: fingerprint,
        };
      }

      if (!canonicalProseText.trim()) {
        const patch: PageTranslationPatch = {
          translatedText: "",
          translationProviderId: provider.id,
          translationUsedFallback: false,
          translationError: undefined,
          translationFingerprint: fingerprint,
        };
        updateDoc(docId, (d) => {
          const pg = d.pages[pageNum];
          if (!pg) return d;
          return {
            ...d,
            pages: {
              ...d.pages,
              [pageNum]: {
                ...pg,
                ...patch,
              },
            },
          };
        });
        return patch;
      }

      const entities = collectEntitiesFromFields(fields);
      const coordinator = await getTranslationCoordinator();
      const res = await coordinator.translate({
        docId,
        pageNum,
        fingerprint,
        text: canonicalProseText,
        provider,
        entities,
        signal,
      });
      if (signal?.aborted || !mountedRef.current) return null;

      const patch: PageTranslationPatch = {
        translatedText: res.text,
        translationProviderId: res.providerId,
        translationUsedFallback: res.usedFallback,
        translationError: res.error,
        translationFingerprint: fingerprint,
      };
      updateDoc(docId, (d) => {
        const pg = d.pages[pageNum];
        if (!pg) return d;
        return {
          ...d,
          pages: {
            ...d.pages,
            [pageNum]: {
              ...pg,
              ...patch,
            },
          },
        };
      });
      return patch;
    },
    [updateDoc]
  );

  const translateAndCachePageTables = useCallback(
    async (
      docId: string,
      pageNum: number,
      pageSnapshot: PageCache,
      provider: TranslationProvider,
      providerKey: string,
      signal?: AbortSignal
    ): Promise<PageCache> => {
      if (!pageSnapshot.tables.length) return pageSnapshot;
      const distField = pageSnapshot.fields.find((f) => f.key === "district");
      const district = distField?.english?.trim() || distField?.nepali?.trim() || undefined;
      const entities = collectEntitiesFromFields(pageSnapshot.fields);
      const entitySignature = computeEntitySignature(entities);
      const tablesFingerprint = computeTablesTranslationFingerprint({
        docId,
        pageNum,
        tables: pageSnapshot.tables,
        providerKey,
        district,
        entitySignature,
      });
      if (pageSnapshot.tablesTranslationFingerprint === tablesFingerprint) {
        return pageSnapshot;
      }

      const mod = translatorModRef.current ?? (await import("./lib/translator"));
      translatorModRef.current = mod;
      const res = await mod.translateTables(pageSnapshot.tables, provider, {
        entities,
        district,
        signal,
      });
      if (signal?.aborted || !mountedRef.current) return pageSnapshot;

      const mergeProvenance = {
        providerKey: res.usedFallback ? OFFLINE_PROVIDER_ID : providerKey,
        district,
        entitySignature,
      };
      const nextFp = !res.usedFallback ? tablesFingerprint : pageSnapshot.tablesTranslationFingerprint;
      const { tables: mergedSnapshotTables } = mergeTranslatedTables(
        pageSnapshot.tables,
        res.tables,
        mergeProvenance
      );
      let updatedPage: PageCache = {
        ...pageSnapshot,
        tables: mergedSnapshotTables,
        ...(nextFp ? { tablesTranslationFingerprint: nextFp } : {}),
      };
      updateDoc(docId, (d) => {
        const pg = d.pages[pageNum];
        if (!pg) return d;
        const { tables: mergedTables, changed } = mergeTranslatedTables(
          pg.tables,
          res.tables,
          mergeProvenance
        );
        const pgNextFp = !res.usedFallback ? tablesFingerprint : pg.tablesTranslationFingerprint;
        if (!changed && pg.tablesTranslationFingerprint === pgNextFp) return d;
        const nextPg: PageCache = {
          ...pg,
          tables: changed ? mergedTables : pg.tables,
          ...(pgNextFp ? { tablesTranslationFingerprint: pgNextFp } : {}),
        };
        updatedPage = nextPg;
        return {
          ...d,
          pages: {
            ...d.pages,
            [pageNum]: nextPg,
          },
        };
      });
      return updatedPage;
    },
    [updateDoc]
  );

  const scanPage = useCallback(
    async (
      docId: string,
      file: File,
      pageNum: number,
      boost: boolean,
      forcedType?: DocType,
      rotation: PageRotation = 0,
      notebook = false,
      options?: {
        preserveCurrentPage?: boolean;
        statusPrefix?: string;
        skipTranslation?: boolean;
        onPageScanned?: (pageNumber: number, page: PageCache) => void;
      }
    ): Promise<boolean> => {
      const preserveCurrentPage = Boolean(options?.preserveCurrentPage);
      const prefix = options?.statusPrefix ? `${options.statusPrefix} · ` : "";
      const myToken = ++scanTokenRef.current;
      const isStale = () =>
        !mountedRef.current ||
        scanTokenRef.current !== myToken ||
        !packetRef.current.some((d) => d.id === docId);

      updateDoc(docId, (d) => ({
        ...d,
        currentPage: preserveCurrentPage ? d.currentPage : pageNum,
        scanningPage: pageNum,
        rotations: { ...d.rotations, [pageNum]: rotation },
        statusText: `${prefix}Preparing page ${pageNum}…`,
        ...(preserveCurrentPage && d.currentPage !== pageNum
          ? {}
          : { liveLines: [], liveTables: [] }),
      }));

      let createdUrl: string | null = null;
      let storedInPages = false;
      try {
        let currentUrl: string;
        let currentW: number;
        let currentH: number;
        let pageCount: number;
        let clampedPage: number;
        let currentDeskewAngle: number;
        let rgba: ArrayBuffer;
        let shouldDeskew: boolean;

        const cachedEntry = getMatchingPreparedCanvas(rawCanvasesRef.current, docId, pageNum, rotation);
        if (cachedEntry) {
          const cachedCtx = cachedEntry.canvas.getContext("2d", { willReadFrequently: true });
          if (!cachedCtx) throw new Error("Failed to acquire 2D canvas context.");
          let previewUrl = cachedEntry.imageUrl;
          if (!previewUrl || !prevBlobUrlsRef.current.has(previewUrl)) {
            previewUrl = await canvasToBlobUrl(cachedEntry.canvas, "image/jpeg", 0.9);
            if (isStale()) {
              if (previewUrl.startsWith("blob:")) URL.revokeObjectURL(previewUrl);
              return false;
            }
            cachedEntry.imageUrl = previewUrl;
          }
          rgba = cachedCtx.getImageData(0, 0, cachedEntry.w, cachedEntry.h).data.buffer;
          currentUrl = previewUrl;
          currentW = cachedEntry.w;
          currentH = cachedEntry.h;
          pageCount = cachedEntry.pageCount;
          clampedPage = Math.max(1, Math.min(pageNum, pageCount));
          currentDeskewAngle = cachedEntry.deskewAngle;
          shouldDeskew = !cachedEntry.deskewed;
        } else {
          const rendered = await renderPageToCanvas(docId, file, pdfCacheRef.current, pageNum, rotation);
          createdUrl = rendered.url;
          if (isStale()) {
            if (rendered.url.startsWith("blob:")) URL.revokeObjectURL(rendered.url);
            rendered.canvas.width = 0;
            rendered.canvas.height = 0;
            return false;
          }
          pageCount = rendered.pageCount;
          clampedPage = Math.max(1, Math.min(pageNum, pageCount));
          currentUrl = rendered.url;
          currentW = rendered.w;
          currentH = rendered.h;
          currentDeskewAngle = 0;
          rgba = rendered.rgba;
          shouldDeskew = true;
          storeRawCanvas(docId, clampedPage, {
            canvas: rendered.canvas,
            imageUrl: rendered.url,
            w: rendered.w,
            h: rendered.h,
            pageCount: rendered.pageCount,
            rotation: rendered.rotation,
            deskewAngle: 0,
            deskewed: false,
          });
        }

        updateDoc(docId, (d) => ({
          ...d,
          pageCount,
          currentPage: preserveCurrentPage ? d.currentPage : clampedPage,
          ...(preserveCurrentPage && d.currentPage !== clampedPage
            ? {}
            : {
                liveImageUrl: currentUrl,
                liveImageSize: { w: currentW, h: currentH },
                liveDeskewAngle: currentDeskewAngle,
              }),
          statusText:
            Math.abs(currentDeskewAngle) >= 0.5
              ? `${prefix}Deskewed ${currentDeskewAngle > 0 ? "-" : "+"}${Math.abs(currentDeskewAngle).toFixed(1)}° · Recognizing text…`
              : `${prefix}Recognizing text…`,
        }));

        const stamps = suppressStampsRef.current;
        const docParsersPromise = import("./lib/docParsers");
        const translatorPromise = import("./lib/translator");
        let finishedPage: PageCache | null = null;
        await new Promise<void>((resolve, reject) => {
          const lineBatcher = createFrameLineBatcher({
            onCommit: (snapshot) => {
              if (isStale()) return;
              updateDoc(docId, (d) =>
                preserveCurrentPage && d.currentPage !== clampedPage
                  ? d
                  : { ...d, liveLines: snapshot }
              );
            },
          });
          const streamedTables: TableResult[] = [];
          let pendingPrepared: Promise<void> = Promise.resolve();

          ocrClient.run(
            { rgba, width: currentW, height: currentH, blurBoost: boost },
            notebook ? "notebook" : "auto",
            {
              onStatus: (text) => {
                if (isStale()) return;
                updateDoc(docId, (d) => ({ ...d, statusText: `${prefix}${text}` }));
              },
              onPrepared: (prepared) => {
                pendingPrepared = pendingPrepared.then(async () => {
                  if (isStale()) return;
                  const deskewCanvasEl = document.createElement("canvas");
                  deskewCanvasEl.width = prepared.width;
                  deskewCanvasEl.height = prepared.height;
                  const deskewCtx = deskewCanvasEl.getContext("2d", { willReadFrequently: true });
                  if (!deskewCtx) {
                    deskewCanvasEl.width = 0;
                    deskewCanvasEl.height = 0;
                    return;
                  }
                  deskewCtx.putImageData(
                    new ImageData(new Uint8ClampedArray(prepared.rgba), prepared.width, prepared.height),
                    0,
                    0
                  );
                  const deskewedUrl = await canvasToBlobUrl(deskewCanvasEl, "image/jpeg", 0.9);
                  if (isStale()) {
                    if (deskewedUrl.startsWith("blob:")) URL.revokeObjectURL(deskewedUrl);
                    deskewCanvasEl.width = 0;
                    deskewCanvasEl.height = 0;
                    return;
                  }
                  currentUrl = deskewedUrl;
                  createdUrl = deskewedUrl;
                  currentW = prepared.width;
                  currentH = prepared.height;
                  currentDeskewAngle = prepared.deskewAngle;
                  storeRawCanvas(docId, clampedPage, {
                    canvas: deskewCanvasEl,
                    imageUrl: deskewedUrl,
                    w: prepared.width,
                    h: prepared.height,
                    pageCount,
                    rotation,
                    deskewAngle: prepared.deskewAngle,
                    deskewed: true,
                  });
                  const prepParts: string[] = [];
                  if (prepared.cropped) prepParts.push("Cropped sheet");
                  if (prepared.coarseRotation) prepParts.push(`Rotated ${prepared.coarseRotation}°`);
                  if (Math.abs(prepared.deskewAngle) >= 0.5) {
                    prepParts.push(
                      `Deskewed ${prepared.deskewAngle > 0 ? "-" : "+"}${Math.abs(prepared.deskewAngle).toFixed(1)}°`
                    );
                  }
                  const prepSummary = prepParts.length > 0 ? `${prepParts.join(" · ")} · ` : "";
                  updateDoc(docId, (d) => ({
                    ...d,
                    ...(preserveCurrentPage && d.currentPage !== clampedPage
                      ? {}
                      : {
                          liveImageUrl: deskewedUrl,
                          liveImageSize: { w: prepared.width, h: prepared.height },
                          liveDeskewAngle: prepared.deskewAngle,
                        }),
                    statusText: `${prefix}${prepSummary}Recognizing text…`,
                  }));
                });
              },
              onLine: (line) => {
                if (isStale()) return;
                lineBatcher.push(line);
              },
              onLines: (lines) => {
                if (isStale()) return;
                lineBatcher.pushMany(lines);
              },
              onTable: (table) => {
                if (isStale()) return;
                streamedTables.push(table);
                updateDoc(docId, (d) =>
                  preserveCurrentPage && d.currentPage !== clampedPage
                    ? d
                    : { ...d, liveTables: [...streamedTables] }
                );
              },
              onDone: (finalLines, finalTables, plainText, totalMs, _cached, droppedLines, proseText) => {
                lineBatcher.cancel();
                void pendingPrepared
                  .then(async () => {
                    if (isStale()) {
                      resolve();
                      return;
                    }
                    const [{ parseDocument }, translatorMod] = await Promise.all([
                      docParsersPromise,
                      translatorPromise,
                    ]);
                    translatorModRef.current = translatorMod;
                    if (isStale()) {
                      resolve();
                      return;
                    }
                    const entry = rawCanvasesRef.current.get(preparedCanvasKey(docId, clampedPage));
                    if (entry && entry.rotation === rotation) {
                      entry.deskewed = true;
                      entry.deskewAngle = currentDeskewAngle;
                      entry.imageUrl = currentUrl;
                    }
                    const parsed = parseDocument(finalLines, forcedType, finalTables);
                    const hydratedTables = hydrateTablesOffline(
                      finalTables,
                      parsed.fields,
                      translatorMod.normalizeTableCellOffline
                    );
                    const hydratedDistField = parsed.fields.find((f) => f.key === "district");
                    const hydratedDistrict =
                      hydratedDistField?.english?.trim() || hydratedDistField?.nepali?.trim() || undefined;
                    const hydratedEntitySignature = computeEntitySignature(
                      collectEntitiesFromFields(parsed.fields)
                    );
                    const tablesTranslationFingerprint = computeTablesTranslationFingerprint({
                      docId,
                      pageNum: clampedPage,
                      tables: hydratedTables,
                      providerKey: OFFLINE_PROVIDER_ID,
                      district: hydratedDistrict,
                      entitySignature: hydratedEntitySignature,
                    });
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
                      imageUrl: currentUrl,
                      imageSize: { w: currentW, h: currentH },
                      rotation,
                      deskewAngle: currentDeskewAngle,
                      lines: finalLines,
                      droppedLines,
                      tables: hydratedTables,
                      plainText: fallbackPlain,
                      proseText: derivedProse,
                      docType: parsed.docType,
                      fields: parsed.fields,
                      editDiffs: [],
                      blurBoost: boost,
                      suppressRedMarks: notebook,
                      suppressStamps: stamps,
                      snappedCount: parsed.snappedCount,
                      avgConfidence: parsed.avgConfidence,
                      elapsedMs: totalMs,
                      ...(tablesTranslationFingerprint ? { tablesTranslationFingerprint } : {}),
                    };
                    finishedPage = pageData;
                    storedInPages = true;
                    updateDoc(docId, (d) => ({
                      ...d,
                      pages: { ...d.pages, [clampedPage]: pageData },
                      scanningPage: null,
                      statusText: `${prefix}${finalLines.length} lines${finalTables.length ? ` · ${finalTables.length} ${finalTables.length === 1 ? "table" : "tables"}` : ""} · ${(totalMs / 1000).toFixed(1)}s`,
                    }));
                    resolve();
                  })
                  .catch(reject);
              },
              onError: (msg) => {
                lineBatcher.cancel();
                if (isStale()) {
                  resolve();
                  return;
                }
                reject(new Error(msg));
              },
            },
            {
              denoise: true,
              suppressStamps: stamps,
              deskew: shouldDeskew,
              blurBoost: boost,
            }
          );
        });

        if (finishedPage && mountedRef.current) {
          const pg = finishedPage as PageCache;
          options?.onPageScanned?.(clampedPage, pg);
          if (preserveCurrentPage && !options?.skipTranslation) {
            await translateAndCachePage(
              docId,
              clampedPage,
              extractCanonicalProseText(pg),
              pg.fields,
              activeProviderRef.current,
              activeProviderKeyRef.current
            );
          }
        }
        return storedInPages;
      } catch (err: unknown) {
        if (createdUrl && !storedInPages && preserveCurrentPage && createdUrl.startsWith("blob:")) {
          URL.revokeObjectURL(createdUrl);
        }
        if (isStale()) return false;
        const msg = err instanceof Error ? err.message : String(err);
        updateDoc(docId, (d) => ({
          ...d,
          scanningPage: null,
          liveImageUrl: d.pages[d.currentPage]?.imageUrl ?? d.liveImageUrl,
          statusText: msg,
        }));
        return false;
      }
    },
    [storeRawCanvas, translateAndCachePage, updateDoc]
  );

  const handleCancelBatchScan = useCallback(
    (docId: string) => {
      batchCancelRef.current.add(docId);
      batchAbortControllersRef.current.get(docId)?.abort();
      updateDoc(docId, (d) => ({
        ...d,
        statusText: "Cancelling after current page…",
      }));
    },
    [updateDoc]
  );

  const scanAllRemainingPages = useCallback(
    async (docId: string): Promise<boolean> => {
      const initialDoc = packetRef.current.find((d) => d.id === docId);
      if (!initialDoc) return false;

      const unscanned: number[] = [];
      for (let p = 1; p <= initialDoc.pageCount; p++) {
        if (!initialDoc.pages[p]) unscanned.push(p);
      }
      if (unscanned.length === 0) return true;

      batchCancelRef.current.delete(docId);
      batchAbortControllersRef.current.get(docId)?.abort();
      const batchController = new AbortController();
      batchAbortControllersRef.current.set(docId, batchController);
      const { DEFAULT_TRANSLATION_CONCURRENCY, createBoundedTaskPool } = await import(
        "./lib/translationPipeline"
      );
      const translationConcurrency = activeProviderRef.current.isOffline
        ? 1
        : DEFAULT_TRANSLATION_CONCURRENCY;
      const translationPool = createBoundedTaskPool(translationConcurrency);

      setBatchScanningDocId(docId);
      let cancelled = false;
      let failed = false;

      try {
        for (const pageNum of unscanned) {
          const currentDoc = packetRef.current.find((d) => d.id === docId);
          if (
            !mountedRef.current ||
            !currentDoc ||
            batchCancelRef.current.has(docId) ||
            batchController.signal.aborted
          ) {
            cancelled = true;
            break;
          }
          if (currentDoc.pages[pageNum]) continue;
          const rot = currentDoc.rotations[pageNum] ?? 0;
          const ok = await scanPage(
            docId,
            currentDoc.file,
            pageNum,
            blurBoost,
            undefined,
            rot,
            notebookMode,
            {
              preserveCurrentPage: true,
              skipTranslation: true,
              statusPrefix: `Scanning page ${pageNum}/${currentDoc.pageCount}`,
              onPageScanned: (scannedPageNum, pg) => {
                if (batchController.signal.aborted || batchCancelRef.current.has(docId)) return;
                const provider = activeProviderRef.current;
                const providerKey = activeProviderKeyRef.current;
                const canonicalProse = extractCanonicalProseText(pg);
                void translationPool
                  .enqueue(
                    () =>
                      translateAndCachePage(
                        docId,
                        scannedPageNum,
                        canonicalProse,
                        pg.fields,
                        provider,
                        providerKey,
                        batchController.signal
                      ),
                    batchController.signal
                  )
                  .catch(() => {
                    // Errors are handled via offline fallback inside translateTextWithProtection.
                  });
              },
            }
          );
          if (!ok) {
            failed = true;
            break;
          }
          if (batchCancelRef.current.has(docId) || batchController.signal.aborted) {
            cancelled = true;
            break;
          }
        }

        if (!cancelled && !failed && !batchController.signal.aborted && translationPool.pendingCount() > 0) {
          if (mountedRef.current) {
            updateDoc(docId, (d) => ({
              ...d,
              statusText: "Finishing translations…",
            }));
          }
          await translationPool.whenIdle();
          if (batchCancelRef.current.has(docId) || batchController.signal.aborted) {
            cancelled = true;
          }
        }
      } finally {
        if (batchAbortControllersRef.current.get(docId) === batchController) {
          batchAbortControllersRef.current.delete(docId);
        }
        batchCancelRef.current.delete(docId);
        if (mountedRef.current) {
          setBatchScanningDocId((prev) => (prev === docId ? null : prev));
          const latest = packetRef.current.find((d) => d.id === docId);
          if (latest) {
            const scannedCount = Object.keys(latest.pages).length;
            updateDoc(docId, (d) => ({
              ...d,
              statusText: cancelled
                ? `Scan cancelled · ${scannedCount}/${d.pageCount} pages scanned`
                : failed
                  ? d.statusText
                  : `All ${d.pageCount} pages scanned`,
            }));
          }
        }
      }

      const finalDoc = packetRef.current.find((d) => d.id === docId);
      return Boolean(
        !cancelled &&
          !failed &&
          finalDoc &&
          Object.keys(finalDoc.pages).length >= finalDoc.pageCount
      );
    },
    [blurBoost, notebookMode, scanPage, translateAndCachePage, updateDoc]
  );

  const ensureAllPagesReadyForExport = useCallback(
    async (docId: string): Promise<PacketDoc | null> => {
      if (isPreparingExport) return null;
      setIsPreparingExport(true);
      exportAbortControllersRef.current.get(docId)?.abort();
      const exportController = new AbortController();
      exportAbortControllersRef.current.set(docId, exportController);
      try {
        const completed = await scanAllRemainingPages(docId);
        if (!completed || exportController.signal.aborted || !mountedRef.current) return null;

        const doc = packetRef.current.find((d) => d.id === docId);
        if (!doc) return null;

        const provider = activeProviderRef.current;
        const providerKey = activeProviderKeyRef.current;
        const pageNumbers = Object.keys(doc.pages)
          .map(Number)
          .sort((a, b) => a - b);

        const tasks: Array<{
          pageNum: number;
          pageSnapshot: PageCache;
          canonicalProse: string;
          needsProse: boolean;
          needsTables: boolean;
        }> = [];
        for (const pageNum of pageNumbers) {
          const pg = doc.pages[pageNum];
          if (!pg) continue;
          const canonicalProse = extractCanonicalProseText(pg);
          const fingerprint = computeTranslationFingerprint(canonicalProse, pg.fields, providerKey);
          const needsProse =
            pg.translationFingerprint !== fingerprint || pg.translatedText === undefined;
          let needsTables = false;
          if (pg.tables.length > 0) {
            const distField = pg.fields.find((f) => f.key === "district");
            const district = distField?.english?.trim() || distField?.nepali?.trim() || undefined;
            const entitySignature = computeEntitySignature(collectEntitiesFromFields(pg.fields));
            const expectedTablesFp = computeTablesTranslationFingerprint({
              docId,
              pageNum,
              tables: pg.tables,
              providerKey,
              district,
              entitySignature,
            });
            needsTables = pg.tablesTranslationFingerprint !== expectedTablesFp;
          }
          if (needsProse || needsTables) {
            tasks.push({ pageNum, pageSnapshot: pg, canonicalProse, needsProse, needsTables });
          }
        }

        const updatedPages: Record<number, PageCache> = {};
        if (tasks.length > 0) {
          const { DEFAULT_TRANSLATION_CONCURRENCY, runWithConcurrency } = await import(
            "./lib/translationPipeline"
          );
          const concurrency = provider.isOffline ? 1 : DEFAULT_TRANSLATION_CONCURRENCY;
          const results = await runWithConcurrency(
            tasks,
            concurrency,
            async (task) => {
              let current = task.pageSnapshot;
              if (task.needsProse) {
                const patch = await translateAndCachePage(
                  docId,
                  task.pageNum,
                  task.canonicalProse,
                  task.pageSnapshot.fields,
                  provider,
                  providerKey,
                  exportController.signal
                );
                if (exportController.signal.aborted || !mountedRef.current) return null;
                if (patch) {
                  current = { ...current, ...patch };
                }
              }
              if (task.needsTables) {
                current = await translateAndCachePageTables(
                  docId,
                  task.pageNum,
                  current,
                  provider,
                  providerKey,
                  exportController.signal
                );
                if (exportController.signal.aborted || !mountedRef.current) return null;
              }
              return current;
            },
            exportController.signal
          );
          if (exportController.signal.aborted || !mountedRef.current) return null;
          for (let i = 0; i < tasks.length; i++) {
            const updated = results[i];
            if (updated) {
              updatedPages[tasks[i].pageNum] = updated;
            }
          }
        }

        const latestDoc = packetRef.current.find((d) => d.id === docId);
        if (!latestDoc) return null;
        if (Object.keys(updatedPages).length === 0) return latestDoc;

        return {
          ...latestDoc,
          pages: {
            ...latestDoc.pages,
            ...updatedPages,
          },
        };
      } finally {
        if (exportAbortControllersRef.current.get(docId) === exportController) {
          exportAbortControllersRef.current.delete(docId);
        }
        if (mountedRef.current) {
          setIsPreparingExport(false);
        }
      }
    },
    [isPreparingExport, scanAllRemainingPages, translateAndCachePage, translateAndCachePageTables]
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
        liveDeskewAngle: 0,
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

  const handleSwitchDocType = async (newType: DocType) => {
    setDefaultDocType(newType);
    if (!activeDoc || !activePageCache) return;
    const docId = activeDoc.id;
    const pageNum = activeDoc.currentPage;
    const { parseDocument } = await import("./lib/docParsers");
    if (!mountedRef.current) return;
    updateDoc(docId, (d) => {
      const pg = d.pages[pageNum];
      if (!pg) return d;
      const parsed = parseDocument(pg.lines, newType, pg.tables);
      return {
        ...d,
        pages: {
          ...d.pages,
          [pageNum]: {
            ...pg,
            docType: newType,
            fields: parsed.fields,
            snappedCount: parsed.snappedCount,
          },
        },
      };
    });
  };

  const handleChangeField = (key: string, patch: Partial<ExtractedField>) => {
    if (!activeDoc || !activePageCache) {
      setDraftFieldsByType((prev) => {
        const base = prev[defaultDocType] ?? createEmptyFields(defaultDocType);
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
      const isEnglishChanged = patch.english !== undefined && patch.english !== prevField.english;
      const nextField: ExtractedField = {
        ...prevField,
        ...patch,
        ...(initialRawOcr ? { initialRawOcr } : {}),
        ...(isNepaliChanged ? { userEdited: true } : {}),
        ...(isEnglishChanged ? { englishUserEdited: true } : {}),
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

  const handleAssignLineToField = async (fieldKey: string, line: LineResult) => {
    if (!activeDoc || !activePageCache) return;
    const docId = activeDoc.id;
    const pageNum = activeDoc.currentPage;
    const { applyFieldNormalization } = await import("./lib/fieldNormalizer");
    if (!mountedRef.current) return;
    updateDoc(docId, (d) => {
      const pg = d.pages[pageNum];
      if (!pg || !pg.fields.some((f) => f.key === fieldKey)) return d;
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
          [pageNum]: { ...pg, fields: nextFields, snappedCount: nextFields.filter((f) => f.snapped).length },
        },
      };
    });
  };

  const activeDocId = activeDoc?.id ?? null;
  const activePageNum = activeDoc?.currentPage ?? 1;
  const activePageKey = activeDoc ? `${activeDoc.id}:${activeDoc.currentPage}` : null;
  const activePageKeyRef = useRef<string | null>(activePageKey);
  activePageKeyRef.current = activePageKey;
  const rawTextOut = useMemo(
    () => activePageCache?.plainText || activeLines.map((l) => l.text).join("\n"),
    [activePageCache?.plainText, activeLines]
  );
  const proseTextOut = useMemo(() => {
    if (activePageCache) {
      return extractCanonicalProseText({
        proseText: activePageCache.proseText,
        plainText: activePageCache.plainText,
        tables: activeTables,
      });
    }
    return activeLines
      .filter((l) => !l.isTableCell)
      .map((l) => l.text)
      .join("\n");
  }, [activePageCache, activeLines, activeTables]);

  const activeDistrictContext = useMemo(() => {
    const distField = activeFields.find((f) => f.key === "district");
    return distField?.english?.trim() || distField?.nepali?.trim() || undefined;
  }, [activeFields]);

  const activeTranslatedText = activePageCache?.translatedText ?? "";
  const lockedEntities = useMemo(() => collectEntitiesFromFields(activeFields), [activeFields]);
  const entitySignature = useMemo(() => computeEntitySignature(lockedEntities), [lockedEntities]);
  const lockedEntitiesRef = useRef(lockedEntities);
  lockedEntitiesRef.current = lockedEntities;
  const handleChangeTableCell = useCallback(
    (tableIndex: number, row: number, col: number, patch: TableCellEditPatch) => {
      if (!activeDocId) return;
      const targetDocId = activeDocId;
      const targetPage = activePageNum;

      if (patch.text !== undefined) {
        const nextText = patch.text;
        const translatorMod = translatorModRef.current;
        const isOffline = activeProviderRef.current.isOffline;
        const entities = lockedEntitiesRef.current;

        updateDoc(targetDocId, (d) => {
          const pg = d.pages[targetPage];
          if (!pg || !pg.tables[tableIndex]) return d;
          const targetTable = pg.tables[tableIndex];
          let offlineEnglish: string | undefined;
          let cellProvenance = "";

          if (translatorMod) {
            const cells =
              targetTable.cells && targetTable.cells.length > 0
                ? targetTable.cells
                : ensureTableCells(targetTable);
            const headerText = resolveColumnHeaderContext(cells, row, col);
            offlineEnglish = translatorMod.normalizeTableCellOffline(nextText, {
              district: activeDistrictContext,
              header: headerText,
              entities,
            });
            if (isOffline) {
              cellProvenance = computeTableCellProvenance({
                providerKey: activeProviderKey,
                district: activeDistrictContext,
                entitySignature,
                header: headerText,
                text: nextText,
              });
            }
          }

          const nextTable = updateTableCell(targetTable, row, col, {
            text: nextText,
            ...(offlineEnglish !== undefined ? { english: offlineEnglish } : {}),
            englishOverridden: false,
            translationProvenance: cellProvenance,
          });
          const nextTables = pg.tables.map((t, i) => (i === tableIndex ? nextTable : t));
          return {
            ...d,
            pages: {
              ...d.pages,
              [targetPage]: {
                ...pg,
                tables: nextTables,
                tablesTranslationFingerprint: undefined,
              },
            },
          };
        });
        return;
      }

      if (patch.english !== undefined) {
        const nextEnglish = patch.english;
        updateDoc(targetDocId, (d) => {
          const pg = d.pages[targetPage];
          if (!pg || !pg.tables[tableIndex]) return d;
          const nextTable = updateTableCell(pg.tables[tableIndex], row, col, {
            english: nextEnglish,
            englishOverridden: true,
          });
          const nextTables = pg.tables.map((t, i) => (i === tableIndex ? nextTable : t));
          return {
            ...d,
            pages: {
              ...d.pages,
              [targetPage]: {
                ...pg,
                tables: nextTables,
              },
            },
          };
        });
      }
    },
    [activeDocId, activePageNum, activeDistrictContext, activeProviderKey, entitySignature, updateDoc]
  );

  const tablesTranslationKey = useMemo(() => {
    if (!activeDocId || !activeTables.length) return "";
    return computeTablesTranslationFingerprint({
      docId: activeDocId,
      pageNum: activePageNum,
      tables: activeTables,
      providerKey: activeProviderKey,
      district: activeDistrictContext,
      entitySignature,
    });
  }, [
    activeDocId,
    activePageNum,
    activeTables,
    activeProviderKey,
    activeDistrictContext,
    entitySignature,
  ]);
  const activePageFingerprint = useMemo(
    () =>
      activePageCache
        ? computeTranslationFingerprint(proseTextOut, activePageCache.fields, activeProviderKey)
        : null,
    [activePageCache, proseTextOut, activeProviderKey]
  );
  const activeTargetRef = useRef<{ docId: string | null; pageNum: number; fingerprint: string | null }>({
    docId: null,
    pageNum: 1,
    fingerprint: null,
  });
  activeTargetRef.current = { docId: activeDocId, pageNum: activePageNum, fingerprint: activePageFingerprint };

  const translationControllerRef = useRef<TranslationController | null>(null);
  const tableTranslationControllerRef = useRef<TableTranslationController | null>(null);

  useEffect(() => {
    const controller = createTranslationController({
      translate: async (text, provider, options) => {
        const { docId, pageNum, fingerprint } = activeTargetRef.current;
        if (docId && fingerprint) {
          const coordinator = await getTranslationCoordinator();
          return coordinator.translate({
            docId,
            pageNum,
            fingerprint,
            text,
            provider,
            entities: options?.entities,
            signal: options?.signal,
          });
        }
        const { translateTextWithProtection } = await import("./lib/translator");
        return translateTextWithProtection(text, provider, options);
      },
      onReset: (providerId) => {
        setTranslationStatus({ providerId, usedFallback: false, loading: false });
      },
      onLoading: () => {
        setTranslationStatus((prev) => (prev.loading ? prev : { ...prev, loading: true }));
      },
      onCancelLoading: () => {
        setTranslationStatus((prev) => (prev.loading ? { ...prev, loading: false } : prev));
      },
      onResult: (res, target) => {
        const parsed = parsePageKey(target.pageKey);
        if (parsed && target.fingerprint) {
          const targetFingerprint = target.fingerprint;
          updateDoc(parsed.docId, (d) => {
            const pg = d.pages[parsed.pageNum];
            if (!pg) return d;
            return {
              ...d,
              pages: {
                ...d.pages,
                [parsed.pageNum]: {
                  ...pg,
                  translatedText: res.text,
                  translationProviderId: res.providerId,
                  translationUsedFallback: res.usedFallback,
                  translationError: res.error,
                  translationFingerprint: targetFingerprint,
                },
              },
            };
          });
        }
        if (target.pageKey === activePageKeyRef.current) {
          setTranslationStatus({
            providerId: res.providerId,
            usedFallback: res.usedFallback,
            error: res.error,
            loading: false,
          });
        }
      },
    });
    translationControllerRef.current = controller;
    return () => {
      controller.dispose();
      translationControllerRef.current = null;
    };
  }, [updateDoc]);

  useEffect(() => {
    const controller = createTableTranslationController({
      translateTables: async (tables, provider, opts) => {
        const mod = translatorModRef.current ?? (await import("./lib/translator"));
        translatorModRef.current = mod;
        return mod.translateTables(tables, provider, opts);
      },
      onResult: (res, meta) => {
        const parsed = parsePageKey(meta.pageKey);
        if (!parsed) return;
        const mergeProvenance = res.usedFallback
          ? { ...meta.provenanceContext, providerKey: OFFLINE_PROVIDER_ID }
          : meta.provenanceContext;
        updateDoc(parsed.docId, (d) => {
          const pg = d.pages[parsed.pageNum];
          if (!pg || pg.tables.length !== res.tables.length) return d;
          const { tables: mergedTables, changed } = mergeTranslatedTables(
            pg.tables,
            res.tables,
            mergeProvenance
          );
          const nextFingerprint = !res.usedFallback ? meta.tablesKey : pg.tablesTranslationFingerprint;
          if (!changed && nextFingerprint === pg.tablesTranslationFingerprint) return d;
          return {
            ...d,
            pages: {
              ...d.pages,
              [parsed.pageNum]: {
                ...pg,
                tables: changed ? mergedTables : pg.tables,
                tablesTranslationFingerprint: nextFingerprint,
              },
            },
          };
        });
      },
    });
    tableTranslationControllerRef.current = controller;
    return () => {
      controller.dispose();
      tableTranslationControllerRef.current = null;
    };
  }, [updateDoc]);

  useEffect(() => {
    tableTranslationControllerRef.current?.sync({
      pageKey: activePageKey,
      tables: activePageCache ? activeTables : [],
      tablesKey: activePageCache ? tablesTranslationKey : "",
      cachedFingerprint: activePageCache?.tablesTranslationFingerprint ?? null,
      tab,
      isScanning,
      district: activeDistrictContext,
      entities: lockedEntitiesRef.current,
      entitySignature,
      provider: activeProvider,
      providerKey: activeProviderKey,
    });
  }, [
    activePageKey,
    activePageCache,
    activeTables,
    tablesTranslationKey,
    tab,
    isScanning,
    activeDistrictContext,
    entitySignature,
    activeProvider,
    activeProviderKey,
  ]);

  useEffect(() => {
    const isCacheHit = Boolean(
      !isScanning &&
        activePageCache &&
        activePageFingerprint &&
        activePageCache.translationFingerprint === activePageFingerprint &&
        activePageCache.translatedText !== undefined
    );
    translationControllerRef.current?.sync({
      pageKey: activePageKey,
      fingerprint: activePageFingerprint,
      isCached: isCacheHit,
      rawText: proseTextOut,
      tab,
      textViewMode,
      isScanning,
      entities: lockedEntitiesRef.current,
      entitySignature,
      provider: activeProvider,
      providerKey: activeProviderKey,
    });
    if (isCacheHit && activePageCache) {
      setTranslationStatus({
        providerId: activePageCache.translationProviderId ?? activeProvider.id,
        usedFallback: Boolean(activePageCache.translationUsedFallback),
        error: activePageCache.translationError,
        loading: false,
      });
    }
  }, [
    activePageCache,
    activePageFingerprint,
    activePageKey,
    proseTextOut,
    tab,
    textViewMode,
    isScanning,
    entitySignature,
    activeProvider,
    activeProviderKey,
  ]);

  const activeDocPages = activeDoc?.pages;
  const scannedPageCount = activeDocPages ? Object.keys(activeDocPages).length : 0;
  const isMultiPageDoc = (activeDoc?.pageCount ?? 1) > 1;
  const hasUnscannedPages = Boolean(activeDoc && scannedPageCount < activeDoc.pageCount);
  const hasUntranslatedPages = useMemo(() => {
    if (!activeDocPages) return false;
    return Object.values(activeDocPages).some((pg) => {
      const canonicalProse = extractCanonicalProseText(pg);
      const fingerprint = computeTranslationFingerprint(canonicalProse, pg.fields, activeProviderKey);
      return pg.translationFingerprint !== fingerprint || pg.translatedText === undefined;
    });
  }, [activeDocPages, activeProviderKey]);
  const effectiveScope: ExportScope = isMultiPageDoc ? exportScope : "current";
  const isBatchScanningActive = Boolean(activeDoc && batchScanningDocId === activeDoc.id);

  const [exportMod, setExportMod] = useState<typeof import("./lib/export") | null>(null);

  useEffect(() => {
    const needsExportMod = tab === "markdown" || tab === "json" || tab === "text";
    if (!needsExportMod || exportMod) return;
    let cancelled = false;
    void import("./lib/export").then((mod) => {
      if (!cancelled) setExportMod(mod);
    });
    return () => {
      cancelled = true;
    };
  }, [tab, exportMod]);

  const activeExportPages = useMemo(
    () => (activeDocPages ? buildDocExportPages(activeDocPages) : []),
    [activeDocPages]
  );
  const activeCertificatePages = useMemo(
    () => (activeDocPages ? buildDocCertificatePages(activeDocPages) : []),
    [activeDocPages]
  );

  const computeRawOutput = useCallback(
    (
      targetTab: OutputTab,
      doc: PacketDoc | null,
      scope: ExportScope,
      mod: typeof import("./lib/export")
    ): string => {
      if (scope === "all" && doc && doc.pageCount > 1) {
        const exportPages = buildDocExportPages(doc.pages);
        if (exportPages.length > 0) {
          if (targetTab === "text") {
            return mod.buildMultiPageText(exportPages, textViewMode);
          }
          if (targetTab === "markdown") {
            return mod.buildMultiPageMarkdown(doc.name, doc.pageCount, exportPages);
          }
          return mod.buildMultiPageExportJson({
            file: doc.name,
            pageCount: doc.pageCount,
            pages: exportPages,
            translationProvider: activeProviderRef.current.id,
          });
        }
      }

      const pageCache = doc ? doc.pages[doc.currentPage] ?? null : null;
      const pageLines =
        doc !== null && doc.scanningPage === doc.currentPage
          ? doc.liveLines
          : pageCache?.lines ?? [];
      const pageTables =
        doc !== null && doc.scanningPage === doc.currentPage
          ? doc.liveTables
          : pageCache?.tables ?? [];
      const pageDocType = pageCache?.docType ?? defaultDocType;
      const pageFields =
        pageCache?.fields ?? draftFieldsByType[defaultDocType] ?? fallbackFields;
      const pageRawText = pageCache?.plainText || pageLines.map((l) => l.text).join("\n");
      const pageTranslated = pageCache?.translatedText ?? "";

      if (targetTab === "text") {
        if (textViewMode === "translated") {
          const formatted = mod.formatTranslatedPageText(pageTranslated, pageTables);
          if (formatted) return formatted;
        }
        return pageRawText;
      }
      if (targetTab === "markdown") {
        return mod.buildMarkdown(
          doc?.name || "Document",
          doc?.currentPage || 1,
          pageDocType,
          pageFields,
          pageLines,
          pageTables,
          pageTranslated
        );
      }
      return mod.buildExportJson({
        file: doc?.name || null,
        page: doc?.currentPage || 1,
        pageCount: doc?.pageCount || 1,
        documentType: pageDocType,
        fields: pageFields,
        tables: pageTables,
        lines: pageLines,
        translationProvider: pageCache?.translationProviderId ?? translationStatus.providerId,
        translatedText: pageTranslated,
      });
    },
    [defaultDocType, draftFieldsByType, fallbackFields, textViewMode, translationStatus.providerId]
  );

  const markdownOut = useMemo(() => {
    if (tab !== "markdown" || !exportMod) return "";
    return effectiveScope === "all" && activeDoc && activeExportPages.length > 0
      ? exportMod.buildMultiPageMarkdown(activeDoc.name, activeDoc.pageCount, activeExportPages)
      : exportMod.buildMarkdown(
          activeDoc?.name || "Document",
          activeDoc?.currentPage || 1,
          activeDocType,
          activeFields,
          activeLines,
          activeTables,
          activeTranslatedText
        );
  }, [
    tab,
    exportMod,
    activeDoc,
    activeDocType,
    activeExportPages,
    activeFields,
    activeLines,
    activeTables,
    activeTranslatedText,
    effectiveScope,
  ]);

  const jsonOut = useMemo(() => {
    if (tab !== "json" || !exportMod) return "";
    return effectiveScope === "all" && activeDoc && activeExportPages.length > 0
      ? exportMod.buildMultiPageExportJson({
          file: activeDoc.name,
          pageCount: activeDoc.pageCount,
          pages: activeExportPages,
          translationProvider: activeProvider.id,
        })
      : exportMod.buildExportJson({
          file: activeDoc?.name || null,
          page: activeDoc?.currentPage || 1,
          pageCount: activeDoc?.pageCount || 1,
          documentType: activeDocType,
          fields: activeFields,
          tables: activeTables,
          lines: activeLines,
          translationProvider: activePageCache?.translationProviderId ?? translationStatus.providerId,
          translatedText: activeTranslatedText,
        });
  }, [
    tab,
    exportMod,
    activeDoc,
    activeDocType,
    activeExportPages,
    activeFields,
    activeLines,
    activePageCache?.translationProviderId,
    activeProvider.id,
    activeTables,
    activeTranslatedText,
    effectiveScope,
    translationStatus.providerId,
  ]);

  const activeTextContent = useMemo(() => {
    if (effectiveScope === "all" && activeDoc && activeExportPages.length > 0) {
      return exportMod ? exportMod.buildMultiPageText(activeExportPages, textViewMode) : "";
    }
    if (textViewMode === "translated") {
      const formatted = exportMod
        ? exportMod.formatTranslatedPageText(activeTranslatedText, activeTables)
        : activeTranslatedText;
      if (formatted) return formatted;
    }
    return rawTextOut;
  }, [
    activeDoc,
    activeExportPages,
    activeTables,
    activeTranslatedText,
    effectiveScope,
    exportMod,
    rawTextOut,
    textViewMode,
  ]);

  const activeRawContent = tab === "text" ? activeTextContent : tab === "markdown" ? markdownOut : jsonOut;

  const copyRaw = async () => {
    let content = activeRawContent;
    if (effectiveScope === "all" && activeDoc && needsAllPagesExportPrep(activeDoc, activeProviderKey)) {
      const readyDoc = await ensureAllPagesReadyForExport(activeDoc.id);
      if (!readyDoc) return;
      const mod = exportMod ?? (await import("./lib/export"));
      content = computeRawOutput(tab, readyDoc, "all", mod);
    }
    try {
      await navigator.clipboard.writeText(content);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1400);
    } catch {
      // Clipboard write may be blocked if user gesture expired after batch scanning.
    }
  };

  const downloadRaw = async () => {
    let targetDoc = activeDoc;
    let content = activeRawContent;
    const mod = exportMod ?? (await import("./lib/export"));
    if (effectiveScope === "all" && activeDoc && needsAllPagesExportPrep(activeDoc, activeProviderKey)) {
      const readyDoc = await ensureAllPagesReadyForExport(activeDoc.id);
      if (!readyDoc) return;
      targetDoc = readyDoc;
      content = computeRawOutput(tab, readyDoc, "all", mod);
    }
    const ext = tab === "text" ? "txt" : tab === "markdown" ? "md" : "json";
    const mime = tab === "json" ? "application/json" : "text/plain";
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = mod.buildExportFilename(
      targetDoc?.name,
      ext,
      effectiveScope,
      targetDoc?.currentPage || 1
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const [datasetItemCounts, setDatasetItemCounts] = useState<DatasetItemCounts>(
    EMPTY_DATASET_ITEM_COUNTS
  );
  const datasetCountsModRef = useRef<typeof import("./lib/datasetCounts") | null>(null);
  const prevPacketPagesRef = useRef<Array<Record<number, PageCache>>>([]);
  const packetPages = useMemo(() => {
    const prev = prevPacketPagesRef.current;
    return prev.length === packet.length && packet.every((doc, i) => doc.pages === prev[i])
      ? prev
      : (prevPacketPagesRef.current = packet.map((doc) => doc.pages));
  }, [packet]);
  useEffect(() => {
    const pages = packetPages.flatMap((p) => Object.values(p));
    const apply = (mod: typeof import("./lib/datasetCounts")) => {
      const next = pages.length ? mod.countDatasetExportItems(pages) : EMPTY_DATASET_ITEM_COUNTS;
      setDatasetItemCounts((prev) => (mod.areDatasetItemCountsEqual(prev, next) ? prev : next));
    };
    if (datasetCountsModRef.current) return apply(datasetCountsModRef.current);
    if (!pages.length) return;
    let cancelled = false;
    void import("./lib/datasetCounts").then((mod) => {
      datasetCountsModRef.current = mod;
      if (!cancelled) apply(mod);
    });
    return () => {
      cancelled = true;
    };
  }, [packetPages]);
  const totalExportItems = datasetItemCounts.verified + datasetItemCounts.hard;

  const handleExportDataset = async (selection: DatasetExportSelection) => {
    if (isExportingDataset || packet.length === 0) return;
    setIsExportingDataset(true);
    setExportFailedPages([]);
    try {
      const {
        applyDeskewRotationToCanvas,
        buildActiveLearningBundle,
        downloadZipBytes,
      } = await import("./lib/datasetExport");
      const pageInputs: ExportPageInput[] = [];
      for (const doc of packet) {
        const sortedPages = Object.entries(doc.pages)
          .map(([pageKey, pg]) => ({ pageNumber: Number(pageKey), pg }))
          .sort((a, b) => a.pageNumber - b.pageNumber);
        for (const { pageNumber, pg } of sortedPages) {
          const cached = getMatchingPreparedCanvas(
            rawCanvasesRef.current,
            doc.id,
            pageNumber,
            pg.rotation
          );
          const hasMatchingCanvas =
            cached !== null && Math.abs(cached.deskewAngle - pg.deskewAngle) < 0.01;
          pageInputs.push({
            docId: doc.id,
            docName: doc.name,
            pageNumber,
            docType: pg.docType,
            blurBoost: pg.blurBoost,
            suppressRedMarks: pg.suppressRedMarks,
            suppressStamps: pg.suppressStamps,
            fields: pg.fields,
            lines: pg.lines,
            tables: pg.tables,
            droppedLines: pg.droppedLines,
            rawCanvas: hasMatchingCanvas ? cached.canvas : null,
            loadRawCanvas: async () => {
              const liveCached = getMatchingPreparedCanvas(
                rawCanvasesRef.current,
                doc.id,
                pageNumber,
                pg.rotation
              );
              if (liveCached && Math.abs(liveCached.deskewAngle - pg.deskewAngle) < 0.01) {
                return { canvas: liveCached.canvas, temporary: false };
              }
              // Reserve 2 slots for the active page canvas + 1 prefetched evicted page canvas.
              evictOldestPreparedCanvases(
                rawCanvasesRef.current,
                Math.max(0, MAX_CACHED_RAW_CANVASES - 2)
              );
              const rendered = await renderPageCanvasOnly(
                doc.id,
                doc.file,
                pdfCacheRef.current,
                pageNumber,
                pg.rotation
              );
              if (Math.abs(pg.deskewAngle) >= 0.5) {
                const deskewed = applyDeskewRotationToCanvas(rendered.canvas, pg.deskewAngle);
                if (deskewed !== rendered.canvas) {
                  rendered.canvas.width = 0;
                  rendered.canvas.height = 0;
                }
                return { canvas: deskewed, temporary: true };
              }
              return { canvas: rendered.canvas, temporary: true };
            },
          });
        }
      }
      const bundle = await buildActiveLearningBundle(pageInputs, undefined, {
        consentStatus: selection.consentStatus,
        licenseStatus: selection.licenseStatus,
      });
      if (bundle.failedPages.length > 0) {
        setExportFailedPages(bundle.failedPages);
      }
      if (bundle.verifiedCount > 0 || bundle.hardCropCount > 0 || bundle.failedPages.length === 0) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        downloadZipBytes(bundle.zipBytes, `pebble-lantern-dataset-${stamp}.zip`);
      }
      if (bundle.failedPages.length === 0) {
        setShowDatasetExportDialog(false);
      }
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
                        batchCancelRef.current.add(doc.id);
                        batchAbortControllersRef.current.get(doc.id)?.abort();
                        batchAbortControllersRef.current.delete(doc.id);
                        exportAbortControllersRef.current.get(doc.id)?.abort();
                        exportAbortControllersRef.current.delete(doc.id);
                        translationCoordinatorRef.current?.abortDoc(doc.id);
                        if (doc.scanningPage !== null) {
                          scanTokenRef.current += 1;
                          ocrClient.cancel();
                        }
                        releaseDocCanvases(doc.id);
                        void pdfCacheRef.current.release(doc.id);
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
            scannedPageCount={scannedPageCount}
            isBatchScanning={isBatchScanningActive}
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
            suppressStamps={suppressStamps}
            onToggleStamps={() => {
              setSuppressStamps((suppressStampsRef.current = !suppressStamps));
              if (activeDoc) {
                scanPage(activeDoc.id, activeDoc.file, activeDoc.currentPage, blurBoost, activeDocType, activeRotation, notebookMode);
              }
            }}
            onRotate={handleRotatePage}
            onFileSelected={(file) => handleFilesAdded([file])}
            onPageChange={handlePageChange}
            onScanAll={() => {
              if (activeDoc) {
                void scanAllRemainingPages(activeDoc.id);
              }
            }}
            onCancelBatchScan={() => {
              if (activeDoc) {
                handleCancelBatchScan(activeDoc.id);
              }
            }}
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
              {isMultiPageDoc &&
                (tab === "text" || tab === "markdown" || tab === "json" || tab === "certificate") && (
                  <div
                    className="flex items-center gap-0.5 p-0.5 rounded-full bg-[#DFD8CC]"
                    role="group"
                    aria-label="Export scope"
                  >
                    <button
                      type="button"
                      onClick={() => setExportScope("all")}
                      className={`m3-flat px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer ${
                        exportScope === "all" ? "bg-[#1B365D] text-white" : "text-[#4E5563]"
                      }`}
                    >
                      All pages
                    </button>
                    <button
                      type="button"
                      onClick={() => setExportScope("current")}
                      className={`m3-flat px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer ${
                        exportScope === "current" ? "bg-[#1B365D] text-white" : "text-[#4E5563]"
                      }`}
                    >
                      Current page
                    </button>
                  </div>
                )}

              {(tab === "text" || tab === "markdown" || tab === "json") && (
                <>
                  <button
                    type="button"
                    disabled={isPreparingExport}
                    onClick={copyRaw}
                    className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-xs font-medium text-[#1B365D] hover:bg-white disabled:opacity-45 cursor-pointer"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5 text-[#146C43]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCode ? "Copied" : "Copy"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isPreparingExport}
                    onClick={downloadRaw}
                    className="m3-flat inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#DCE5F2] text-xs font-semibold text-[#1B365D] disabled:opacity-45 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Save</span>
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={isExportingDataset || packet.length === 0}
                onClick={() => {
                  setExportFailedPages([]);
                  setShowDatasetExportDialog(true);
                }}
                title={
                  packet.length === 0
                    ? "Open and edit a document to export an active-learning dataset bundle"
                    : `Export ZIP (${datasetItemCounts.verified} verified edits [${datasetItemCounts.verifiedFields} fields, ${datasetItemCounts.verifiedTableCells} table cells], ${datasetItemCounts.hard} hard crops [${datasetItemCounts.reviewLines} review lines, ${datasetItemCounts.droppedLines} dropped lines${datasetItemCounts.ambiguousEdits > 0 ? `, ${datasetItemCounts.ambiguousEdits} ambiguous edits` : ""}])`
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
                <Suspense fallback={null}>
                  <FieldEditor fields={activeFields} onChangeField={handleChangeField} />
                </Suspense>
                {activeTables.length > 0 && (
                  <div className="px-3 pb-3">
                    <div className="px-2 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#B84228]">
                      Detected Tables ({activeTables.length})
                    </div>
                    <Suspense fallback={null}>
                      <TablePreview
                        tables={activeTables}
                        compact
                        onChangeTableCell={handleChangeTableCell}
                      />
                    </Suspense>
                  </div>
                )}
              </div>
            )}

            {tab === "tables" && (
              <Suspense
                fallback={
                  <div className="h-full flex items-center justify-center p-8 text-xs text-[#5A606D]">
                    Loading tables…
                  </div>
                }
              >
                <TablePreview tables={activeTables} onChangeTableCell={handleChangeTableCell} />
              </Suspense>
            )}

            {(tab === "text" || tab === "markdown" || tab === "json") && (
              <pre className="h-full overflow-auto p-3.5 text-xs leading-relaxed font-mono text-[#191C20] whitespace-pre-wrap break-words select-all">
                {activeRawContent || "Open an image or PDF to extract text."}
              </pre>
            )}

            {tab === "certificate" && (
              <Suspense
                fallback={
                  <div className="h-full flex items-center justify-center p-8 text-xs text-[#5A606D]">
                    Loading certificate preview…
                  </div>
                }
              >
                <CertificatePreview
                  docType={activeDocType}
                  fields={activeFields}
                  tables={activeTables}
                  pages={activeCertificatePages}
                  pageCount={activeDoc?.pageCount ?? 1}
                  currentPage={activeDoc?.currentPage ?? 1}
                  docName={activeDoc?.name}
                  exportScope={effectiveScope}
                  hasUnscannedPages={hasUnscannedPages}
                  isPreparingExport={isPreparingExport}
                  onPrepareAllPages={
                    activeDoc
                      ? async () => {
                          const readyDoc = await ensureAllPagesReadyForExport(activeDoc.id);
                          return readyDoc ? buildDocCertificatePages(readyDoc.pages) : null;
                        }
                      : undefined
                  }
                />
              </Suspense>
            )}
          </div>
        </section>
      </main>
      {showDatasetExportDialog && (
        <Suspense fallback={null}>
          <DatasetExportDialog
            open={showDatasetExportDialog}
            verifiedCount={datasetItemCounts.verified}
            hardCropCount={datasetItemCounts.hard}
            isExporting={isExportingDataset}
            failedPages={exportFailedPages}
            onClose={() => setShowDatasetExportDialog(false)}
            onConfirm={(selection) => {
              void handleExportDataset(selection);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
