import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Printer, Settings, X } from "lucide-react";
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
  evictOldestPreparedCanvases,
  getMatchingPreparedCanvas,
  preparedCanvasKey,
  releaseAllPreparedCanvases,
  releasePreparedDocCanvases,
  storePreparedCanvasEntry,
  type PdfDocumentCache,
  type PreparedCanvasEntry,
} from "./lib/pagePreparationCache";
import type { Affine } from "./lib/affine";
import type { DocPart, PageSource } from "./lib/pageRender";
import { nextPageRotation, rotateCanvas90, type PageRotation } from "./lib/pageRotation";
import type { PageTranslationCoordinator } from "./lib/translationPipeline";
import {
  ensureTableCells,
  rebuildTableDerived,
  resolveColumnHeaderContext,
  updateTableCell,
} from "./lib/table";
import { FileList, type FileListItem } from "./components/FileList";
import { OutputTabs, viewForTab, type WorkspaceView } from "./components/OutputTabs";
import { ScanCanvas } from "./components/ScanCanvas";
import { Button, IconButton, Segmented } from "./components/ui";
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

const SettingsDialog = React.lazy(() =>
  import("./components/SettingsDialog").then((m) => ({ default: m.SettingsDialog }))
);

const OFFLINE_PROVIDER_ID = "offline-glossary";
const EXTERNAL_PROVIDER_ID = "custom-http";
const EXTERNAL_PROVIDER_NAME = "Custom Translation Endpoint";

interface PageCache {
  imageUrl: string;
  imageSize: { w: number; h: number };
  /** Steps from image pixels to fractions of the page in the file. */
  toPage: readonly Affine[];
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
      lines: pg.lines,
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
  /** Set when this document is one part of its file. Page numbers then count the parts. */
  parts?: readonly DocPart[];
  /** Holds one person's cards, and is named after them once they are read. */
  isPerson?: boolean;
  pageCount: number;
  currentPage: number;
  rotations: Record<number, PageRotation>;
  pages: Record<number, PageCache>;
  scanningPage: number | null;
  statusText: string;
  scanError: string | null;
  liveLines: LineResult[];
  liveTables: TableResult[];
  liveImageUrl: string | null;
  liveImageSize: { w: number; h: number } | null;
  liveDeskewAngle: number;
}

type TextFormat = "translated" | "raw" | "markdown" | "json";

const TEXT_FORMATS: ReadonlyArray<readonly [TextFormat, string]> = [
  ["translated", "English"],
  ["raw", "Original"],
  ["markdown", "Markdown"],
  ["json", "JSON"],
];

const EXPORT_SCOPES: ReadonlyArray<readonly [ExportScope, string]> = [
  ["all", "All pages"],
  ["current", "This page"],
];

const EMPTY_PAGE_SET: ReadonlySet<number> = new Set();

function createDoc(file: File, overrides: Partial<PacketDoc> = {}): PacketDoc {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    file,
    pageCount: 1,
    currentPage: 1,
    rotations: { 1: 0 },
    pages: {},
    scanningPage: null,
    statusText: "",
    scanError: null,
    liveLines: [],
    liveTables: [],
    liveImageUrl: null,
    liveImageSize: null,
    liveDeskewAngle: 0,
    ...overrides,
  };
}

function isSupportedFile(file: File): boolean {
  return (
    file.type.startsWith("image/") ||
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );
}

function docName(doc: PacketDoc): string {
  if (!doc.isPerson) return doc.name;
  // The back prints the name in English, so later pages come first.
  const names = Object.values(doc.pages)
    .reverse()
    .flatMap((pg) => pg.fields.filter((f) => f.key === "fullName" && f.english.trim()));
  const best = names.find((f) => f.userEdited || f.englishUserEdited) ?? names[0];
  return best ? best.english.trim() + (doc.file.name.match(/\.[^.]+$/)?.[0] ?? "") : doc.name;
}

function hasUserEdits(doc: PacketDoc): boolean {
  return Object.values(doc.pages).some(
    (pg) =>
      pg.editDiffs.length > 0 ||
      pg.fields.some((f) => f.userEdited || f.englishUserEdited) ||
      pg.tables.some((t) => t.cells?.some((c) => c.userEdited || c.englishOverridden))
  );
}

