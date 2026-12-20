import { describe, expect, it } from "vitest";
import manifest from "../../../models.lock.json";
import { parseDocument } from "../docParsers";
import {
  buildActiveLearningBundle,
  clampBox,
  COMMERCIAL_ALLOWLIST_LICENSES,
  computeSplitHint,
  CONSENT_STATUS_OPTIONS,
  isCommercialEligible,
  LICENSE_STATUS_OPTIONS,
  resolveExportLabel,
  type CropPngEncoder,
  type DatasetMetadataEntry,
  type ExportPageInput,
} from "../datasetExport";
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

  it("exposes allowlisted consent/license options defaulting to non-commercial and stamps every metadata.jsonl entry", async () => {
    expect(CONSENT_STATUS_OPTIONS.map((o) => o.value)).toEqual([
      "unverified",
      "internal_only",
      "user_consented",
      "commercial_approved",
    ]);
    expect(LICENSE_STATUS_OPTIONS[0]).toBe("unspecified");
    expect(COMMERCIAL_ALLOWLIST_LICENSES).toEqual([
      "CC0-1.0",
      "CC-BY-4.0",
      "CC-BY-3.0",
      "MIT",
      "Apache-2.0",
      "BSD-2-Clause",
      "BSD-3-Clause",
      "ISC",
      "Unlicense",
      "proprietary-consented",
    ]);

    expect(isCommercialEligible("unverified", "unspecified")).toBe(false);
    expect(isCommercialEligible("internal_only", "CC-BY-4.0")).toBe(false);
    expect(isCommercialEligible("user_consented", "unspecified")).toBe(false);
    expect(isCommercialEligible("user_consented", "CC-BY-4.0")).toBe(true);
    expect(isCommercialEligible("commercial_approved", "proprietary-consented")).toBe(true);

    const fakeCanvas = { width: 1000, height: 1400 } as HTMLCanvasElement;
    const page: ExportPageInput = {
      docId: "doc-3",
      docName: "pan_scan.png",
      pageNumber: 1,
      docType: "tax_clearance",
      blurBoost: false,
      suppressRedMarks: false,
      rawCanvas: fakeCanvas,
      fields: [
        {
          key: "panNo",
          label: "PAN",
          labelNe: "स्थायी लेखा नं.",
          nepali: "६०९८२१४५३",
          english: "609821453",
          rawOcr: "६०९८२१४५२",
          initialRawOcr: "६०९८२१४५२",
          sourceBox: [20, 40, 200, 30],
          sourceConfidence: 0.88,
          userEdited: true,
          group: "financial",
        },
      ],
      droppedLines: [
        {
          box: [20, 100, 180, 24],
          text: "??",
          confidence: 0.35,
          ms: 9,
          review: true,
        },
      ],
    };

    const bundle = await buildActiveLearningBundle([page], mockEncoder, {
      consentStatus: "commercial_approved",
      licenseStatus: "Apache-2.0",
    });

    const metaEntries: DatasetMetadataEntry[] = bundle.metadataJsonl
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(metaEntries).toHaveLength(2);
    for (const entry of metaEntries) {
      expect(entry.consentStatus).toBe("commercial_approved");
      expect(entry.licenseStatus).toBe("Apache-2.0");
      expect(entry.train_only).toBe(true);
    }
  });
});
