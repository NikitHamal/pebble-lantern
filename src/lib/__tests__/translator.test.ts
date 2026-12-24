import { afterEach, describe, expect, it, vi } from "vitest";
import { getDemoSample } from "../docParsers";
import {
  DEFAULT_HTTP_TRANSLATION_TIMEOUT_MS,
  collectEntitiesFromFields,
  createHttpTranslationProvider,
  defaultOfflineTranslator,
  isValidHttpUrl,
  normalizeTableCellOffline,
  protectEntities,
  restoreEntities,
  translateTextWithProtection,
  type TranslationProvider,
} from "../translator";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Pluggable TranslationProvider with entity protection and offline fallback", () => {
  it("translates standard headers and clauses offline without external calls", async () => {
    const input = [
      "नेपाल सरकार · गृह मन्त्रालय",
      "जिल्ला प्रशासन कार्यालय",
      "नेपाली नागरिकताको प्रमाणपत्र",
      "नेपाल नागरिकता ऐन, २०६३ बमोजिम यो प्रमाणपत्र जारी गरिएको छ।",
    ].join("\n");

    const res = await translateTextWithProtection(input, defaultOfflineTranslator);
    expect(res.providerId).toBe("offline-glossary");
    expect(res.usedFallback).toBe(false);
    expect(res.text).toContain("Government of Nepal");
    expect(res.text).toContain("Ministry of Home Affairs");
    expect(res.text).toContain("District Administration Office");
    expect(res.text).toContain("Nepali Citizenship Certificate");
    expect(res.text).toContain("pursuant to the Nepal Citizenship Act, 2063 (2006)");
    expect(res.text).toContain("this certificate has been issued.");
  });

  it("protects snapped districts, local levels, person names, B.S. dates, and NPR amounts when calling an external provider", async () => {
    const receivedInputs: string[] = [];
    const mockProvider: TranslationProvider = {
      id: "mock-neural",
      name: "Mock Neural Translator",
      isOffline: false,
      translate: vi.fn(async (maskedText: string) => {
        receivedInputs.push(maskedText);
        // Simulate a neural translator translating surrounding Nepali prose while
        // slightly altering placeholder casing/spacing to test resilient restoration.
        return maskedText
          .replace("निवासी", "residing in")
          .replace("ले मिति", "paid on")
          .replace("मा कर बापत", "for tax the sum of")
          .replace("बुझाएको प्रमाणित गरिन्छ।", "is hereby certified.")
          .replace("__ENT_0__", "__ent_0__")
          .replace("__ENT_1__", "__ ENT_1 __");
      }),
    };

    const clause =
      "बूढानीलकण्ठ नगरपालिका, काठमाडौं निवासी आभास बस्नेत ले मिति २०८१-०९-१५ मा कर बापत रु. ४,८५० बुझाएको प्रमाणित गरिन्छ।";

    const res = await translateTextWithProtection(clause, mockProvider, {
      entities: [
        { source: "बूढानीलकण्ठ नगरपालिका", replacement: "Budhanilkantha Municipality", kind: "local_level" },
        { source: "काठमाडौं", replacement: "Kathmandu", kind: "district" },
        { source: "आभास बस्नेत", replacement: "Aavash Basnet", kind: "person" },
      ],
    });

    expect(res.providerId).toBe("mock-neural");
    expect(res.usedFallback).toBe(false);

    // Ensure raw snapped entities, B.S. date, and NPR amount were masked before leaving the browser
    expect(receivedInputs).toHaveLength(1);
    expect(receivedInputs[0]).not.toContain("बूढानीलकण्ठ");
    expect(receivedInputs[0]).not.toContain("आभास बस्नेत");
    expect(receivedInputs[0]).not.toContain("२०८१-०९-१५");
    expect(receivedInputs[0]).not.toContain("४,८५०");

    // Ensure all protected entities were restored verbatim in the translated output
    expect(res.text).toContain("Budhanilkantha Municipality");
    expect(res.text).toContain("Kathmandu");
    expect(res.text).toContain("Aavash Basnet");
    expect(res.text).toContain("2081-09-15 B.S. (December 30, 2024 A.D.)");
    expect(res.text).toContain("NPR 4,850");
    expect(res.text).toContain("residing in");
    expect(res.text).toContain("is hereby certified.");
  });

  it("falls back cleanly to the offline glossary when an external provider fails", async () => {
    const failingProvider: TranslationProvider = {
      id: "failing-http",
      name: "Failing Endpoint",
      isOffline: false,
      translate: vi.fn(async () => {
        throw new Error("Network timeout");
      }),
    };

    const input = "जिल्ला प्रशासन कार्यालय, काठमाडौं — यो प्रमाणपत्र जारी गरिएको छ।";
    const res = await translateTextWithProtection(input, failingProvider, {
      entities: [{ source: "काठमाडौं", replacement: "Kathmandu", kind: "district" }],
    });

    expect(res.usedFallback).toBe(true);
    expect(res.providerId).toBe("offline-glossary");
    expect(res.error).toContain("Network timeout");
    expect(res.text).toContain("District Administration Office");
    expect(res.text).toContain("Kathmandu");
    expect(res.text).toContain("this certificate has been issued.");
  });

  it("collects snapped entities from parsed document fields for automatic locking", () => {
    const sample = getDemoSample("tax_receipt");
    const entities = collectEntitiesFromFields(sample.fields);

    expect(entities.some((e) => e.kind === "district" && e.replacement === "Jhapa")).toBe(true);
    expect(entities.some((e) => e.kind === "local_level" && e.replacement === "Gauradaha Municipality")).toBe(true);
    expect(entities.some((e) => e.kind === "person" && e.replacement === "Ramesh Adhikari")).toBe(true);
    expect(entities.some((e) => e.kind === "amount" && e.replacement === "NPR 4850")).toBe(true);

    const { maskedText, spans } = protectEntities("गौरादह नगरपालिका, झापा", entities);
    expect(maskedText).toContain("__ENT_");
    expect(restoreEntities(maskedText, spans)).toBe("Gauradaha Municipality, Jhapa");
  });

  it("preserves Gregorian A.D. dates while converting B.S. dates accurately", async () => {
    const dobAd = await translateTextWithProtection("Date of Birth (A.D.): 1999-08-27", defaultOfflineTranslator);
    expect(dobAd.text).toBe("Date of Birth (A.D.): 1999-08-27");
    expect(dobAd.text).not.toContain("1942");

    const agreementAd = await translateTextWithProtection("Agreement Date: 2024-05-15", defaultOfflineTranslator);
    expect(agreementAd.text).toBe("Agreement Date: 2024-05-15");
    expect(agreementAd.text).not.toContain("1967");

    const devaBs = await translateTextWithProtection("मिति २०८१-०९-१५", defaultOfflineTranslator);
    expect(devaBs.text).toContain("2081-09-15 B.S. (December 30, 2024 A.D.)");

    const bilingual = await translateTextWithProtection(
      "मिति २०८१-०९-१५ / Date of Birth (A.D.): 1999-08-27",
      defaultOfflineTranslator
    );
    expect(bilingual.text).toContain("2081-09-15 B.S. (December 30, 2024 A.D.)");
    expect(bilingual.text).toContain("1999-08-27");
    expect(bilingual.text).not.toContain("1942");

    const explicitBs = await translateTextWithProtection("वि.सं. 2024-05-15", defaultOfflineTranslator);
    expect(explicitBs.text).toContain("2024-05-15 B.S.");
  });

  it("enforces Devanagari and ASCII word boundaries when locking short entities", () => {
    const ramRes = protectEntities("राम र रामेछाप", [{ source: "राम", replacement: "Ram", kind: "person" }]);
    expect(ramRes.maskedText).toBe("__ENT_0__ र रामेछाप");
    expect(restoreEntities(ramRes.maskedText, ramRes.spans)).toBe("Ram र रामेछाप");

    const onlyRamechhap = protectEntities("रामेछाप जिल्ला", [{ source: "राम", replacement: "Ram", kind: "person" }]);
    expect(onlyRamechhap.maskedText).toBe("रामेछाप जिल्ला");
    expect(onlyRamechhap.spans).toHaveLength(0);

    const baraRes = protectEntities("बारा र बाराही", [{ source: "बारा", replacement: "Bara", kind: "district" }]);
    expect(baraRes.maskedText).toBe("__ENT_0__ र बाराही");
    expect(restoreEntities(baraRes.maskedText, baraRes.spans)).toBe("Bara र बाराही");

    const latinRes = protectEntities("Bara and Barahi", [{ source: "Bara", replacement: "Bara District", kind: "district" }]);
    expect(latinRes.maskedText).toBe("__ENT_0__ and Barahi");
    expect(restoreEntities(latinRes.maskedText, latinRes.spans)).toBe("Bara District and Barahi");
  });

  it("masks Devanagari entities with attached Nepali case postpositions while rejecting compound words", async () => {
    const inflected = protectEntities("राम बहादुरले काठमाडौंमा आभास बस्नेतलाई कागज बुझाए।", [
      { source: "राम बहादुर", replacement: "Ram Bahadur", kind: "person" },
      { source: "काठमाडौं", replacement: "Kathmandu", kind: "district" },
      { source: "आभास बस्नेत", replacement: "Aavash Basnet", kind: "person" },
    ]);
    // Longest source is locked first: आभास बस्नेत (__ENT_0__), राम बहादुर (__ENT_1__), काठमाडौं (__ENT_2__).
    expect(inflected.maskedText).toBe("__ENT_1__ले __ENT_2__मा __ENT_0__लाई कागज बुझाए।");
    expect(restoreEntities(inflected.maskedText, inflected.spans)).toBe(
      "Ram Bahadurले Kathmanduमा Aavash Basnetलाई कागज बुझाए।"
    );

    const compound = protectEntities("रामलेख र रामले", [{ source: "राम", replacement: "Ram", kind: "person" }]);
    expect(compound.maskedText).toBe("रामलेख र __ENT_0__ले");
    expect(restoreEntities(compound.maskedText, compound.spans)).toBe("रामलेख र Ramले");

    const receivedInputs: string[] = [];
    const mockProvider: TranslationProvider = {
      id: "mock-postposition",
      name: "Mock Postposition Translator",
      isOffline: false,
      translate: vi.fn(async (maskedText: string) => {
        receivedInputs.push(maskedText);
        return maskedText
          .replace("__ENT_0__ले", "__ENT_0__")
          .replace("__ENT_1__मा", "in __ENT_1__")
          .replace("बस्छन्।", "lives.");
      }),
    };
    const res = await translateTextWithProtection("राम बहादुरले काठमाडौंमा बस्छन्।", mockProvider, {
      entities: [
        { source: "राम बहादुर", replacement: "Ram Bahadur", kind: "person" },
        { source: "काठमाडौं", replacement: "Kathmandu", kind: "district" },
      ],
    });
    expect(receivedInputs[0]).toBe("__ENT_0__ले __ENT_1__मा बस्छन्।");
    expect(res.text).toBe("Ram Bahadur in Kathmandu lives.");
  });

  it("converts unambiguous B.S. dates under dual B.S./A.D. labels while preserving Gregorian dates", async () => {
    const dualBs = await translateTextWithProtection(
      "Date of Birth (B.S./A.D.): 2058-04-15",
      defaultOfflineTranslator
    );
    expect(dualBs.text).toBe("Date of Birth (B.S./A.D.): 2058-04-15 B.S. (July 30, 2001 A.D.)");

    const dualAd = await translateTextWithProtection(
      "Date of Birth (B.S./A.D.): 2001-07-30",
      defaultOfflineTranslator
    );
    expect(dualAd.text).toBe("Date of Birth (B.S./A.D.): 2001-07-30");
    expect(dualAd.text).not.toContain("B.S. (");

    const dualBoth = await translateTextWithProtection(
      "Date of Birth (B.S./A.D.): 2058-04-15 / 2001-07-30",
      defaultOfflineTranslator
    );
    expect(dualBoth.text).toContain("2058-04-15 B.S. (July 30, 2001 A.D.)");
    expect(dualBoth.text).toContain("/ 2001-07-30");

    const trailingDualAd = await translateTextWithProtection(
      "2001-07-30 (B.S./A.D.)",
      defaultOfflineTranslator
    );
    expect(trailingDualAd.text).toBe("2001-07-30 (B.S./A.D.)");

    // Table cells under dual-calendar headers
    expect(normalizeTableCellOffline("2058-04-15", { header: "Date (B.S./A.D.)" })).toBe(
      "2058-04-15 B.S. (July 30, 2001 A.D.)"
    );
    expect(normalizeTableCellOffline("2001-07-30", { header: "Date (B.S./A.D.)" })).toBe("2001-07-30");
  });

  it("restores entity replacements containing special '$' patterns verbatim", () => {
    const { maskedText, spans } = protectEntities("राम र सीता", [
      { source: "राम", replacement: "Ram $& Co.", kind: "person" },
      { source: "सीता", replacement: "Sita $$ $' $`", kind: "person" },
    ]);
    expect(maskedText).toBe("__ENT_1__ र __ENT_0__");
    const restored = restoreEntities(maskedText, spans);
    expect(restored).toBe("Ram $& Co. र Sita $$ $' $`");
    expect(restored).not.toContain("__ENT_");
  });

  it("validates http(s) endpoint URLs and skips fallback on aborted requests", async () => {
    expect(isValidHttpUrl("")).toBe(false);
    expect(isValidHttpUrl("https://")).toBe(false);
    expect(isValidHttpUrl("https://l")).toBe(false);
    expect(isValidHttpUrl("https://libretranslate")).toBe(false);
    expect(isValidHttpUrl("ftp://example.com/translate")).toBe(false);
    expect(isValidHttpUrl("https://libretranslate.example/translate")).toBe(true);
    expect(isValidHttpUrl("http://localhost:5000/translate")).toBe(true);
    expect(isValidHttpUrl("http://127.0.0.1:8080/translate")).toBe(true);

    const badProvider = createHttpTranslationProvider({ endpointUrl: "https://incomplete" });
    await expect(badProvider.translate("नेपाल")).rejects.toThrow("valid http(s) URL");

    const controller = new AbortController();
    const abortableProvider: TranslationProvider = {
      id: "abortable-http",
      name: "Abortable HTTP",
      isOffline: false,
      translate: vi.fn(async (_text, opts) => {
        controller.abort();
        if (opts?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        return "unreachable";
      }),
    };
    const res = await translateTextWithProtection("नेपाल सरकार", abortableProvider, {
      signal: controller.signal,
    });
    expect(res.usedFallback).toBe(false);
    expect(res.error).toBe("Aborted");
  });

  it("times out stalled HTTP requests using the default timeout and falls back cleanly to defaultOfflineTranslator", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    const hangingFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true }
        );
      });
    });
    vi.stubGlobal("fetch", hangingFetch);

    const provider = createHttpTranslationProvider({
      endpointUrl: "https://translate.example.test/translate",
    });

    const resultPromise = translateTextWithProtection("नेपाल सरकार", provider);
    expect(hangingFetch).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(DEFAULT_HTTP_TRANSLATION_TIMEOUT_MS);

    const res = await resultPromise;
    expect(capturedSignal?.aborted).toBe(true);
    expect(res.usedFallback).toBe(true);
    expect(res.providerId).toBe("offline-glossary");
    expect(res.error).toContain("timed out");
    expect(res.text).toContain("Government of Nepal");
  });

  it("combines caller AbortSignal with per-request timeout so caller aborts immediately without offline fallback", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    const hangingFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true }
        );
      });
    });
    vi.stubGlobal("fetch", hangingFetch);

    const provider = createHttpTranslationProvider({
      endpointUrl: "https://translate.example.test/translate",
      timeoutMs: 10_000,
    });

    const callerController = new AbortController();
    const resultPromise = translateTextWithProtection("नेपाल सरकार", provider, {
      signal: callerController.signal,
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(capturedSignal?.aborted).toBe(false);

    callerController.abort();
    const res = await resultPromise;
    expect(capturedSignal?.aborted).toBe(true);
    expect(res.usedFallback).toBe(false);
    expect(res.error).toBe("Aborted");
  });

  it("normalizes deterministic area and NPR table cells into clean English without Devanagari or duplicate prefixes", () => {
    expect(normalizeTableCellOffline("४ आना")).toBe("4 Aana (127.20 sq. m (1369.2 sq. ft))");
    expect(normalizeTableCellOffline("४ आना २ पैसा")).toBe("4 Aana 2 Paisa (143.10 sq. m (1540.3 sq. ft))");
    expect(normalizeTableCellOffline("५ कट्ठा १० धुर")).toBe("5 Kattha 10 Dhur (1862.45 sq. m (20047.2 sq. ft))");
    expect(normalizeTableCellOffline("१० धुर")).toBe("10 Dhur (169.30 sq. m (1822.3 sq. ft))");
    expect(normalizeTableCellOffline("2 Ropani 3 Paisa")).toBe("2 Ropani 3 Paisa (1041.29 sq. m (11208.3 sq. ft))");
    expect(normalizeTableCellOffline("रोपनी ०-४-२-०")).toBe("Ropani 0-4-2-0 (143.10 sq. m (1540.3 sq. ft))");
    expect(normalizeTableCellOffline("१२० वर्ग मिटर")).toBe("120.00 sq. m (1291.7 sq. ft)");

    expect(normalizeTableCellOffline("रु. ४,८५०/-")).toBe("NPR 4,850");
    expect(normalizeTableCellOffline("रुपैयाँ ५,००,०००")).toBe("NPR 5,00,000");
    expect(normalizeTableCellOffline("NPR 4,850")).toBe("NPR 4,850");
    expect(normalizeTableCellOffline("NRs. 4,850/-")).toBe("NPR 4,850");
  });

  it("converts DD-MM-YYYY and named Nepali B.S. dates in prose while preserving four-part registration codes", async () => {
    const dmy = await defaultOfflineTranslator.translate("मिति: १२-०४-२०५६");
    expect(dmy).toContain("2056-04-12 B.S. (July 28, 1999 A.D.)");

    const namedGate = await defaultOfflineTranslator.translate("मिति: २०८१ साल भाद्र १५ गते");
    expect(namedGate).toContain("2081-05-15 B.S. (August 31, 2024 A.D.)");

    const namedShort = await defaultOfflineTranslator.translate("मिति: २०८२ बैशाख २२");
    expect(namedShort).toContain("2082-01-22 B.S. (May 5, 2025 A.D.)");

    const regCode = await defaultOfflineTranslator.translate("दर्ता नं. 2081-09-15-0421");
    expect(regCode).toContain("2081-09-15-0421");
    expect(regCode).not.toContain("B.S.");
    expect(regCode).not.toContain("A.D.");

    const digitTail = await defaultOfflineTranslator.translate("दर्ता नं. 2056-04-12345");
    expect(digitTail).toContain("2056-04-12345");
    expect(digitTail).not.toContain("B.S.");
  });

  it("normalizes standalone DD-MM-YYYY and named B.S. date cells and guards four-part area tuples", () => {
    // Standalone non-ISO B.S. date table cells
    expect(normalizeTableCellOffline("१२-०४-२०५६")).toBe("2056-04-12 B.S. (July 28, 1999 A.D.)");
    expect(normalizeTableCellOffline("२०८२ बैशाख २२")).toBe("2082-01-22 B.S. (May 5, 2025 A.D.)");
    expect(normalizeTableCellOffline("२०८१ साल भाद्र १५ गते")).toBe("2081-05-15 B.S. (August 31, 2024 A.D.)");

    // Four-part registration codes must remain verbatim under non-area headers and headerless context
    expect(normalizeTableCellOffline("2081-09-15-0421", { header: "Registration No." })).toBe("2081-09-15-0421");
    expect(normalizeTableCellOffline("2081-09-15-0421")).toBe("2081-09-15-0421");
    expect(normalizeTableCellOffline("२०८१-०९-१५-०४२१")).toBe("2081-09-15-0421");
    expect(normalizeTableCellOffline("0-4-2-0", { header: "Registration No." })).toBe("0-4-2-0");

    // Out-of-bounds Ropani sub-units or 4-digit year prefix without area header are rejected
    expect(normalizeTableCellOffline("0-16-0-0")).toBe("0-16-0-0");
    expect(normalizeTableCellOffline("0-4-4-0")).toBe("0-4-4-0");
    expect(normalizeTableCellOffline("0-4-2-4")).toBe("0-4-2-4");
    expect(normalizeTableCellOffline("2081-02-01-03")).toBe("2081-02-01-03");

    // Valid Ropani tuples convert under Area headers and in headerless context
    expect(normalizeTableCellOffline("0-4-2-0")).toBe("0-4-2-0 (143.10 sq. m (1540.3 sq. ft))");
    expect(normalizeTableCellOffline("०-४-२-०", { header: "क्षेत्रफल" })).toBe(
      "0-4-2-0 (143.10 sq. m (1540.3 sq. ft))"
    );
    expect(normalizeTableCellOffline("0-4-2-0", { header: "Area" })).toBe(
      "0-4-2-0 (143.10 sq. m (1540.3 sq. ft))"
    );
  });
});
