import { describe, expect, it, vi } from "vitest";
import manifest from "../../../models.lock.json";
import { parseDocument } from "../docParsers";
import {
  COMMERCIAL_ALLOWLIST_LICENSES,
  DEFAULT_EXPORT_CONSENT_STATUS,
  DEFAULT_EXPORT_LICENSE_STATUS,
  areDatasetItemCountsEqual,
  buildActiveLearningBundle,
  clampBox,
  computeSplitHint,
  countDatasetExportItems,
  createDefaultExportSelection,
  resolveExportLabel,
  validateExportSelection,
  type CropPngEncoder,
  type DatasetItemCounts,
  type DatasetMetadataEntry,
  type ExportPageInput,
} from "../datasetExport";
import {
  evictOldestPreparedCanvases,
  getMatchingPreparedCanvas,
  storePreparedCanvasEntry,
  type PreparedCanvasEntry,
} from "../pagePreparationCache";
import { keepLine, type LineResult } from "../recognition";
import { ensureTableCells, updateTableCell, type TableResult } from "../table";
import { crc32, createZip } from "../zip";

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);

const mockEncoder: CropPngEncoder = async (_canvas, box) => {
  const clamped = clampBox(box, 1000, 1400);
  if (!clamped) return null;
  return { png: FAKE_PNG, width: clamped[2], height: clamped[3] };
};

