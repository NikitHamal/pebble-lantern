import { afterEach, describe, expect, it, vi } from "vitest";
import { getDemoSample, type ExtractedField } from "../docParsers";
import { OcrClient, type LineResult } from "../ocrClient";
import {
  collectEntitiesFromFields,
  createHttpTranslationProvider,
  defaultOfflineTranslator,
  translateTextWithProtection,
  type TranslationResult,
} from "../translator";
import {
  computeEntitySignature,
  computeTablesTranslationKey,
  computeTranslationFingerprint,
  createFrameLineBatcher,
  createTranslationController,
  extractCanonicalProseText,
  needsTranslatedOutput,
  shouldRunTranslation,
  TRANSLATION_DEBOUNCE_MS,
  type OutputTab,
  type TextViewMode,
  type TranslationResultTarget,
} from "../translationGate";

const SAMPLE_LINES: LineResult[] = Array.from({ length: 60 }, (_, i) => ({
  text:
    i % 2 === 0
      ? "जिल्ला प्रशासन कार्यालय, काठमाडौं"
      : "बूढानीलकण्ठ नगरपालिका, काठमाडौं निवासी आभास बस्नेत ले मिति २०८१-०९-१५ मा रु. ४,८५० बुझाएको प्रमाणित गरिन्छ।",
  confidence: 0.95,
  box: [20, 20 + i * 24, 500, 20],
  ms: 3,
  isTableCell: false,
}));