function describeFile(doc: PacketDoc, isPreparing: boolean): FileListItem {
  const scanned = Object.keys(doc.pages).length;
  const base = { id: doc.id, name: docName(doc) };
  if (doc.scanError) return { ...base, status: "Could not read", failed: true };
  if (doc.scanningPage !== null) {
    return { ...base, status: doc.pageCount > 1 ? `Reading page ${doc.scanningPage}` : "Reading" };
  }
  if (isPreparing) return { ...base, status: "Preparing" };
  if (scanned === 0) return { ...base, status: "Waiting" };
  if (scanned < doc.pageCount) return { ...base, status: `${scanned} of ${doc.pageCount} pages` };
  return base;
}

/** True from the width where the scan and the result fit side by side. */
function useIsWide(): boolean {
  const [isWide, setIsWide] = useState(() => window.matchMedia("(width >= 1024px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(width >= 1024px)");
    const update = () => setIsWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return isWide;
}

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

const renderPageCanvasOnly: typeof import("./lib/pageRender").renderPage = async (...args) =>
  (await import("./lib/pageRender")).renderPage(...args);

const renderPageToCanvas: typeof import("./lib/pageRender").renderPageForReading = async (...args) =>
  (await import("./lib/pageRender")).renderPageForReading(...args);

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
  const [packet, showPacket] = useState<PacketDoc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<OutputTab>("fields");
  const [defaultDocType, setDefaultDocType] = useState<DocType>("citizenship");
  const [draftFieldsByType, setDraftFieldsByType] = useState<Partial<Record<DocType, ExtractedField[]>>>({});
  const [blurBoost, setBlurBoost] = useState(false);
  const [notebookMode, setNotebookMode] = useState(false);
  const [suppressStamps, setSuppressStamps] = useState(true);
  const suppressStampsRef = useRef(suppressStamps);
  suppressStampsRef.current = suppressStamps;
  const [copied, setCopied] = useState(false);
  const [isExportingDataset, setIsExportingDataset] = useState(false);
  const [showDatasetExportDialog, setShowDatasetExportDialog] = useState(false);
  const [exportFailedPages, setExportFailedPages] = useState<ExportPageFailure[]>([]);
  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [batchScanningDocId, setBatchScanningDocId] = useState<string | null>(null);
  const [isPreparingExport, setIsPreparingExport] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showBlankForm, setShowBlankForm] = useState(false);
  const [showScanPane, setShowScanPane] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [focusedFieldKey, setFocusedFieldKey] = useState<string | null>(null);
  const isWide = useIsWide();

  // Optional external translator configuration (disabled by default -> 100% offline, zero PII leaves browser).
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
  const pdfCacheRef = useRef<PdfDocumentCache | null>(null);
  const getPdfCache = useCallback(async (): Promise<PdfDocumentCache> => {
    if (pdfCacheRef.current) return pdfCacheRef.current;
    const { PdfDocumentCache: Cache } = await import("./lib/pdfDocumentCache");
    return (pdfCacheRef.current ??= new Cache());
  }, []);
  const scanTokenRef = useRef(0);
  const stoppedRef = useRef(new Set<string>());
  const readQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const packetRef = useRef<PacketDoc[]>(packet);
  /** The ref changes at once, so work that spans several pages never sees an old packet. */
  const setPacket = useCallback((change: (prev: PacketDoc[]) => PacketDoc[]) => {
    packetRef.current = change(packetRef.current);
    showPacket(packetRef.current);
  }, []);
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
      void pdfCacheRef.current?.releaseAll();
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
      source: PageSource,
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
        probeCanvas?: HTMLCanvasElement;
      }
    ): Promise<boolean> => {
      const preserveCurrentPage = Boolean(options?.preserveCurrentPage);
      const prefix = options?.statusPrefix ? `${options.statusPrefix}: ` : "";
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
        statusText: `${prefix}Preparing page…`,
        scanError: null,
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
        let toPage: readonly Affine[];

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
          toPage = cachedEntry.toPage;
        } else {
          const rendered = await renderPageToCanvas(
            docId,
            source,
            await getPdfCache(),
            pageNum,
            rotation,
            options?.probeCanvas
          );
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
          toPage = [rendered.toPage];
          storeRawCanvas(docId, clampedPage, {
            canvas: rendered.canvas,
            imageUrl: rendered.url,
            w: rendered.w,
            h: rendered.h,
            pageCount: rendered.pageCount,
            rotation: rendered.rotation,
            deskewAngle: 0,
            deskewed: false,
            toPage,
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
          statusText: `${prefix}Finding text…`,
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
                  toPage = [prepared.toSource, ...toPage];
                  storeRawCanvas(docId, clampedPage, {
                    canvas: deskewCanvasEl,
                    imageUrl: deskewedUrl,
                    w: prepared.width,
                    h: prepared.height,
                    pageCount,
                    rotation,
                    deskewAngle: prepared.deskewAngle,
                    deskewed: true,
                    toPage,
                  });
                  updateDoc(docId, (d) => ({
                    ...d,
                    ...(preserveCurrentPage && d.currentPage !== clampedPage
                      ? {}
                      : {
                          liveImageUrl: deskewedUrl,
                          liveImageSize: { w: prepared.width, h: prepared.height },
                          liveDeskewAngle: prepared.deskewAngle,
                        }),
                    statusText: `${prefix}Finding text…`,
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
                      toPage,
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
                      statusText: "",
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
              // A card cut out of its page is already upright and holds no tables.
              ...(source.parts?.[clampedPage - 1]?.box ? { autoOrient: false, tables: false } : {}),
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
          statusText: "",
          scanError: msg,
        }));
        return false;
      }
    },
    [storeRawCanvas, translateAndCachePage, updateDoc]
  );

  const handleCancelBatchScan = useCallback(
    (docId: string) => {
      stoppedRef.current.add(docId);
      batchCancelRef.current.add(docId);
      batchAbortControllersRef.current.get(docId)?.abort();
      updateDoc(docId, (d) => ({
        ...d,
        statusText: "Stopping after this page…",
      }));
    },
    [updateDoc]
  );

  const scanAllRemainingPages = useCallback(
    async (docId: string, probeCanvases?: ReadonlyMap<number, HTMLCanvasElement>): Promise<boolean> => {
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
          const sourcePage = currentDoc.parts?.[pageNum - 1]?.page ?? pageNum;
          const ok = await scanPage(
            docId,
            currentDoc,
            pageNum,
            blurBoost,
            undefined,
            rot,
            notebookMode,
            {
              preserveCurrentPage: true,
              skipTranslation: true,
              statusPrefix: `Page ${pageNum} of ${currentDoc.pageCount}`,
              probeCanvas: probeCanvases?.get(sourcePage),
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
          updateDoc(docId, (d) => ({ ...d, statusText: "" }));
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

  /** Gives each person in a file of citizenship cards their own document. */
  const separatePeople = useCallback(
    async (docId: string) => {
      const find = () => packetRef.current.find((d) => d.id === docId);
      const first = find();
      if (!first || first.parts || first.pages[first.currentPage]?.docType !== "citizenship") return;
      // Who a card belongs to can depend on any other page.
      if (!stoppedRef.current.has(docId)) await scanAllRemainingPages(docId);
      const doc = find();
      if (!doc || Object.keys(doc.pages).length < doc.pageCount) return;
      const { prepareSeparatedDocs } = await import("./lib/splitCards");
      const prepared = await prepareSeparatedDocs(
        doc,
        (pageNum) => rawCanvasesRef.current.get(preparedCanvasKey(docId, pageNum)),
        OFFLINE_PROVIDER_ID
      );
      if (!prepared || !mountedRef.current || !find()) {
        prepared?.revoke();
        return;
      }

      const created = prepared.docs.map((part) => createDoc(doc.file, part as Partial<PacketDoc>));

      // Share the open PDFDocumentProxy across all split person documents before releasing the original.
      for (const person of created) {
        pdfCacheRef.current?.retain(person.id, doc.file);
      }

      // Edits made while the pages were being read stay in the original, which is not separated again.
      const keep = hasUserEdits(doc);
      const original = { parts: Array.from({ length: doc.pageCount }, (_, i) => ({ page: i + 1 })) };
      setPacket((prev) =>
        prev.flatMap((d) => (d.id !== docId ? [d] : keep ? [...created, { ...d, ...original }] : created))
      );

      if (!keep) {
        setActiveId((id) => (id === docId ? created[0].id : id));
        void pdfCacheRef.current?.release(docId);
      }

      try {
        for (const person of created) {
          if (!person.pages[1]) {
            await scanPage(
              person.id,
              person,
              1,
              blurBoost,
              undefined,
              person.rotations[1],
              notebookMode,
              { probeCanvas: prepared.probeCanvases.get(person.parts?.[0]?.page ?? 1) }
            );
          }
          await scanAllRemainingPages(person.id, prepared.probeCanvases);
        }
      } finally {
        if (!keep) {
          releaseDocCanvases(docId);
        }
      }
    },
    [blurBoost, notebookMode, releaseDocCanvases, scanAllRemainingPages, scanPage]
  );

  const readPage = useCallback(
    async (
      doc: PacketDoc,
      page: number,
      options: { type?: DocType; rotation?: PageRotation; blurBoost?: boolean; notebookMode?: boolean } = {}
    ) => {
      const done = await scanPage(
        doc.id,
        doc,
        page,
        options.blurBoost ?? blurBoost,
        options.type,
        options.rotation ?? doc.rotations[page] ?? 0,
        options.notebookMode ?? notebookMode
      );
      if (done) await separatePeople(doc.id);
    },
    [blurBoost, notebookMode, scanPage, separatePeople]
  );

  const handleFilesAdded = useCallback(
    async (fileList: FileList | File[]) => {
      const all = Array.from(fileList);
      const files = all.filter(isSupportedFile);
      const rejected = all.filter((f) => !isSupportedFile(f)).map((f) => f.name);
      setNotice(
        rejected.length ? `Not opened: ${rejected.join(", ")}. Choose an image or a PDF.` : null
      );
      if (!files.length) return;

      const created = files.map((file) => createDoc(file));

      setPacket((prev) => [...created, ...prev]);
      setActiveId(created[0].id);
      setShowScanPane(true);

      // Files opened while others are being read wait for their turn.
      readQueueRef.current = readQueueRef.current.then(async () => {
        for (const doc of created) {
          await readPage(doc, 1).catch(() =>
            setNotice(`${doc.name} was not read to the end. Close it and open it again.`)
          );
        }
      });
      await readQueueRef.current;
    },
    [readPage]
  );

  // Instant 0ms switch for already-scanned pages; only scans if not in page cache!
  const handlePageChange = (nextPage: number) => {
    if (!activeDoc) return;
    if (activeDoc.pages[nextPage]) {
      updateDoc(activeDoc.id, (d) => ({
        ...d,
        currentPage: nextPage,
        scanError: null,
      }));
    } else {
      void readPage(activeDoc, nextPage);
    }
  };

  const handleRotatePage = () => {
    if (!activeDoc || isScanning) return;
    const nextRot = nextPageRotation(activeRotation);
    void readPage(activeDoc, activeDoc.currentPage, { type: activePageCache?.docType, rotation: nextRot });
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

  /** Takes one page's reading of a field for the whole document. No page means none is chosen any more. */
  const withConfirmed = (d: PacketDoc, key: string, page?: number): PacketDoc => ({
    ...d,
    pages: Object.fromEntries(
      Object.entries(d.pages).map(([n, pg]) => [
        n,
        // Only the pages of a card repeat each other, so other papers keep their own choices.
        +n === page || pg.docType === "citizenship"
          ? { ...pg, fields: pg.fields.map((f) => (f.key === key ? { ...f, confirmed: +n === page } : f)) }
          : pg,
      ])
    ),
  });
  const confirmField = (key: string, page: number) => {
    if (activeDoc) updateDoc(activeDoc.id, (d) => withConfirmed(d, key, page));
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

      const next = {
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
      return isNepaliChanged || isEnglishChanged ? withConfirmed(next, key) : next;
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
  const effectiveScope: ExportScope = isMultiPageDoc ? exportScope : "current";
  const scannedPages = useMemo(
    () => (activeDocPages ? new Set(Object.keys(activeDocPages).map(Number)) : EMPTY_PAGE_SET),
    [activeDocPages]
  );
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
            return mod.buildMultiPageMarkdown(docName(doc), doc.pageCount, exportPages);
          }
          return mod.buildMultiPageExportJson({
            file: docName(doc),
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
          doc ? docName(doc) : "Document",
          doc?.currentPage || 1,
          pageDocType,
          pageFields,
          pageLines,
          pageTables,
          pageTranslated
        );
      }
      return mod.buildExportJson({
        file: doc ? docName(doc) : null,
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
      ? exportMod.buildMultiPageMarkdown(docName(activeDoc), activeDoc.pageCount, activeExportPages)
      : exportMod.buildMarkdown(
          activeDoc ? docName(activeDoc) : "Document",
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
          file: docName(activeDoc),
          pageCount: activeDoc.pageCount,
          pages: activeExportPages,
          translationProvider: activeProvider.id,
        })
      : exportMod.buildExportJson({
          file: activeDoc ? docName(activeDoc) : null,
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

  const writeClipboard = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // The browser drops clipboard permission when reading the remaining pages outlasts the click.
      setNotice("The browser blocked copying. Choose Copy again.");
    }
  };

  const copyRaw = async () => {
    let content = activeRawContent;
    if (effectiveScope === "all" && activeDoc && needsAllPagesExportPrep(activeDoc, activeProviderKey)) {
      const readyDoc = await ensureAllPagesReadyForExport(activeDoc.id);
      if (!readyDoc) return;
      const mod = exportMod ?? (await import("./lib/export"));
      content = computeRawOutput(tab, readyDoc, "all", mod);
    }
    await writeClipboard(content);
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
      targetDoc && docName(targetDoc),
      ext,
      effectiveScope,
      targetDoc?.currentPage || 1
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  /** Certificate input for the chosen scope, reading and translating whatever is still missing. */
  const prepareCertificate = async () => {
    const mod = await import("./components/CertificatePreview");
    let doc = activeDoc;
    let tables = activeTables;
    if (doc && effectiveScope === "all") {
      if (needsAllPagesExportPrep(doc, activeProviderKey)) {
        const readyDoc = await ensureAllPagesReadyForExport(doc.id);
        if (!readyDoc) return null;
        doc = readyDoc;
      }
    } else if (doc && activePageCache) {
      const page = await translateAndCachePageTables(
        doc.id,
        doc.currentPage,
        activePageCache,
        activeProvider,
        activeProviderKey
      );
      doc = { ...doc, pages: { ...doc.pages, [doc.currentPage]: page } };
    }
    if (doc) tables = doc.pages[doc.currentPage]?.tables ?? tables;
    return {
      mod,
      tables,
      pages: doc ? buildDocCertificatePages(doc.pages) : [],
      currentPage: doc?.currentPage ?? 1,
    };
  };

  const copyCertificate = async () => {
    const ready = await prepareCertificate();
    if (!ready) return;
    await writeClipboard(
      ready.mod.buildCertificatePlainText(
        activeDocType,
        activeFields,
        ready.pages.length > 0 ? ready.pages : undefined,
        effectiveScope,
        ready.tables,
        ready.currentPage
      )
    );
  };

  const downloadWord = async () => {
    const ready = await prepareCertificate();
    if (!ready) return;
    const html = ready.mod.buildMultiPageCertificateDocHtml(
      ready.pages,
      activeDocType,
      activeFields,
      effectiveScope,
      ready.tables,
      ready.currentPage
    );
    const { buildExportFilename } = await import("./lib/export");
    const url = URL.createObjectURL(new Blob([html], { type: "application/msword" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = activeDoc
      ? buildExportFilename(docName(activeDoc), "doc", effectiveScope, ready.currentPage)
      : `${activeDocType}-translation.doc`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const printCertificate = async () => {
    const ready = await prepareCertificate();
    if (!ready) return;
    setTab("certificate");
    setShowScanPane(false);
    // The browser prints what is on screen, so wait for the document view to be painted.
    for (let frame = 0; frame < 60; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (frame > 1 && document.querySelector(".print-only-sheet")) break;
    }
    window.print();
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
            docName: docName(doc),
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
                doc,
                await getPdfCache(),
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

  /** The field the list goes to when it next opens. */
  const openFieldRef = useRef<string | null>(null);
  const focusedField = activeFields.find((f) => f.key === focusedFieldKey) ?? null;
  useEffect(() => setFocusedFieldKey(null), [activePageKey]);

  // Edits live in memory only, so leaving the page would lose them.
  const hasUnsavedEdits = useMemo(() => packet.some(hasUserEdits), [packet]);
  useEffect(() => {
    if (!hasUnsavedEdits) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsavedEdits]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      if (!files?.length) return;
      e.preventDefault();
      void handleFilesAdded(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [handleFilesAdded]);

  const removeDoc = (doc: PacketDoc) => {
    if (hasUserEdits(doc) && !window.confirm(`Close ${docName(doc)}? Your edits will be lost.`)) return;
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
    void pdfCacheRef.current?.release(doc.id);
    setPacket((prev) => {
      const next = prev.filter((x) => x.id !== doc.id);
      if (activeId === doc.id) setActiveId(next[0]?.id ?? null);
      return next;
    });
  };

  const changeDocType = (type: DocType) => {
    const pageEdited =
      activePageCache !== null &&
      (activePageCache.editDiffs.length > 0 ||
        activePageCache.fields.some((f) => f.userEdited || f.englishUserEdited));
    if (pageEdited && !window.confirm("Change the document type? Field edits on this page will be lost.")) {
      return;
    }
    void handleSwitchDocType(type);
  };

  const rescanActivePage = (
    options: { blurBoost?: boolean; notebookMode?: boolean } = {}
  ) => {
    if (!activeDoc) return;
    // A page that was never read has no type yet; let the reader detect it.
    void readPage(activeDoc, activeDoc.currentPage, { type: activePageCache?.docType, ...options });
  };

  const openFilePicker = () => fileInputRef.current?.click();
  const hasWorkspace = packet.length > 0 || showBlankForm;
  const isBusy = packet.some((d) => d.scanningPage !== null) || batchScanningDocId !== null;
  const view: WorkspaceView = !isWide && showScanPane ? "scan" : viewForTab(tab);
  const showsAllPages = effectiveScope === "all" && scannedPageCount > 1;
  const canExport = activeDoc
    ? (activePageCache !== null || showsAllPages) && !isBusy && !isPreparingExport
    : showBlankForm;
  const isPageMissing =
    activeDoc !== null &&
    activePageCache === null &&
    !(showsAllPages && (view === "certificate" || view === "text"));
  const textFormat: TextFormat = tab === "markdown" || tab === "json" ? tab : textViewMode;

  const changeView = (next: WorkspaceView) => {
    setShowScanPane(next === "scan");
    if (next === "scan") return;
    // Returning to Text keeps the format that was open.
    if (next !== viewForTab(tab)) setTab(next);
  };

  const changeTextFormat = (format: TextFormat) => {
    if (format === "markdown" || format === "json") {
      setTab(format);
      return;
    }
    setTab("text");
    setTextViewMode(format);
  };

  return (
    <div
      className="print-flow flex h-dvh flex-col overflow-hidden"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setIsDraggingFiles(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDraggingFiles(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setIsDraggingFiles(false);
        void handleFilesAdded(e.dataTransfer.files);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,application/pdf"
        aria-label="Open files"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void handleFilesAdded(e.target.files);
          e.target.value = "";
        }}
      />

      <header className="no-print flex h-13 shrink-0 items-center gap-1 border-b border-rule pr-2 pl-3">
        <h1 className="mr-auto text-lg font-semibold">Pebble Lantern</h1>
        <IconButton label="Settings" onClick={() => setShowSettings(true)}>
          <Settings className="size-4" />
        </IconButton>
        {hasWorkspace && (
          <>
            <IconButton
              label="Print or save as PDF"
              disabled={!canExport}
              onClick={() => void printCertificate()}
            >
              <Printer className="size-4" />
            </IconButton>
            <Button
              variant="primary"
              className="ml-1"
              disabled={!canExport}
              onClick={() => void downloadWord()}
            >
              Download Word
            </Button>
          </>
        )}
      </header>

      {notice && (
        <div
          role="alert"
          className="no-print flex shrink-0 items-center gap-2 border-b border-rule bg-tint py-1 pr-2 pl-3"
        >
          <span className="min-w-0 flex-1">{notice}</span>
          <IconButton label="Dismiss" onClick={() => setNotice(null)}>
            <X className="size-4" />
          </IconButton>
        </div>
      )}

      {!hasWorkspace ? (
        <main className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-desk p-4">
          {/* A blank A4 sheet: the page lands where the scan will be. */}
          <div
            className={`flex aspect-[210/297] max-h-full w-full max-w-md flex-col items-center justify-center gap-3 border-2 bg-paper p-6 text-center ${
              isDraggingFiles ? "border-action" : "border-transparent"
            }`}
          >
            <p className="text-xl font-semibold pointer-coarse:hidden">Drop scans or PDFs here</p>
            <p className="hidden text-xl font-semibold pointer-coarse:block">Open a scan or PDF</p>
            <Button variant="primary" onClick={openFilePicker}>
              Open files
            </Button>
            <Button variant="quiet" onClick={() => setShowBlankForm(true)}>
              Fill in a blank form
            </Button>
          </div>
        </main>
      ) : (
        <main
          className={`print-flow workspace min-h-0 flex-1 ${
            isDraggingFiles ? "outline-3 -outline-offset-3 outline-action" : ""
          }`}
        >
          <FileList
            files={packet.map((doc) => describeFile(doc, isPreparingExport && doc.id === activeDocId))}
            activeId={activeDocId}
            onOpen={openFilePicker}
            onSelect={setActiveId}
            onRemove={(id) => {
              const doc = packet.find((d) => d.id === id);
              if (doc) removeDoc(doc);
            }}
          />

          <section
            id="scan-pane"
            aria-label="Scan"
            className={`no-print area-scan min-h-0 min-w-0 ${isWide || view === "scan" ? "" : "hidden"}`}
          >
            <ScanCanvas
              imageUrl={activeImageUrl}
              imageSize={activeImageSize}
              lines={activeLines}
              tables={activeTables}
              fields={activeFields}
              focusedField={focusedField}
              hasFile={activeDoc !== null}
              pageCount={activeDoc?.pageCount ?? 1}
              currentPage={activePageNum}
              scannedPages={scannedPages}
              isBatchScanning={isBatchScanningActive}
              isRunning={isScanning || isBatchScanningActive}
              isBusy={isBusy}
              statusText={activeDoc?.statusText ?? ""}
              error={activeDoc?.scanError ?? null}
              blurBoost={blurBoost}
              onToggleBlurBoost={() => {
                setBlurBoost(!blurBoost);
                rescanActivePage({ blurBoost: !blurBoost });
              }}
              notebookMode={notebookMode}
              onToggleNotebookMode={() => {
                setNotebookMode(!notebookMode);
                rescanActivePage({ notebookMode: !notebookMode });
              }}
              suppressStamps={suppressStamps}
              onToggleStamps={() => {
                setSuppressStamps((suppressStampsRef.current = !suppressStamps));
                rescanActivePage();
              }}
              onRotate={handleRotatePage}
              onOpenFiles={openFilePicker}
              onPageChange={handlePageChange}
              onScanAll={() => {
                if (activeDoc) void scanAllRemainingPages(activeDoc.id);
              }}
              onCancelBatchScan={() => {
                if (activeDoc) handleCancelBatchScan(activeDoc.id);
              }}
              onAssignLineToField={(key, line) => void handleAssignLineToField(key, line)}
              onRescan={() => rescanActivePage()}
            />
          </section>

          <OutputTabs
            view={view}
            showScan={!isWide}
            tableCount={activeTables.length}
            docType={activeDocType}
            onViewChange={changeView}
            onDocTypeChange={changeDocType}
          />

          <section
            id="output-pane"
            role="tabpanel"
            aria-labelledby={`tab-${viewForTab(tab)}`}
            className={`print-flow area-output flex min-h-0 min-w-0 flex-col lg:border-l lg:border-rule ${
              view === "scan" ? "hidden" : ""
            }`}
          >
            {(view === "certificate" || view === "text") && !isPageMissing && (
              <div className="no-print flex shrink-0 flex-wrap items-center gap-2 border-b border-rule px-3 py-1.5">
                {view === "text" && (
                  <Segmented
                    label="Text format"
                    options={TEXT_FORMATS}
                    value={textFormat}
                    onChange={changeTextFormat}
                  />
                )}
                {isMultiPageDoc && (
                  <Segmented
                    label="Pages"
                    options={EXPORT_SCOPES}
                    value={exportScope}
                    onChange={setExportScope}
                  />
                )}
                <div className="ml-auto flex gap-2">
                  <Button
                    disabled={!canExport}
                    onClick={() => void (view === "text" ? copyRaw() : copyCertificate())}
                  >
                    {copied ? "Copied" : "Copy"}
                  </Button>
                  {view === "text" && (
                    <Button disabled={!canExport} onClick={() => void downloadRaw()}>
                      Download
                    </Button>
                  )}
                </div>
                {effectiveScope === "all" && hasUnscannedPages && (
                  <p className="w-full text-review">
                    {scannedPageCount} of {activeDoc?.pageCount} pages read. Downloading reads the rest first.
                  </p>
                )}
                {translationStatus.usedFallback && (
                  <p role="alert" className="w-full text-danger">
                    The translation service failed, so the built-in glossary was used.
                  </p>
                )}
              </div>
            )}

            <div className="print-flow min-h-0 flex-1 overflow-auto">
              {isPageMissing ? (
                <p className="p-4 text-muted">
                  {activeDoc?.scanError
                    ? "This page could not be read"
                    : isScanning
                      ? "Reading this page"
                      : "Waiting to be read"}
                </p>
              ) : (
                <Suspense fallback={null}>
                  {tab === "fields" && (
                    <FieldEditor
                      key={activePageKey}
                      fields={activeFields}
                      page={activePageNum}
                      pages={activeCertificatePages}
                      pageCount={activeDoc?.pageCount ?? 1}
                      startKeyRef={openFieldRef}
                      onChangeField={handleChangeField}
                      onFocusField={setFocusedFieldKey}
                      onConfirmField={confirmField}
                    />
                  )}
                  {tab === "tables" && (
                    <TablePreview tables={activeTables} onChangeTableCell={handleChangeTableCell} />
                  )}
                  {viewForTab(tab) === "text" && (
                    <pre
                      tabIndex={0}
                      className={`min-h-full p-4 break-words whitespace-pre-wrap ${
                        tab === "json" ? "font-mono text-sm" : "font-sans"
                      }`}
                    >
                      {activeRawContent}
                    </pre>
                  )}
                  {tab === "certificate" && (
                    <CertificatePreview
                      docType={activeDocType}
                      fields={activeFields}
                      tables={activeTables}
                      pages={activeCertificatePages}
                      pageCount={activeDoc?.pageCount ?? 1}
                      exportScope={effectiveScope}
                      onOpenField={(key, page) => {
                        openFieldRef.current = key;
                        if (page) handlePageChange(page);
                        setTab("fields");
                      }}
                    />
                  )}
                </Suspense>
              )}
            </div>
          </section>
        </main>
      )}

      <Suspense fallback={null}>
        {showSettings && (
          <SettingsDialog
            externalEnabled={externalEnabled}
            onExternalEnabledChange={setExternalEnabled}
            endpoint={externalEndpoint}
            onEndpointChange={setExternalEndpoint}
            isEndpointValid={hasValidExternalEndpoint}
            apiKey={externalApiKey}
            onApiKeyChange={setExternalApiKey}
            correctionCount={totalExportItems}
            canExportCorrections={packet.length > 0 && !isExportingDataset}
            onExportCorrections={() => {
              setExportFailedPages([]);
              setShowSettings(false);
              setShowDatasetExportDialog(true);
            }}
            onClose={() => setShowSettings(false)}
          />
        )}
        {showDatasetExportDialog && (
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
        )}
      </Suspense>
    </div>
  );
}
