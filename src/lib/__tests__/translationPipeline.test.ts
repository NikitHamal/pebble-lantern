import { afterEach, describe, expect, it, vi } from "vitest";
import { getDemoSample, type ExtractedField } from "../docParsers";
import {
  buildMultiPageExportPayload,
  buildMultiPageMarkdown,
  buildMultiPageText,
  type ExportPageData,
} from "../export";
import { LIMITS } from "../limits";
import { stripMarkdownTables, type TableResult } from "../table";
import {
  DEFAULT_TRANSLATION_CONCURRENCY,
  computeTranslationFingerprint,
  createBoundedTaskPool,
  createPageTranslationCoordinator,
  extractCanonicalProseText,
  runWithConcurrency,
} from "../translationPipeline";
import {
  createHttpTranslationProvider,
  defaultOfflineTranslator,
  translateTables,
  translateTextWithProtection,
  type TranslationProvider,
} from "../translator";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeTable(pageNum: number): TableResult {
  const grid = [
    ["कित्ता नं.", "क्षेत्रफल"],
    [`१०${pageNum}`, "०-४-२-०"],
  ];
  const markdown = [
    "| कित्ता नं. | क्षेत्रफल |",
    "| --- | --- |",
    `| १०${pageNum} | ०-४-२-० |`,
  ].join("\n");
  return {
    box: [10, 100, 400, 120],
    rows: 2,
    cols: 2,
    grid,
    cells: [
      { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "कित्ता नं." },
      { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "क्षेत्रफल" },
      { row: 1, col: 0, rowSpan: 1, colSpan: 1, text: `१०${pageNum}` },
      { row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "०-४-२-०" },
    ],
    markdown,
  };
}

interface SimulatedPage {
  pageNum: number;
  plainText: string;
  proseText: string;
  tables: TableResult[];
  fields: ExtractedField[];
  translatedText?: string;
  translationProviderId?: string;
  translationFingerprint?: string;
}