describe("zip archive writer", () => {
  it("computes standard IEEE 802.3 CRC-32", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it("builds a valid ZIP container with local headers, central directory, and EOCD", () => {
    const zip = createZip([
      { name: "labels.csv", data: new TextEncoder().encode("image,label\ncrops/a.png,नेपाल\n") },
      { name: "crops/a.png", data: FAKE_PNG },
    ]);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // Local file header signature
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // EOCD signature at end - 22
    expect(view.getUint32(zip.length - 22, true)).toBe(0x06054b50);
    // Total entries in EOCD
    expect(view.getUint16(zip.length - 12, true)).toBe(2);
  });
});

describe("buildActiveLearningBundle", () => {
  it("exports only verified human edits to labels.csv and routes droppedLines to hard_crops/", async () => {
    const fakeCanvas = { width: 1000, height: 1400 } as HTMLCanvasElement;
    const page: ExportPageInput = {
      docId: "doc-1",
      docName: "citizenship_scan.png",
      pageNumber: 1,
      docType: "citizenship",
      blurBoost: true,
      suppressRedMarks: false,
      rawCanvas: fakeCanvas,
      fields: [
        {
          key: "fullName",
          label: "Full Name",
          labelNe: "नाम थर",
          nepali: "आभास बस्नेत",
          english: "Aabhas Basnet",
          rawOcr: "आभास वसनेत",
          initialRawOcr: "आभास वसनेत",
          sourceBox: [40, 120, 260, 32],
          sourceRecognitionBox: [24, 112, 292, 48],
          sourceConfidence: 0.91,
          sourceRawConfidence: 0.81,
          sourceUsedPadTta: true,
          userEdited: true,
          group: "identity",
        },
        {
          key: "district",
          label: "Permanent District",
          labelNe: "स्थायी जिल्ला",
          nepali: "काठमाडौं",
          english: "Kathmandu",
          initialRawOcr: "काठमान्डौ",
          sourceBox: [40, 200, 180, 28],
          sourceConfidence: 0.95,
          userEdited: false, // Unedited -> MUST NOT appear in labels.csv
          group: "address",
        },
      ],
      droppedLines: [
        {
          box: [50, 400, 140, 24],
          recognitionBox: [38, 394, 164, 36],
          text: "??",
          confidence: 0.42,
          rawConfidence: 0.35,
          usedPadTta: true,
          ms: 15,
          review: true,
        },
      ],
    };

    const bundle = await buildActiveLearningBundle([page], mockEncoder);

    expect(bundle.verifiedCount).toBe(1);
    expect(bundle.hardCropCount).toBe(1);

    const csvLines = bundle.labelsCsv.trim().split("\n");
    expect(csvLines).toHaveLength(2);
    expect(csvLines[0]).toBe("image,label");
    expect(csvLines[1]).toBe("crops/citizenship_scan_p1_fullName_0001.png,आभास बस्नेत");
    expect(bundle.labelsCsv).not.toContain("hard_crops");
    expect(bundle.labelsCsv).not.toContain("काठमाडौं");

    const metaEntries: DatasetMetadataEntry[] = bundle.metadataJsonl
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(metaEntries).toHaveLength(2);

    // Ensure no top-level string value ends in an image extension (so nepali_real.py discover() picks labels.csv)
    for (const entry of metaEntries) {
      for (const val of Object.values(entry)) {
        if (typeof val === "string") {
          expect(val.toLowerCase()).not.toMatch(/\.(png|jpg|jpeg|bmp|webp|tif|tiff)$/);
        }
      }
    }

    const verifiedMeta = metaEntries[0];
    expect(verifiedMeta.kind).toBe("verified_field");
    expect(verifiedMeta.crop.path).toBe("crops/citizenship_scan_p1_fullName_0001.png");
    expect(verifiedMeta.rawOcr).toBe("आभास वसनेत");
    expect(verifiedMeta.correctedText).toBe("आभास बस्नेत");
    expect(verifiedMeta.confidence).toBeCloseTo(0.91, 5);
    expect(verifiedMeta.rawConfidence).toBeCloseTo(0.81, 5);
    expect(verifiedMeta.usedPadTta).toBe(true);
    expect(verifiedMeta.blurBoost).toBe(true);
    expect(verifiedMeta.suppressRedMarks).toBe(false);
    expect(verifiedMeta.docType).toBe("citizenship");
    expect(["train", "val", "test"]).toContain(verifiedMeta.splitHint);
    expect(verifiedMeta.modelVersion).toBe(manifest.release);
    expect(verifiedMeta.modelAssetsSha256["glyph-core.int8.onnx"]).toBe(
      manifest.assets.find((a) => a.name === "glyph-core.int8.onnx")?.sha256
    );
    expect(verifiedMeta.modelAssetsSha256["charset.json"]).toBe(
      manifest.assets.find((a) => a.name === "charset.json")?.sha256
    );
    expect(verifiedMeta.modelAssetsSha256["det.onnx"]).toBe(
      manifest.assets.find((a) => a.name === "det.onnx")?.sha256
    );
    expect(verifiedMeta.consentStatus).toBe("unverified");
    expect(verifiedMeta.licenseStatus).toBe("unspecified");
    expect(verifiedMeta.train_only).toBe(true);

    const droppedMeta = metaEntries[1];
    expect(droppedMeta.kind).toBe("dropped_line");
    expect(droppedMeta.crop.path).toBe("hard_crops/citizenship_scan_p1_drop_0001.png");
    expect(droppedMeta.box).toEqual([50, 400, 140, 24]);
    expect(droppedMeta.recognitionBox).toEqual([38, 394, 164, 36]);
    expect(droppedMeta.rawOcr).toBe("??");
    expect(droppedMeta.correctedText).toBeNull();
    expect(droppedMeta.confidence).toBeCloseTo(0.42, 5);
    expect(droppedMeta.rawConfidence).toBeCloseTo(0.35, 5);
    expect(droppedMeta.usedPadTta).toBe(true);
    expect(droppedMeta.modelVersion).toBe(manifest.release);
    expect(droppedMeta.train_only).toBe(true);
  });

  it("reconstructs full-line labels for unambiguous inline prefix-stripped edits and routes ambiguous splits to hard_crops/", async () => {
    const fakeCanvas = { width: 1000, height: 1400 } as HTMLCanvasElement;
    const parsed = parseDocument(
      [
        { box: [20, 10, 300, 28], text: "नेपाली नागरिकताको प्रमाणपत्र", confidence: 0.97, ms: 8 },
        {
          box: [20, 90, 280, 28],
          recognitionBox: [6, 83, 308, 42],
          text: "नाम थर: आभास वसनेत",
          confidence: 0.91,
          rawConfidence: 0.82,
          usedPadTta: true,
          ms: 12,
        },
        {
          box: [20, 130, 380, 28],
          text: "स्थायी बासस्थान: जिल्ला काठमान्डौ वडा नं. ०८",
          confidence: 0.92,
          ms: 11,
        },
      ],
      "citizenship"
    );

    const fullName = parsed.fields.find((f) => f.key === "fullName")!;
    const district = parsed.fields.find((f) => f.key === "district")!;

    // User corrects inline prefix-stripped fullName ("आभास वसनेत" -> "आभास बस्नेत")
    fullName.nepali = "आभास बस्नेत";
    fullName.userEdited = true;

    // User edits district from a suffix-stripped multi-field line ("... जिल्ला काठमान्डौ वडा नं. ०८")
    district.nepali = "काठमाडौं";
    district.userEdited = true;

    // Also add an ambiguous repeated-token inline field
    const repeatedField = {
      key: "motherName",
      label: "Mother's Full Name",
      labelNe: "आमाको नाम थर",
      nepali: "सीता देवी",
      english: "Sita Devi",
      initialRawOcr: "सीता",
      sourceLineText: "आमाको नाम सीता थर सीता",
      sourcePrefixStripped: true,
      sourceSuffixStripped: false,
      sourceBox: [20, 180, 300, 28] as [number, number, number, number],
      sourceConfidence: 0.89,
      userEdited: true,
      group: "family" as const,
    };

    const page: ExportPageInput = {
      docId: "doc-2",
      docName: "citizenship_inline.png",
      pageNumber: 1,
      docType: "citizenship",
      blurBoost: false,
      suppressRedMarks: true,
      rawCanvas: fakeCanvas,
      fields: [fullName, district, repeatedField],
      droppedLines: [],
    };

    const bundle = await buildActiveLearningBundle([page], mockEncoder, {
      consentStatus: "user_consented",
      licenseStatus: "CC-BY-4.0",
      trainOnly: true,
    });

    expect(bundle.verifiedCount).toBe(1);
    expect(bundle.hardCropCount).toBe(2);

    const csvLines = bundle.labelsCsv.trim().split("\n");
    expect(csvLines).toHaveLength(2);
    expect(csvLines[0]).toBe("image,label");
    expect(csvLines[1]).toBe("crops/citizenship_inline_p1_fullName_0001.png,नाम थर: आभास बस्नेत");
    expect(bundle.labelsCsv).not.toContain("काठमाडौं");
    expect(bundle.labelsCsv).not.toContain("सीता");

    const metaEntries: DatasetMetadataEntry[] = bundle.metadataJsonl
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(metaEntries).toHaveLength(3);

    expect(metaEntries[0].kind).toBe("verified_field");
    expect(metaEntries[0].correctedText).toBe("नाम थर: आभास बस्नेत");
    expect(metaEntries[0].sourceLineText).toBe("नाम थर: आभास वसनेत");
    expect(metaEntries[0].labelReconstructed).toBe(true);
    expect(metaEntries[0].consentStatus).toBe("user_consented");
    expect(metaEntries[0].licenseStatus).toBe("CC-BY-4.0");
    expect(metaEntries[0].train_only).toBe(true);

    expect(metaEntries[1].kind).toBe("ambiguous_field");
    expect(metaEntries[1].crop.folder).toBe("hard_crops");
    expect(metaEntries[1].correctedText).toBeNull();
    expect(metaEntries[1].partialEdit).toBe("काठमाडौं");
    expect(metaEntries[1].ambiguityReason).toBe("suffix_stripped_split");

    expect(metaEntries[2].kind).toBe("ambiguous_field");
    expect(metaEntries[2].crop.folder).toBe("hard_crops");
    expect(metaEntries[2].correctedText).toBeNull();
    expect(metaEntries[2].ambiguityReason).toBe("multiple_value_occurrences_in_line");
  });

  it("resolveExportLabel avoids duplicating prefix if operator already typed the full line", () => {
    const res = resolveExportLabel({
      key: "fullName",
      label: "Full Name",
      labelNe: "नाम थर",
      nepali: "नाम थर: आभास बस्नेत",
      english: "Aabhas Basnet",
      initialRawOcr: "आभास वसनेत",
      sourceLineText: "नाम थर: आभास वसनेत",
      sourcePrefixStripped: true,
      sourceSuffixStripped: false,
      group: "identity",
    });
    expect(res).toEqual({
      status: "verified",
      label: "नाम थर: आभास बस्नेत",
      reconstructed: true,
    });
  });

  it("computes deterministic split hints", () => {
    const a = computeSplitHint("doc-42:sample.pdf");
    const b = computeSplitHint("doc-42:sample.pdf");
    expect(a).toBe(b);
    expect(["train", "val", "test"]).toContain(a);
  });

  it("exports keepLine()-retained review: true lines to hard_crops/ when droppedLines is empty and deduplicates against edited fields", async () => {
    const fakeCanvas = { width: 1000, height: 1400 } as HTMLCanvasElement;
    const recognizedLines: LineResult[] = [
      {
        box: [40, 60, 280, 26],
        recognitionBox: [26, 54, 308, 38],
        text: "नेपाली नागरिकताको प्रमाणपत्र",
        confidence: 0.96,
        ms: 10,
        review: false,
      },
      {
        box: [40, 120, 260, 28],
        recognitionBox: [24, 112, 292, 44],
        text: "आभास वसनेत",
        confidence: 0.72,
        rawConfidence: 0.65,
        usedPadTta: true,
        ms: 14,
        review: true,
      },
      {
        box: [40, 180, 220, 24],
        recognitionBox: [28, 174, 244, 36],
        text: "जिल्ला काठमान्डौ",
        confidence: 0.61,
        rawConfidence: 0.54,
        usedPadTta: true,
        ms: 16,
        review: true,
      },
    ];

    // Confirm every realistic non-empty >= 6px line stays in page.lines via keepLine() and never enters droppedLines
    const kept = recognizedLines.filter((l) => keepLine(l));
    const dropped = recognizedLines.filter((l) => !keepLine(l));
    expect(kept).toHaveLength(3);
    expect(dropped).toHaveLength(0);

    const page: ExportPageInput = {
      docId: "doc-review-1",
      docName: "blurry_form.png",
      pageNumber: 1,
      docType: "citizenship",
      blurBoost: true,
      suppressRedMarks: false,
      rawCanvas: fakeCanvas,
      lines: kept,
      droppedLines: dropped,
      fields: [
        {
          key: "fullName",
          label: "Full Name",
          labelNe: "नाम थर",
          nepali: "आभास बस्नेत",
          english: "Aabhas Basnet",
          rawOcr: "आभास वसनेत",
          initialRawOcr: "आभास वसनेत",
          sourceBox: [40, 120, 260, 28],
          sourceRecognitionBox: [24, 112, 292, 44],
          sourceConfidence: 0.72,
          sourceRawConfidence: 0.65,
          sourceUsedPadTta: true,
          userEdited: true,
          group: "identity",
        },
      ],
    };

    const counts = countDatasetExportItems([page]);
    const bundle = await buildActiveLearningBundle([page], mockEncoder);

    expect(counts.verified).toBe(1);
    expect(counts.verifiedFields).toBe(1);
    expect(counts.hard).toBe(1);
    expect(counts.reviewLines).toBe(1);
    expect(counts.droppedLines).toBe(0);
    expect(bundle.verifiedCount).toBe(counts.verified);
    expect(bundle.hardCropCount).toBe(counts.hard);

    const csvLines = bundle.labelsCsv.trim().split("\n");
    expect(csvLines).toHaveLength(2);
    expect(csvLines[1]).toBe("crops/blurry_form_p1_fullName_0001.png,आभास बस्नेत");
    expect(bundle.labelsCsv).not.toContain("जिल्ला काठमान्डौ");

    const metaEntries: DatasetMetadataEntry[] = bundle.metadataJsonl
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(metaEntries).toHaveLength(2);
    expect(metaEntries[0].kind).toBe("verified_field");
    expect(metaEntries[1].kind).toBe("review_line");
    expect(metaEntries[1].crop.folder).toBe("hard_crops");
    expect(metaEntries[1].crop.path).toBe("hard_crops/blurry_form_p1_review_0001.png");
    expect(metaEntries[1].rawOcr).toBe("जिल्ला काठमान्डौ");
    expect(metaEntries[1].correctedText).toBeNull();
    expect(metaEntries[1].confidence).toBeCloseTo(0.61, 5);
    expect(metaEntries[1].rawConfidence).toBeCloseTo(0.54, 5);
    expect(metaEntries[1].usedPadTta).toBe(true);

    // Ensure no top-level string ends in an image extension
    for (const entry of metaEntries) {
      for (const val of Object.values(entry)) {
        if (typeof val === "string") {
          expect(val.toLowerCase()).not.toMatch(/\.(png|jpg|jpeg|bmp|webp|tif|tiff)$/);
        }
      }
    }
  });

  it("preserves table cell geometry/edit state and exports single-line edits to labels.csv and multi-line edits to hard_crops/", async () => {
    const fakeCanvas = { width: 1000, height: 1400 } as HTMLCanvasElement;
    const initialTable: TableResult = {
      box: [80, 160, 520, 160],
      rows: 2,
      cols: 3,
      grid: [
        ["आय", "विवरण", "कर"],
        ["६,००,०००", "प्रथम किस्ता दोस्रो किस्ता", "१२,०००"],
      ],
      cells: [
        {
          row: 0,
          col: 0,
          rowSpan: 1,
          colSpan: 1,
          text: "आय",
          cropBoxes: [[100, 172, 60, 22]],
          recognitionBox: [92, 166, 76, 34],
          confidence: 0.96,
          initialRawOcr: "आय",
          userEdited: false,
        },
        {
          row: 1,
          col: 0,
          rowSpan: 1,
          colSpan: 1,
          text: "६,००,०००",
          cropBoxes: [[100, 220, 140, 24]],
          recognitionBox: [90, 214, 160, 36],
          confidence: 0.78,
          rawConfidence: 0.71,
          usedPadTta: true,
          initialRawOcr: "६,००,०००",
          userEdited: false,
        },
        {
          row: 1,
          col: 1,
          rowSpan: 2,
          colSpan: 1,
          text: "प्रथम किस्ता दोस्रो किस्ता",
          cropBoxes: [
            [260, 220, 160, 22],
            [260, 248, 140, 22],
          ],
          recognitionBox: [250, 214, 180, 62],
          confidence: 0.69,
          rawConfidence: 0.62,
          usedPadTta: false,
          initialRawOcr: "प्रथम किस्ता दोस्रो किस्ता",
          userEdited: false,
        },
        {
          row: 1,
          col: 2,
          rowSpan: 1,
          colSpan: 1,
          text: "१२,०००",
          cropBoxes: [[440, 220, 120, 24]],
          recognitionBox: [432, 214, 136, 36],
          confidence: 0.94,
          initialRawOcr: "१२,०००",
          userEdited: false,
        },
      ],
      markdown: "",
    };

    // Simulate user editing single-line cell (1,0), then async offline English hydration
    let updated = updateTableCell(initialTable, 1, 0, {
      text: "६,५०,०००",
      englishOverridden: false,
    });
    updated = updateTableCell(updated, 1, 0, {
      english: "6,50,000",
      englishOverridden: false,
    });
    // Simulate user editing multi-line merged cell (1,1)
    updated = updateTableCell(updated, 1, 1, {
      text: "पहिलो किस्ता दोस्रो किस्ता",
      englishOverridden: false,
    });
    // Simulate English-only override on cell (1,2) -> MUST NOT mark Nepali userEdited
    updated = updateTableCell(updated, 1, 2, {
      english: "12,000.00",
      englishOverridden: true,
    });

    const cells = ensureTableCells(updated);
    const editedSingle = cells.find((c) => c.row === 1 && c.col === 0)!;
    const editedMulti = cells.find((c) => c.row === 1 && c.col === 1)!;
    const englishOnly = cells.find((c) => c.row === 1 && c.col === 2)!;

    expect(editedSingle.userEdited).toBe(true);
    expect(editedSingle.initialRawOcr).toBe("६,००,०००");
    expect(editedSingle.cropBoxes).toEqual([[100, 220, 140, 24]]);
    expect(editedSingle.recognitionBox).toEqual([90, 214, 160, 36]);
    expect(editedSingle.confidence).toBeCloseTo(0.78, 5);
    expect(editedSingle.rawConfidence).toBeCloseTo(0.71, 5);
    expect(editedSingle.usedPadTta).toBe(true);

    expect(editedMulti.userEdited).toBe(true);
    expect(editedMulti.cropBoxes).toHaveLength(2);
    expect(englishOnly.userEdited).toBe(false);

    // Include the low-confidence table cell line in page.lines to verify deduplication against the edited cell
    const page: ExportPageInput = {
      docId: "doc-table-1",
      docName: "notebook_table.png",
      pageNumber: 1,
      docType: "tax_clearance",
      blurBoost: false,
      suppressRedMarks: true,
      rawCanvas: fakeCanvas,
      fields: [],
      lines: [
        {
          box: [100, 220, 140, 24],
          recognitionBox: [90, 214, 160, 36],
          text: "६,००,०००",
          confidence: 0.78,
          rawConfidence: 0.71,
          usedPadTta: true,
          ms: 12,
          isTableCell: true,
          review: true,
        },
      ],
      tables: [updated],
      droppedLines: [],
    };

    const counts = countDatasetExportItems([page]);
    const bundle = await buildActiveLearningBundle([page], mockEncoder);

    expect(counts.verified).toBe(1);
    expect(counts.verifiedTableCells).toBe(1);
    expect(counts.hard).toBe(1);
    expect(counts.ambiguousEdits).toBe(1);
    expect(counts.reviewLines).toBe(0);
    expect(bundle.verifiedCount).toBe(counts.verified);
    expect(bundle.hardCropCount).toBe(counts.hard);

    const csvLines = bundle.labelsCsv.trim().split("\n");
    expect(csvLines).toHaveLength(2);
    expect(csvLines[1]).toBe('crops/notebook_table_p1_t1_r1_c0_0001.png,"६,५०,०००"');
    expect(bundle.labelsCsv).not.toContain("पहिलो किस्ता");
    expect(bundle.labelsCsv).not.toContain("१२,०००");

    const metaEntries: DatasetMetadataEntry[] = bundle.metadataJsonl
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(metaEntries).toHaveLength(2);

    expect(metaEntries[0].kind).toBe("verified_table_cell");
    expect(metaEntries[0].tableCell).toEqual({
      tableIndex: 0,
      row: 1,
      col: 0,
      rowSpan: 1,
      colSpan: 1,
    });
    expect(metaEntries[0].rawOcr).toBe("६,००,०००");
    expect(metaEntries[0].correctedText).toBe("६,५०,०००");
    expect(metaEntries[0].confidence).toBeCloseTo(0.78, 5);
    expect(metaEntries[0].rawConfidence).toBeCloseTo(0.71, 5);
    expect(metaEntries[0].usedPadTta).toBe(true);

    expect(metaEntries[1].kind).toBe("ambiguous_table_cell");
    expect(metaEntries[1].crop.folder).toBe("hard_crops");
    expect(metaEntries[1].correctedText).toBeNull();
    expect(metaEntries[1].partialEdit).toBe("पहिलो किस्ता दोस्रो किस्ता");
    expect(metaEntries[1].ambiguityReason).toBe("multi_line_table_cell");
  });

  it("lazily re-renders evicted pages (>12 pages) via renderCanvas and zeroes temporary canvases after encoding", async () => {
    const renderedTempCanvases: Array<{ width: number; height: number }> = [];
    const cachedCanvases: Array<{ width: number; height: number }> = [];
    const renderCalls: number[] = [];

    const pages: ExportPageInput[] = [];
    for (let pageNumber = 1; pageNumber <= 15; pageNumber++) {
      const isEvicted = pageNumber <= 3;
      const isEmptyEvicted = pageNumber === 4;

      if (isEmptyEvicted) {
        const unusedRender = vi.fn(async () => {
          renderCalls.push(pageNumber);
          return { width: 1000, height: 1400 } as HTMLCanvasElement;
        });
        pages.push({
          docId: "doc-pdf-15",
          docName: "long_packet.pdf",
          pageNumber,
          docType: "citizenship",
          blurBoost: false,
          suppressRedMarks: false,
          fields: [],
          lines: [
            {
              box: [40, 80, 200, 24],
              text: "उच्च विश्वास",
              confidence: 0.97,
              ms: 8,
              review: false,
            },
          ],
          tables: [],
          droppedLines: [],
          rawCanvas: null,
          renderCanvas: unusedRender,
        });
        continue;
      }

      const cachedCanvas = isEvicted
        ? null
        : ({ width: 1000, height: 1400 } as HTMLCanvasElement);
      if (cachedCanvas) cachedCanvases.push(cachedCanvas);

      pages.push({
        docId: "doc-pdf-15",
        docName: "long_packet.pdf",
        pageNumber,
        docType: "citizenship",
        blurBoost: false,
        suppressRedMarks: false,
        fields:
          pageNumber === 1
            ? [
                {
                  key: "fullName",
                  label: "Full Name",
                  labelNe: "नाम थर",
                  nepali: "सीता शर्मा",
                  english: "Sita Sharma",
                  initialRawOcr: "सीता सरमा",
                  sourceBox: [40, 100, 220, 26],
                  sourceRecognitionBox: [28, 94, 244, 38],
                  sourceConfidence: 0.81,
                  userEdited: true,
                  group: "identity",
                },
              ]
            : [],
        lines:
          pageNumber === 1
            ? []
            : [
                {
                  box: [40, 140, 220, 24],
                  recognitionBox: [28, 134, 244, 36],
                  text: `पृष्ठ ${pageNumber}`,
                  confidence: 0.66,
                  ms: 10,
                  review: true,
                },
              ],
        tables: [],
        droppedLines: [],
        rawCanvas: cachedCanvas,
        renderCanvas: isEvicted
          ? async () => {
              renderCalls.push(pageNumber);
              const tmp = { width: 1000, height: 1400 } as HTMLCanvasElement;
              renderedTempCanvases.push(tmp);
              return tmp;
            }
          : undefined,
      });
    }

    const counts = countDatasetExportItems(pages);
    const bundle = await buildActiveLearningBundle(pages, mockEncoder);

    expect(renderCalls).toEqual([1, 2, 3]);
    expect(renderedTempCanvases).toHaveLength(3);
    for (const tmp of renderedTempCanvases) {
      expect(tmp.width).toBe(0);
      expect(tmp.height).toBe(0);
    }
    for (const cached of cachedCanvases) {
      expect(cached.width).toBe(1000);
      expect(cached.height).toBe(1400);
    }

    expect(counts.verified).toBe(1);
    expect(counts.hard).toBe(13); // pages 2, 3, and 5..15
    expect(bundle.verifiedCount).toBe(counts.verified);
    expect(bundle.hardCropCount).toBe(counts.hard);

    const metaEntries: DatasetMetadataEntry[] = bundle.metadataJsonl
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const exportedPages = metaEntries.map((m) => m.document.page);
    expect(exportedPages).toEqual([1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it("exports all 15 edited pages when pages 1-3 were evicted from the 12-canvas LRU cache while keeping peak live canvases <= 12", async () => {
    const MAX_CACHED = 12;
    const TOTAL_PAGES = 15;
    const rawCanvases = new Map<string, PreparedCanvasEntry>();
    const allAllocatedCanvases: Array<{ width: number; height: number; pageNumber: number; temporary: boolean }> = [];
    let peakLiveCanvases = 0;

    const countLiveCanvases = () =>
      allAllocatedCanvases.filter((c) => c.width > 0 && c.height > 0).length;

    const makeCanvas = (pageNumber: number, temporary: boolean): HTMLCanvasElement => {
      const c = { width: 1000, height: 1400, pageNumber, temporary };
      allAllocatedCanvases.push(c);
      peakLiveCanvases = Math.max(peakLiveCanvases, countLiveCanvases());
      return c as unknown as HTMLCanvasElement;
    };

    // Simulate scanning 15 pages sequentially through the 12-canvas LRU cache (pages 1..3 get evicted)
    for (let p = 1; p <= TOTAL_PAGES; p++) {
      const canvas = makeCanvas(p, false);
      storePreparedCanvasEntry(rawCanvases, "packet-15", p, {
        canvas,
        imageUrl: `blob:page-${p}`,
        w: 1000,
        h: 1400,
        pageCount: TOTAL_PAGES,
        rotation: 0,
        deskewAngle: 0,
        deskewed: true,
      });
      evictOldestPreparedCanvases(rawCanvases, MAX_CACHED, `packet-15:${p}`);
    }

    expect(rawCanvases.size).toBe(MAX_CACHED);
    expect(countLiveCanvases()).toBe(MAX_CACHED);
    expect(getMatchingPreparedCanvas(rawCanvases, "packet-15", 1, 0)).toBeNull();
    expect(getMatchingPreparedCanvas(rawCanvases, "packet-15", 2, 0)).toBeNull();
    expect(getMatchingPreparedCanvas(rawCanvases, "packet-15", 3, 0)).toBeNull();
    expect(getMatchingPreparedCanvas(rawCanvases, "packet-15", 4, 0)).not.toBeNull();

    // Reset peak tracker to the 12-canvas cache baseline before starting export
    peakLiveCanvases = countLiveCanvases();

    const rerenderedPages: number[] = [];
    const pageInputs: ExportPageInput[] = [];
    for (let p = 1; p <= TOTAL_PAGES; p++) {
      const cached = getMatchingPreparedCanvas(rawCanvases, "packet-15", p, 0);
      pageInputs.push({
        docId: "packet-15",
        docName: "legal_packet.pdf",
        pageNumber: p,
        docType: "citizenship",
        blurBoost: false,
        suppressRedMarks: false,
        rawCanvas: cached?.canvas ?? null,
        loadRawCanvas: async () => {
          const liveCached = getMatchingPreparedCanvas(rawCanvases, "packet-15", p, 0);
          if (liveCached) {
            return { canvas: liveCached.canvas, temporary: false };
          }
          evictOldestPreparedCanvases(rawCanvases, MAX_CACHED - 1);
          rerenderedPages.push(p);
          return { canvas: makeCanvas(p, true), temporary: true };
        },
        fields: [
          {
            key: "fullName",
            label: "Full Name",
            labelNe: "नाम थर",
            nepali: `आवेदक पृष्ठ ${p}`,
            english: `Applicant Page ${p}`,
            initialRawOcr: `अवेदक पृष्ठ ${p}`,
            sourceBox: [40, 120, 260, 32],
            sourceConfidence: 0.9,
            userEdited: true,
            group: "identity",
          },
        ],
        droppedLines: [
          {
            box: [40, 300, 180, 24],
            text: `low-${p}`,
            confidence: 0.4,
            ms: 10,
            review: true,
          },
        ],
      });
    }

    const bundle = await buildActiveLearningBundle(pageInputs, mockEncoder, {
      consentStatus: "user_consented",
      licenseStatus: "proprietary-consented",
    });

    expect(bundle.failedPages).toEqual([]);
    expect(bundle.verifiedCount).toBe(TOTAL_PAGES);
    expect(bundle.hardCropCount).toBe(TOTAL_PAGES);
    expect(peakLiveCanvases).toBeLessThanOrEqual(MAX_CACHED);
    expect(rawCanvases.size).toBeLessThanOrEqual(MAX_CACHED);

    // Pages 1..3 were definitely re-rendered on demand, and every temporary canvas was zeroed in finally
    expect(rerenderedPages).toEqual(expect.arrayContaining([1, 2, 3]));
    const tempCanvases = allAllocatedCanvases.filter((c) => c.temporary);
    expect(tempCanvases.length).toBeGreaterThanOrEqual(3);
    for (const temp of tempCanvases) {
      expect(temp.width).toBe(0);
      expect(temp.height).toBe(0);
    }

    // Verify all 15 pages appear in labels.csv and crops/
    const csvLines = bundle.labelsCsv.trim().split("\n");
    expect(csvLines).toHaveLength(TOTAL_PAGES + 1);
    for (let p = 1; p <= TOTAL_PAGES; p++) {
      expect(bundle.labelsCsv).toContain(`crops/legal_packet_p${p}_fullName_`);
      expect(bundle.labelsCsv).toContain(`आवेदक पृष्ठ ${p}`);
    }

    // Verify selected consentStatus and licenseStatus appear in every metadata.jsonl row
    const metaEntries: DatasetMetadataEntry[] = bundle.metadataJsonl
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(metaEntries).toHaveLength(TOTAL_PAGES * 2);
    for (const entry of metaEntries) {
      expect(entry.consentStatus).toBe("user_consented");
      expect(entry.licenseStatus).toBe("proprietary-consented");
    }
  });

  it("reports unrecoverable page canvas failures explicitly in failedPages instead of silently skipping", async () => {
    const pageMissingLoader: ExportPageInput = {
      docId: "doc-missing",
      docName: "broken.pdf",
      pageNumber: 1,
      docType: "citizenship",
      blurBoost: false,
      suppressRedMarks: false,
      rawCanvas: null,
      fields: [
        {
          key: "fullName",
          label: "Full Name",
          labelNe: "नाम थर",
          nepali: "नेपाल सरकार",
          english: "Government of Nepal",
          sourceBox: [10, 10, 200, 30],
          userEdited: true,
          group: "identity",
        },
      ],
      droppedLines: [],
    };

    const pageThrowingLoader: ExportPageInput = {
      ...pageMissingLoader,
      pageNumber: 2,
      loadRawCanvas: async () => {
        throw new Error("PDF decode failed");
      },
      droppedLines: [{ box: [10, 60, 100, 20], text: "??", confidence: 0.3, ms: 5, review: true }],
    };

    const bundle = await buildActiveLearningBundle([pageMissingLoader, pageThrowingLoader], mockEncoder);
    expect(bundle.verifiedCount).toBe(0);
    expect(bundle.hardCropCount).toBe(0);
    expect(bundle.failedPages).toEqual([
      {
        docId: "doc-missing",
        docName: "broken.pdf",
        pageNumber: 1,
        reason: "missing_canvas",
        skippedVerifiedCount: 1,
        skippedHardCropCount: 0,
      },
      {
        docId: "doc-missing",
        docName: "broken.pdf",
        pageNumber: 2,
        reason: "PDF decode failed",
        skippedVerifiedCount: 1,
        skippedHardCropCount: 1,
      },
    ]);
  });

  it("defaults export consent selection to internal_only and unspecified and validates commercial selections", () => {
    const defaults = createDefaultExportSelection();
    expect(defaults).toEqual({
      consentStatus: DEFAULT_EXPORT_CONSENT_STATUS,
      licenseStatus: DEFAULT_EXPORT_LICENSE_STATUS,
      commercialConsentConfirmed: false,
    });
    expect(defaults.consentStatus).toBe("internal_only");
    expect(defaults.licenseStatus).toBe("unspecified");
    expect(validateExportSelection(defaults)).toEqual({ valid: true, commercialEligible: false });

    // Commercial consent without allowlisted license or confirmation must be rejected
    expect(
      validateExportSelection({
        consentStatus: "user_consented",
        licenseStatus: "unspecified",
        commercialConsentConfirmed: false,
      }).valid
    ).toBe(false);

    expect(
      validateExportSelection({
        consentStatus: "user_consented",
        licenseStatus: "CC-BY-4.0",
        commercialConsentConfirmed: false,
      }).valid
    ).toBe(false);

    // Commercial consent with allowlisted license + explicit confirmation passes
    for (const lic of ["proprietary-consented", "CC-BY-4.0"]) {
      expect(COMMERCIAL_ALLOWLIST_LICENSES).toContain(lic);
      expect(
        validateExportSelection({
          consentStatus: "user_consented",
          licenseStatus: lic,
          commercialConsentConfirmed: true,
        })
      ).toEqual({ valid: true, commercialEligible: true });
    }
  });
});

describe("areDatasetItemCountsEqual", () => {
  const base: DatasetItemCounts = {
    verified: 5,
    hard: 9,
    verifiedFields: 3,
    verifiedTableCells: 2,
    ambiguousEdits: 1,
    droppedLines: 4,
    reviewLines: 4,
  };

  it("returns true for identical snapshots (same or distinct object references)", () => {
    expect(areDatasetItemCountsEqual(base, base)).toBe(true);
    expect(areDatasetItemCountsEqual(base, { ...base })).toBe(true);
  });

  const fields: Array<keyof DatasetItemCounts> = [
    "verified",
    "hard",
    "verifiedFields",
    "verifiedTableCells",
    "ambiguousEdits",
    "droppedLines",
    "reviewLines",
  ];

  for (const field of fields) {
    it(`returns false when ${field} differs`, () => {
      const modified: DatasetItemCounts = { ...base, [field]: base[field] + 1 };
      expect(areDatasetItemCountsEqual(base, modified)).toBe(false);
      expect(areDatasetItemCountsEqual(modified, base)).toBe(false);
    });
  }
});
