import { describe, expect, it } from "vitest";
import {
  buildActiveLearningBundle,
  clampBox,
  computeSplitHint,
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
  });

  it("computes deterministic split hints", () => {
    const a = computeSplitHint("doc-42:sample.pdf");
    const b = computeSplitHint("doc-42:sample.pdf");
    expect(a).toBe(b);
    expect(["train", "val", "test"]).toContain(a);
  });
});
