import zlib from "node:zlib";
import { build, type Rollup } from "vite";
import { describe, expect, it } from "vitest";
import { createEmptyFields, type DocType } from "../docMeta";
import { parseDocument } from "../docParsers";

// Entry chunk includes React/ReactDOM (~68 KB gzip) plus core shell, multi-page controls,
// translation gate, and bilingual table state (~23 KB gzip). Heavy domain modules stay lazy.
const ENTRY_JS_GZIP_BUDGET_KB = 96;

const EXCLUDED_ENTRY_MODULES = [
  "src/lib/data/nepalPalikas.json",
  "src/lib/nepalLocalLevels.ts",
  "src/lib/nepaliGazetteer.ts",
  "src/lib/nepaliLegalGlossary.ts",
  "src/lib/docParsers.ts",
  "src/lib/fieldNormalizer.ts",
  "src/lib/translator.ts",
  "src/lib/datasetExport.ts",
  "src/lib/zip.ts",
  "src/components/CertificatePreview.tsx",
  "src/lib/preprocess.ts",
  "src/lib/detect.ts",
];

const EXCLUDED_ENTRY_CONTENT_MARKERS = [
  "बूढानीलकण्ठ", // nepalPalikas.json palika name
  "गौरादह", // nepalPalikas.json palika name
  "आन्तरिक राजस्व कार्यालय", // nepaliLegalGlossary.ts term
  "करदाता सेवा कार्यालय", // nepaliLegalGlossary.ts term
  "CERTIFIED ENGLISH TRANSLATION", // CertificatePreview.tsx markup
  "metadata.jsonl", // datasetExport.ts archive manifest
  "estimateSkewAngle", // detect.ts skew math
];

describe("docMeta empty field templates", () => {
  const docTypes: DocType[] = ["citizenship", "lalpurja", "tax_receipt", "tax_clearance"];

  for (const docType of docTypes) {
    it(`matches parseDocument([], "${docType}") field structure and defaults`, () => {
      const emptyFields = createEmptyFields(docType);
      const parsedFields = parseDocument([], docType).fields;
      expect(emptyFields.length).toBe(parsedFields.length);
      for (let i = 0; i < parsedFields.length; i++) {
        expect(emptyFields[i].key).toBe(parsedFields[i].key);
        expect(emptyFields[i].label).toBe(parsedFields[i].label);
        expect(emptyFields[i].labelNe).toBe(parsedFields[i].labelNe);
        expect(emptyFields[i].nepali).toBe(parsedFields[i].nepali);
        expect(emptyFields[i].english).toBe(parsedFields[i].english);
        expect(emptyFields[i].group).toBe(parsedFields[i].group);
      }
    });
  }
});

describe("production entry bundle budget and lazy chunk splitting", () => {
  it("keeps dist/assets/index-*.js <= 96 KB gzip and excludes lazy modules", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    let result: Awaited<ReturnType<typeof build>>;
    try {
      result = await build({
        mode: "production",
        logLevel: "silent",
        build: {
          write: false,
        },
      });
    } finally {
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
    }

    const outputs: Rollup.OutputChunk[] = (Array.isArray(result) ? result : [result])
      .flatMap((r) => ("output" in r ? r.output : []))
      .filter((item): item is Rollup.OutputChunk => item.type === "chunk");

    const entryChunk = outputs.find((chunk) => chunk.isEntry);
    expect(entryChunk, "Expected a primary Vite entry chunk").toBeDefined();

    const gzipKb = Number((zlib.gzipSync(entryChunk!.code).length / 1024).toFixed(2));
    expect(
      gzipKb,
      `Entry chunk ${entryChunk!.fileName} (${gzipKb} KB gzip) exceeded ${ENTRY_JS_GZIP_BUDGET_KB} KB budget`
    ).toBeLessThanOrEqual(ENTRY_JS_GZIP_BUDGET_KB);

    const asyncChunks = outputs.filter((chunk) => !chunk.isEntry);
    expect(asyncChunks.length).toBeGreaterThanOrEqual(5);

    const entryModuleIds = Object.keys(entryChunk!.modules).map((id) => id.replace(/\\/g, "/"));
    for (const excluded of EXCLUDED_ENTRY_MODULES) {
      const found = entryModuleIds.some((id) => id.endsWith(excluded));
      expect(found, `Entry chunk must not statically inline ${excluded}`).toBe(false);
    }

    for (const marker of EXCLUDED_ENTRY_CONTENT_MARKERS) {
      expect(
        entryChunk!.code.includes(marker),
        `Entry chunk must not contain lazy-domain marker "${marker}"`
      ).toBe(false);
    }
  }, 30_000);
});