function makeTableBearingPage(pageNum: number, fields: ExtractedField[]): SimulatedPage {
  const table = makeTable(pageNum);
  const prose = `जिल्ला प्रशासन कार्यालय, काठमाडौं — पृष्ठ ${pageNum}`;
  return {
    pageNum,
    plainText: `${prose}\n\n${table.markdown}`,
    proseText: prose,
    tables: [table],
    fields,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("extractCanonicalProseText and unified computeTranslationFingerprint", () => {
  it("strips markdown tables when tables.length > 0 and yields identical fingerprints across scanPage, active view, and export", async () => {
    const sample = getDemoSample("lalpurja");
    const page = makeTableBearingPage(1, sample.fields);
    const providerKey = "http:https://translate.example.test/translate:";

    // Even if proseText is omitted on a legacy/partial page cache, stripping plainText matches proseText.
    const fromFullPage = extractCanonicalProseText(page);
    const fromPlainOnly = extractCanonicalProseText({
      plainText: page.plainText,
      tables: page.tables,
    });
    const fromActiveView = stripMarkdownTables(page.proseText);

    expect(fromFullPage).toBe(fromActiveView);
    expect(fromPlainOnly).toBe(fromActiveView);
    expect(fromFullPage).not.toContain("| कित्ता नं.");

    const fpScanPage = computeTranslationFingerprint(fromFullPage, page.fields, providerKey);
    const fpActiveView = computeTranslationFingerprint(fromActiveView, page.fields, providerKey);
    const fpExport = computeTranslationFingerprint(
      extractCanonicalProseText(page),
      page.fields,
      providerKey
    );

    expect(fpScanPage).toBe(fpActiveView);
    expect(fpExport).toBe(fpActiveView);

    // End-to-end check: batch scan -> active view -> multi-page export triggers only 1 external request.
    let networkCalls = 0;
    const provider: TranslationProvider = {
      id: "custom-http",
      name: "Mock HTTP",
      isOffline: false,
      translate: vi.fn(async (text: string) => {
        networkCalls += 1;
        return `EN(${text})`;
      }),
    };

    const coordinator = createPageTranslationCoordinator();
    const cache = new Map<number, SimulatedPage>([[1, { ...page }]]);

    const translatePageIfNeeded = async (pg: SimulatedPage) => {
      const canonical = extractCanonicalProseText(pg);
      const fp = computeTranslationFingerprint(canonical, pg.fields, providerKey);
      if (pg.translationFingerprint === fp && pg.translatedText !== undefined) {
        return pg.translatedText;
      }
      const res = await coordinator.translate({
        docId: "doc-1",
        pageNum: pg.pageNum,
        fingerprint: fp,
        text: canonical,
        provider,
      });
      pg.translatedText = res.text;
      pg.translationProviderId = res.providerId;
      pg.translationFingerprint = fp;
      return res.text;
    };

    // 1. Batch scan caches page 1
    await translatePageIfNeeded(cache.get(1)!);
    // 2. Active page view checks cache
    await translatePageIfNeeded(cache.get(1)!);
    // 3. Multi-page export checks cache
    await translatePageIfNeeded(cache.get(1)!);

    expect(networkCalls).toBe(1);
    expect(cache.get(1)!.translatedText).toContain("EN(");
  });

  it("invalidates fingerprint when external provider key changes", () => {
    const sample = getDemoSample("citizenship");
    const fp1 = computeTranslationFingerprint("नेपाल सरकार", sample.fields, "http:https://a.test/t:");
    const fp2 = computeTranslationFingerprint("नेपाल सरकार", sample.fields, "http:https://b.test/t:");
    expect(fp1).not.toBe(fp2);
  });
});

describe("createPageTranslationCoordinator in-flight deduplication and AbortController cancellation", () => {
  it("deduplicates concurrent requests for the same (docId, pageNum, fingerprint) and survives single-subscriber abort", async () => {
    let fetchCalls = 0;
    let resolveExternal!: (value: string) => void;
    let capturedSignal: AbortSignal | undefined;

    const provider: TranslationProvider = {
      id: "custom-http",
      name: "Mock HTTP",
      isOffline: false,
      translate: vi.fn(async (_text, opts) => {
        fetchCalls += 1;
        capturedSignal = opts?.signal;
        return new Promise<string>((resolve, reject) => {
          resolveExternal = resolve;
          opts?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true }
          );
        });
      }),
    };

    const coordinator = createPageTranslationCoordinator();
    const batchController = new AbortController();
    const viewController = new AbortController();

    // Background batch translation starts for page 2
    const pBatch = coordinator.translate({
      docId: "doc-1",
      pageNum: 2,
      fingerprint: "fp-2",
      text: "जिल्ला प्रशासन कार्यालय",
      provider,
      signal: batchController.signal,
    });

    expect(coordinator.isInFlight("doc-1", 2, "fp-2")).toBe(true);

    // User switches to page 2 while background translation is still in flight
    const pView = coordinator.translate({
      docId: "doc-1",
      pageNum: 2,
      fingerprint: "fp-2",
      text: "जिल्ला प्रशासन कार्यालय",
      provider,
      signal: viewController.signal,
    });

    await vi.waitFor(() => expect(fetchCalls).toBe(1));

    // User navigates away from page 2 -> viewController aborts, but batch still needs the result
    viewController.abort();
    const viewRes = await pView;
    expect(viewRes.error).toBe("Aborted");
    expect(capturedSignal?.aborted).toBe(false);

    // Background request completes normally
    resolveExternal("District Administration Office");
    const batchRes = await pBatch;
    expect(batchRes.text).toBe("District Administration Office");
    expect(batchRes.usedFallback).toBe(false);
    expect(fetchCalls).toBe(1);
    expect(coordinator.isInFlight("doc-1", 2, "fp-2")).toBe(false);
  });

  it("aborts in-flight HTTP requests immediately on batch cancel, document removal (abortDoc), and unmount (abortAll)", async () => {
    const signals: AbortSignal[] = [];
    const fetchSpy = vi.fn((_url: unknown, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true }
        );
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const provider = createHttpTranslationProvider({
      endpointUrl: "https://translate.example.test/translate",
      timeoutMs: 30_000,
    });
    const coordinator = createPageTranslationCoordinator();

    // 1. Batch cancel aborts sole subscriber's in-flight request
    const batchController = new AbortController();
    const p1 = coordinator.translate({
      docId: "doc-a",
      pageNum: 1,
      fingerprint: "fp-1",
      text: "नेपाल सरकार",
      provider,
      signal: batchController.signal,
    });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0].aborted).toBe(false);
    batchController.abort();
    const r1 = await p1;
    expect(signals[0].aborted).toBe(true);
    expect(r1.error).toBe("Aborted");

    // 2. Document removal (abortDoc) aborts only that doc's in-flight requests
    const p2 = coordinator.translate({
      docId: "doc-remove",
      pageNum: 1,
      fingerprint: "fp-r1",
      text: "नेपाल सरकार",
      provider,
    });
    const p3 = coordinator.translate({
      docId: "doc-keep",
      pageNum: 1,
      fingerprint: "fp-k1",
      text: "नेपाल सरकार",
      provider,
    });
    await vi.waitFor(() => expect(signals).toHaveLength(3));
    coordinator.abortDoc("doc-remove");
    expect(signals[1].aborted).toBe(true);
    expect(signals[2].aborted).toBe(false);

    // 3. Unmount (abortAll) aborts remaining in-flight requests
    coordinator.abortAll();
    expect(signals[2].aborted).toBe(true);
    await Promise.all([p2, p3]);
  });
});