function makeState(overrides: Partial<Parameters<ReturnType<typeof createTranslationController>["sync"]>[0]> = {}) {
  const sample = getDemoSample("citizenship");
  const entities = collectEntitiesFromFields(sample.fields);
  return {
    pageKey: "doc-1:1",
    rawText: SAMPLE_LINES.map((l) => l.text).join("\n"),
    tab: "fields" as OutputTab,
    textViewMode: "translated" as TextViewMode,
    isScanning: false,
    entities,
    entitySignature: computeEntitySignature(entities),
    provider: defaultOfflineTranslator,
    providerKey: defaultOfflineTranslator.id,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("translation gating predicates", () => {
  it("requires translation only for markdown, json, or text in translated mode", () => {
    expect(needsTranslatedOutput("fields", "translated")).toBe(false);
    expect(needsTranslatedOutput("tables", "translated")).toBe(false);
    expect(needsTranslatedOutput("certificate", "translated")).toBe(false);
    expect(needsTranslatedOutput("text", "raw")).toBe(false);
    expect(needsTranslatedOutput("text", "translated")).toBe(true);
    expect(needsTranslatedOutput("markdown", "raw")).toBe(true);
    expect(needsTranslatedOutput("json", "raw")).toBe(true);
  });

  it("blocks translation while scanning or when raw text is blank", () => {
    expect(
      shouldRunTranslation({ tab: "text", textViewMode: "translated", isScanning: true, rawText: "नेपाल सरकार" })
    ).toBe(false);
    expect(
      shouldRunTranslation({ tab: "markdown", textViewMode: "translated", isScanning: false, rawText: "   " })
    ).toBe(false);
    expect(
      shouldRunTranslation({ tab: "text", textViewMode: "translated", isScanning: false, rawText: "नेपाल सरकार" })
    ).toBe(true);
  });
});

describe("createTranslationController", () => {
  it("triggers zero translation calls while streaming 60 lines and exactly one pass upon scan completion on a translated tab", async () => {
    const translateSpy = vi.fn(translateTextWithProtection);
    const results: TranslationResult[] = [];
    const controller = createTranslationController({
      translate: translateSpy,
      onReset: () => {},
      onLoading: () => {},
      onResult: (res) => results.push(res),
    });

    // Simulate 60 streamed lines arriving while isScanning === true on the text (translated) tab
    for (let i = 1; i <= SAMPLE_LINES.length; i++) {
      const partialText = SAMPLE_LINES.slice(0, i)
        .map((l) => l.text)
        .join("\n");
      controller.sync(
        makeState({
          tab: "text",
          textViewMode: "translated",
          isScanning: true,
          rawText: partialText,
        })
      );
    }

    expect(translateSpy).toHaveBeenCalledTimes(0);

    // Scan completes -> runs exactly once
    controller.sync(
      makeState({
        tab: "text",
        textViewMode: "translated",
        isScanning: false,
      })
    );

    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(results[0].text).toContain("District Administration Office");
    controller.dispose();
  });

  it("skips translation and external HTTP requests during 20 field keystrokes on the fields tab, then translates once on switching to text/markdown/json", async () => {
    const fetchSpy = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { q?: string };
      return new Response(JSON.stringify({ translatedText: `EN: ${body.q ?? ""}` }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const httpProvider = createHttpTranslationProvider({
      endpointUrl: "https://translate.example.test/translate",
    });

    const sample = getDemoSample("citizenship");
    const translateSpy = vi.fn(translateTextWithProtection);
    let latestText = "";

    const controller = createTranslationController({
      translate: translateSpy,
      onReset: () => {
        latestText = "";
      },
      onLoading: () => {},
      onResult: (res) => {
        latestText = res.text;
      },
    });

    let currentFields: ExtractedField[] = sample.fields;
    for (let k = 0; k < 20; k++) {
      currentFields = currentFields.map((f) =>
        f.key === "fullName" ? { ...f, nepali: "आभास बस्नेत", english: `Aavash Basnet ${k}` } : f
      );
      const entities = collectEntitiesFromFields(currentFields);
      controller.sync(
        makeState({
          tab: "fields",
          entities,
          entitySignature: computeEntitySignature(entities),
          provider: httpProvider,
          providerKey: "http:https://translate.example.test/translate:",
        })
      );
    }

    expect(translateSpy).toHaveBeenCalledTimes(0);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Switch to text (translated) tab -> runs once with latest locked entity
    const finalEntities = collectEntitiesFromFields(currentFields);
    const finalSig = computeEntitySignature(finalEntities);
    controller.sync(
      makeState({
        tab: "text",
        textViewMode: "translated",
        entities: finalEntities,
        entitySignature: finalSig,
        provider: httpProvider,
        providerKey: "http:https://translate.example.test/translate:",
      })
    );

    await vi.waitFor(() => expect(latestText).toContain("Aavash Basnet 19"));
    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Switching to markdown and json tabs reuses the up-to-date translation with zero extra calls
    controller.sync(
      makeState({
        tab: "markdown",
        entities: finalEntities,
        entitySignature: finalSig,
        provider: httpProvider,
        providerKey: "http:https://translate.example.test/translate:",
      })
    );
    controller.sync(
      makeState({
        tab: "json",
        entities: finalEntities,
        entitySignature: finalSig,
        provider: httpProvider,
        providerKey: "http:https://translate.example.test/translate:",
      })
    );

    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("produces a stable entity signature so edits to non-entity fields skip re-translation", async () => {
    const sample = getDemoSample("citizenship");
    const translateSpy = vi.fn(translateTextWithProtection);
    const results: TranslationResult[] = [];

    const controller = createTranslationController({
      translate: translateSpy,
      onReset: () => {},
      onLoading: () => {},
      onResult: (res) => results.push(res),
    });

    const initialEntities = collectEntitiesFromFields(sample.fields);
    const initialSig = computeEntitySignature(initialEntities);

    controller.sync(
      makeState({
        tab: "text",
        textViewMode: "translated",
        entities: initialEntities,
        entitySignature: initialSig,
      })
    );
    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(translateSpy).toHaveBeenCalledTimes(1);

    // Edit non-entity field (citizenshipNo / wardNo) -> new array reference, identical locked entity signature
    const editedNonEntityFields = sample.fields.map((f) =>
      f.key === "citizenshipNo" || f.key === "wardNo" ? { ...f, english: `${f.english}-edited` } : f
    );
    const editedEntities = collectEntitiesFromFields(editedNonEntityFields);
    const editedSig = computeEntitySignature(editedEntities);
    expect(editedSig).toBe(initialSig);

    controller.sync(
      makeState({
        tab: "text",
        textViewMode: "translated",
        entities: editedEntities,
        entitySignature: editedSig,
      })
    );

    expect(translateSpy).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("debounces rapid external endpoint URL and locked entity edits by 250 ms and aborts superseded in-flight requests", async () => {
    vi.useFakeTimers();

    const receivedSignals: AbortSignal[] = [];
    const fetchSpy = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.signal) receivedSignals.push(init.signal);
      const body = JSON.parse(String(init?.body ?? "{}")) as { q?: string };
      return new Response(JSON.stringify({ translatedText: `[${String(url)}] ${body.q ?? ""}` }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const results: TranslationResult[] = [];
    const controller = createTranslationController({
      debounceMs: TRANSLATION_DEBOUNCE_MS,
      onReset: () => {},
      onLoading: () => {},
      onResult: (res) => results.push(res),
    });

    // Initial offline translation on text tab
    controller.sync(makeState({ tab: "text", textViewMode: "translated" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Rapidly type an external endpoint URL while on the translated tab
    const urlSteps = [
      "https://api.test/t",
      "https://api.test/tr",
      "https://api.test/tra",
      "https://api.test/translate",
    ];
    for (const url of urlSteps) {
      controller.sync(
        makeState({
          tab: "text",
          textViewMode: "translated",
          provider: createHttpTranslationProvider({ endpointUrl: url }),
          providerKey: `http:${url}:`,
        })
      );
      await vi.advanceTimersByTimeAsync(80);
    }

    // Still within 250 ms debounce window after final keystroke -> 0 HTTP requests yet
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Advance past 250 ms -> exactly 1 HTTP request fires with final URL
    await vi.advanceTimersByTimeAsync(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe("https://api.test/translate");
    expect(results).toHaveLength(2);

    // Now test aborting an in-flight request when a locked entity changes
    let resolveSlowFetch!: (res: Response) => void;
    fetchSpy.mockImplementationOnce(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          if (init?.signal) receivedSignals.push(init.signal);
          resolveSlowFetch = resolve;
        })
    );

    const sample = getDemoSample("citizenship");
    const ent1 = collectEntitiesFromFields(
      sample.fields.map((f) => (f.key === "fullName" ? { ...f, nepali: "आभास बस्नेत", english: "First Edit" } : f))
    );
    controller.sync(
      makeState({
        tab: "text",
        textViewMode: "translated",
        entities: ent1,
        entitySignature: computeEntitySignature(ent1),
        provider: createHttpTranslationProvider({ endpointUrl: "https://api.test/translate" }),
        providerKey: "http:https://api.test/translate:",
      })
    );
    await vi.advanceTimersByTimeAsync(TRANSLATION_DEBOUNCE_MS);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const inFlightSignal = receivedSignals[receivedSignals.length - 1];
    expect(inFlightSignal.aborted).toBe(false);

    // Supersede with another entity edit -> aborts in-flight AbortController
    const ent2 = collectEntitiesFromFields(
      sample.fields.map((f) => (f.key === "fullName" ? { ...f, nepali: "आभास बस्नेत", english: "Second Edit" } : f))
    );
    controller.sync(
      makeState({
        tab: "text",
        textViewMode: "translated",
        entities: ent2,
        entitySignature: computeEntitySignature(ent2),
        provider: createHttpTranslationProvider({ endpointUrl: "https://api.test/translate" }),
        providerKey: "http:https://api.test/translate:",
      })
    );
    expect(inFlightSignal.aborted).toBe(true);

    // Even if the aborted response resolves late, it must not overwrite state
    resolveSlowFetch(new Response(JSON.stringify({ translatedText: "STALE" }), { status: 200 }));
    await vi.advanceTimersByTimeAsync(TRANSLATION_DEBOUNCE_MS);
    expect(results[results.length - 1].text).toContain("Second Edit");
    expect(results.some((r) => r.text === "STALE")).toBe(false);

    controller.dispose();
  });

  it("resets translatedText when the active document or page changes before new translation completes", async () => {
    let translatedText = "";
    const resetSpy = vi.fn(() => {
      translatedText = "";
    });

    let resolvePage2!: (res: TranslationResult) => void;
    const translateSpy = vi.fn(
      (text: string) =>
        new Promise<TranslationResult>((resolve) => {
          if (text.includes("Page 1")) {
            resolve({ text: "Translated Page 1", providerId: "offline-glossary", usedFallback: false });
          } else {
            resolvePage2 = resolve;
          }
        })
    );

    const controller = createTranslationController({
      translate: translateSpy,
      onReset: resetSpy,
      onLoading: () => {},
      onResult: (res) => {
        translatedText = res.text;
      },
    });

    controller.sync(makeState({ pageKey: "doc-1:1", rawText: "Page 1 text", tab: "text", textViewMode: "translated" }));
    await vi.waitFor(() => expect(translatedText).toBe("Translated Page 1"));

    // Switch to page 2 -> translatedText resets immediately while page 2 translation is still pending
    controller.sync(makeState({ pageKey: "doc-1:2", rawText: "Page 2 text", tab: "text", textViewMode: "translated" }));
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(translatedText).toBe("");

    resolvePage2({ text: "Translated Page 2", providerId: "offline-glossary", usedFallback: false });
    await vi.waitFor(() => expect(translatedText).toBe("Translated Page 2"));

    // Switch to doc-2 on fields tab -> resets stale page 2 output and runs 0 translations
    controller.sync(makeState({ pageKey: "doc-2:1", rawText: "Doc 2 text", tab: "fields" }));
    expect(translatedText).toBe("");
    expect(translateSpy).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("aborts in-flight Page 1 translation on cache hit for Page 2 and binds results to originating pageKey and fingerprint", async () => {
    const signals: AbortSignal[] = [];
    let resolvePage1!: (res: TranslationResult) => void;
    const translateSpy = vi.fn(
      (_text: string, _provider: unknown, opts?: { signal?: AbortSignal }) =>
        new Promise<TranslationResult>((resolve) => {
          if (opts?.signal) signals.push(opts.signal);
          resolvePage1 = resolve;
        })
    );

    const committed: Array<{ res: TranslationResult; target: TranslationResultTarget }> = [];
    const pages: Record<number, { translatedText?: string; translationFingerprint?: string }> = {
      1: {},
      2: { translatedText: "Cached Page 2 Translation", translationFingerprint: "fp-page-2" },
    };

    const controller = createTranslationController({
      translate: translateSpy,
      onReset: () => {},
      onLoading: () => {},
      onResult: (res, target) => {
        committed.push({ res, target });
        if (target.pageKey) {
          const pageNum = Number(target.pageKey.split(":").pop());
          pages[pageNum] = {
            translatedText: res.text,
            translationFingerprint: target.fingerprint ?? undefined,
          };
        }
      },
    });

    // Start translating Page 1
    controller.sync(
      makeState({
        pageKey: "doc-1:1",
        fingerprint: "fp-page-1",
        rawText: "Page 1 Nepali text",
        tab: "text",
        textViewMode: "translated",
      })
    );
    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    // Rapidly switch to cached Page 2 before Page 1 settles
    controller.sync(
      makeState({
        pageKey: "doc-1:2",
        fingerprint: "fp-page-2",
        isCached: true,
        rawText: "Page 2 Nepali text",
        tab: "text",
        textViewMode: "translated",
      })
    );

    // Page 1's AbortController is aborted immediately and Page 2 is not re-translated
    expect(signals[0].aborted).toBe(true);
    expect(translateSpy).toHaveBeenCalledTimes(1);

    // Even if Page 1's promise resolves late, Page 2's cached translation remains intact
    resolvePage1({ text: "Late Page 1 Translation", providerId: "custom-http", usedFallback: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(committed).toHaveLength(0);
    expect(pages[2].translatedText).toBe("Cached Page 2 Translation");
    expect(pages[2].translationFingerprint).toBe("fp-page-2");

    // Switching back to uncached Page 1 and letting it settle commits with Page 1's target
    controller.sync(
      makeState({
        pageKey: "doc-1:1",
        fingerprint: "fp-page-1",
        rawText: "Page 1 Nepali text",
        tab: "text",
        textViewMode: "translated",
      })
    );
    expect(translateSpy).toHaveBeenCalledTimes(2);
    resolvePage1({ text: "Fresh Page 1 Translation", providerId: "custom-http", usedFallback: false });
    await vi.waitFor(() => expect(committed).toHaveLength(1));
    expect(committed[0].target).toEqual({ pageKey: "doc-1:1", fingerprint: "fp-page-1" });
    expect(pages[1].translatedText).toBe("Fresh Page 1 Translation");
    expect(pages[2].translatedText).toBe("Cached Page 2 Translation");

    controller.dispose();
  });

  it("invalidates prose and table cache keys when external endpoint URL or API key changes and strips raw Markdown tables from canonical prose", () => {
    const sample = getDemoSample("citizenship");
    const rawWithTable = "नेपाल सरकार\n\n| क्र.सं. | विवरण |\n| --- | --- |\n| १ | कर |\n\nअन्तिम हरफ";
    const canonical = extractCanonicalProseText({
      proseText: rawWithTable,
      plainText: rawWithTable,
      tables: [{ box: [0, 0, 100, 50], rows: 2, cols: 2, grid: [], cells: [], markdown: "" }],
    });
    expect(canonical).toBe("नेपाल सरकार\n\nअन्तिम हरफ");
    expect(canonical).not.toContain("|");

    // Same canonical prose from plainText fallback when proseText is omitted
    const canonicalFromPlain = extractCanonicalProseText({
      plainText: rawWithTable,
      tables: [{ box: [0, 0, 100, 50], rows: 2, cols: 2, grid: [], cells: [], markdown: "" }],
    });
    expect(canonicalFromPlain).toBe(canonical);

    // Changing externalEndpoint or externalApiKey changes both prose fingerprint and tables translation key
    const fpBadKey = computeTranslationFingerprint(
      canonical,
      sample.fields,
      "http:https://api.example.test/translate:bad-key"
    );
    const fpGoodKey = computeTranslationFingerprint(
      canonical,
      sample.fields,
      "http:https://api.example.test/translate:good-key"
    );
    const fpNewEndpoint = computeTranslationFingerprint(
      canonical,
      sample.fields,
      "http:https://api2.example.test/translate:good-key"
    );
    expect(fpBadKey).not.toBe(fpGoodKey);
    expect(fpGoodKey).not.toBe(fpNewEndpoint);

    const sampleTables = [
      {
        box: [0, 0, 100, 50] as [number, number, number, number],
        rows: 1,
        cols: 2,
        grid: [["आ.व.", "कर"]],
        cells: [
          { row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "आ.व." },
          { row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "कर" },
        ],
        markdown: "| आ.व. | कर |\n| --- | --- |",
      },
    ];
    const tblKeyBad = computeTablesTranslationKey(
      sampleTables,
      sample.fields,
      "http:https://api.example.test/translate:bad-key"
    );
    const tblKeyGood = computeTablesTranslationKey(
      sampleTables,
      sample.fields,
      "http:https://api.example.test/translate:good-key"
    );
    const tblKeyEndpoint = computeTablesTranslationKey(
      sampleTables,
      sample.fields,
      "http:https://api2.example.test/translate:good-key"
    );
    expect(tblKeyBad).not.toBe(tblKeyGood);
    expect(tblKeyGood).not.toBe(tblKeyEndpoint);
  });
});

describe("createFrameLineBatcher and OcrClient batched lines", () => {
  it("coalesces 60 line pushes into a single animation-frame commit and cancels pending commits on done", () => {
    let nextHandle = 1;
    const queued = new Map<number, () => void>();
    const commits: LineResult[][] = [];

    const batcher = createFrameLineBatcher({
      onCommit: (snapshot) => commits.push(snapshot),
      scheduleFrame: (cb) => {
        const id = nextHandle++;
        queued.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        queued.delete(id);
      },
    });

    for (const line of SAMPLE_LINES) {
      batcher.push(line);
    }

    expect(queued.size).toBe(1);
    expect(commits).toHaveLength(0);

    // Flush the single animation frame
    const [frameCb] = Array.from(queued.values());
    queued.clear();
    frameCb();

    expect(commits).toHaveLength(1);
    expect(commits[0]).toHaveLength(60);

    // Queue another batch then cancel (simulating onDone arriving before next frame)
    batcher.pushMany(SAMPLE_LINES.slice(0, 5));
    expect(queued.size).toBe(1);
    batcher.cancel();
    expect(queued.size).toBe(0);
    expect(commits).toHaveLength(1);
  });

  it("delivers batched worker lines messages via onLines and preserves onLine fallback", () => {
    const originalWorker = globalThis.Worker;
    let workerInstance: { onmessage: ((ev: MessageEvent) => void) | null } | null = null;

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      constructor() {
        workerInstance = this;
      }
      postMessage() {}
    }

    globalThis.Worker = MockWorker as unknown as typeof Worker;
    try {
      const client = new OcrClient();
      const onLine = vi.fn();
      const onLines = vi.fn();
      const jobId = client.run(
        { rgba: new ArrayBuffer(16), width: 2, height: 2 },
        "auto",
        {
          onStatus: vi.fn(),
          onLine,
          onLines,
          onTable: vi.fn(),
          onDone: vi.fn(),
          onError: vi.fn(),
        }
      );

      workerInstance!.onmessage!({
        data: { type: "lines", jobId, lines: SAMPLE_LINES.slice(0, 10) },
      } as MessageEvent);

      expect(onLines).toHaveBeenCalledTimes(1);
      expect(onLines).toHaveBeenCalledWith(SAMPLE_LINES.slice(0, 10));
      expect(onLine).not.toHaveBeenCalled();

      // Fallback when caller does not supply onLines
      const onLineFallback = vi.fn();
      const jobId2 = client.run(
        { rgba: new ArrayBuffer(16), width: 2, height: 2 },
        "auto",
        {
          onStatus: vi.fn(),
          onLine: onLineFallback,
          onTable: vi.fn(),
          onDone: vi.fn(),
          onError: vi.fn(),
        }
      );

      workerInstance!.onmessage!({
        data: { type: "lines", jobId: jobId2, lines: SAMPLE_LINES.slice(0, 3) },
      } as MessageEvent);

      expect(onLineFallback).toHaveBeenCalledTimes(3);
    } finally {
      globalThis.Worker = originalWorker;
    }
  });
});