describe("bounded concurrency, page ordering, and offline guardrails", () => {
  it("bounds export concurrency to 4 and preserves exact page ordering in multi-page outputs", async () => {
    let active = 0;
    let peak = 0;
    const sample = getDemoSample("citizenship");
    const pageNums = Array.from({ length: 12 }, (_, i) => i + 1);

    const translated = await runWithConcurrency(
      pageNums,
      DEFAULT_TRANSLATION_CONCURRENCY,
      async (pageNum) => {
        active += 1;
        peak = Math.max(peak, active);
        // Deliberately invert latency so later pages finish before earlier pages
        await sleep((13 - pageNum) * 2);
        active -= 1;
        return `Translated Page ${pageNum}`;
      }
    );

    expect(peak).toBeLessThanOrEqual(DEFAULT_TRANSLATION_CONCURRENCY);
    expect(peak).toBe(DEFAULT_TRANSLATION_CONCURRENCY);
    expect(translated).toEqual(pageNums.map((n) => `Translated Page ${n}`));

    // Verify exact ordering in buildMultiPageText, buildMultiPageMarkdown, and buildMultiPageExportPayload
    const exportPages: ExportPageData[] = pageNums.map((pageNum, idx) => ({
      page: pageNum,
      documentType: "citizenship",
      fields: sample.fields,
      tables: [],
      lines: [{ text: `पृष्ठ ${pageNum}`, confidence: 0.95, box: [0, 0, 100, 20], ms: 1 }],
      plainText: `पृष्ठ ${pageNum}`,
      translationProvider: "custom-http",
      translatedText: translated[idx],
    }));

    const multiText = buildMultiPageText(exportPages, "translated");
    const multiMd = buildMultiPageMarkdown("packet.pdf", 12, exportPages);
    const multiPayload = buildMultiPageExportPayload({
      file: "packet.pdf",
      pageCount: 12,
      pages: exportPages,
      translationProvider: "custom-http",
    });

    expect(multiPayload.pages.map((p) => p.page)).toEqual(pageNums);
    for (let i = 1; i < pageNums.length; i++) {
      expect(multiText.indexOf(`=== Page ${i} ===`)).toBeLessThan(
        multiText.indexOf(`=== Page ${i + 1} ===`)
      );
      expect(multiMd.indexOf(`## Page ${i} —`)).toBeLessThan(
        multiMd.indexOf(`## Page ${i + 1} —`)
      );
    }
  });

  it("preserves LIMITS.pages = 300, zero network traffic in offline mode, and untouched translateTables", async () => {
    expect(LIMITS.pages).toBe(300);

    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const coordinator = createPageTranslationCoordinator();
    const res = await coordinator.translate({
      docId: "doc-offline",
      pageNum: 1,
      fingerprint: "offline-glossary::नेपाल सरकार::",
      text: "नेपाल सरकार",
      provider: defaultOfflineTranslator,
    });
    expect(res.providerId).toBe("offline-glossary");
    expect(res.usedFallback).toBe(false);
    expect(res.text).toContain("Government of Nepal");
    expect(fetchSpy).not.toHaveBeenCalled();

    const tableRes = await translateTables([makeTable(1)], defaultOfflineTranslator);
    expect(tableRes.tables).toHaveLength(1);
    expect(tableRes.tables[0].englishGrid?.[0]?.[0]).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("before-and-after latency benchmarks (batch scan overlap, export concurrency, table dedupe)", () => {
  const OCR_MS = 300;
  const HTTP_MS = 200;

  async function measureSerializedBatchScan(pageCount: number): Promise<number> {
    const start = Date.now();
    const run = (async () => {
      for (let p = 1; p <= pageCount; p++) {
        await sleep(OCR_MS);
        await sleep(HTTP_MS);
      }
    })();
    await vi.runAllTimersAsync();
    await run;
    return Date.now() - start;
  }

  async function measurePipelinedBatchScan(pageCount: number): Promise<{
    elapsedMs: number;
    peakTranslationConcurrency: number;
    ocrDidNotWaitForTranslation: boolean;
  }> {
    const pool = createBoundedTaskPool(DEFAULT_TRANSLATION_CONCURRENCY);
    let activeTrans = 0;
    let peakTrans = 0;
    let firstTransFinishedAt = Number.POSITIVE_INFINITY;
    let secondOcrStartedAt = 0;

    const start = Date.now();
    const run = (async () => {
      for (let p = 1; p <= pageCount; p++) {
        if (p === 2) secondOcrStartedAt = Date.now();
        await sleep(OCR_MS);
        void pool.enqueue(async () => {
          activeTrans += 1;
          peakTrans = Math.max(peakTrans, activeTrans);
          await sleep(HTTP_MS);
          if (p === 1) firstTransFinishedAt = Date.now();
          activeTrans -= 1;
        });
      }
      await pool.whenIdle();
    })();
    await vi.runAllTimersAsync();
    await run;
    return {
      elapsedMs: Date.now() - start,
      peakTranslationConcurrency: peakTrans,
      ocrDidNotWaitForTranslation: secondOcrStartedAt < firstTransFinishedAt,
    };
  }

  it.each([10, 30])(
    "%i-page pipelined batch scan achieves >= 35% lower wall-clock time than serialized baseline",
    async (pageCount) => {
      vi.useFakeTimers();
      const serializedMs = await measureSerializedBatchScan(pageCount);
      const pipelined = await measurePipelinedBatchScan(pageCount);

      expect(pipelined.ocrDidNotWaitForTranslation).toBe(true);
      expect(pipelined.peakTranslationConcurrency).toBeLessThanOrEqual(
        DEFAULT_TRANSLATION_CONCURRENCY
      );

      const reduction = (serializedMs - pipelined.elapsedMs) / serializedMs;
      expect(reduction).toBeGreaterThanOrEqual(0.35);
    }
  );

  it.each([10, 30, 100])(
    "%i-page bounded export translation (concurrency 4) achieves >= 70% lower wall-clock time than sequential export",
    async (pageCount) => {
      vi.useFakeTimers();
      const pages = Array.from({ length: pageCount }, (_, i) => i + 1);

      // Baseline: sequential export
      const seqStart = Date.now();
      const seqRun = (async () => {
        for (const _p of pages) {
          await sleep(HTTP_MS);
        }
      })();
      await vi.runAllTimersAsync();
      await seqRun;
      const seqMs = Date.now() - seqStart;

      // Optimized: bounded concurrency 4
      let active = 0;
      let peak = 0;
      const parStart = Date.now();
      const parRun = runWithConcurrency(pages, DEFAULT_TRANSLATION_CONCURRENCY, async (p) => {
        active += 1;
        peak = Math.max(peak, active);
        await sleep(HTTP_MS);
        active -= 1;
        return p;
      });
      await vi.runAllTimersAsync();
      const out = await parRun;
      const parMs = Date.now() - parStart;

      expect(out).toEqual(pages);
      expect(peak).toBeLessThanOrEqual(DEFAULT_TRANSLATION_CONCURRENCY);

      const reduction = (seqMs - parMs) / seqMs;
      expect(reduction).toBeGreaterThanOrEqual(0.7);
    }
  );

  it("table-bearing pages issue exactly 1 external request across batch scan, active view, and export (vs 2x regression)", async () => {
    const sample = getDemoSample("lalpurja");
    const pageCount = 10;
    const pages = Array.from({ length: pageCount }, (_, i) =>
      makeTableBearingPage(i + 1, sample.fields)
    );
    const providerKey = "http:https://translate.example.test/translate:";

    let requestCount = 0;
    const provider: TranslationProvider = {
      id: "custom-http",
      name: "Mock HTTP",
      isOffline: false,
      translate: vi.fn(async (text: string) => {
        requestCount += 1;
        return `EN:${text}`;
      }),
    };

    const coordinator = createPageTranslationCoordinator(translateTextWithProtection);
    const ensureTranslated = async (pg: SimulatedPage) => {
      const canonical = extractCanonicalProseText(pg);
      const fp = computeTranslationFingerprint(canonical, pg.fields, providerKey);
      if (pg.translationFingerprint === fp && pg.translatedText !== undefined) return;
      const res = await coordinator.translate({
        docId: "doc-table-bench",
        pageNum: pg.pageNum,
        fingerprint: fp,
        text: canonical,
        provider,
      });
      pg.translatedText = res.text;
      pg.translationFingerprint = fp;
    };

    // 1. Batch scan translates all 10 table pages
    await runWithConcurrency(pages, DEFAULT_TRANSLATION_CONCURRENCY, ensureTranslated);
    // 2. User inspects every page in active view
    for (const pg of pages) {
      await ensureTranslated(pg);
    }
    // 3. Multi-page export verifies all pages
    await runWithConcurrency(pages, DEFAULT_TRANSLATION_CONCURRENCY, ensureTranslated);

    expect(requestCount).toBe(pageCount);
  });
});
