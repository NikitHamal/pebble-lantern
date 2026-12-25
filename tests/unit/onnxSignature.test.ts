import { describe, expect, it } from "vitest";
import {
  assertOnnxCommercialProvenance,
  assertOnnxGraphSignature,
  DEFAULT_DET_SIGNATURE,
  DEFAULT_GLYPH_CORE_SIGNATURE,
  inspectOnnxGraphSignature,
} from "../../scripts/onnx-signature.mjs";

const encoder = new TextEncoder();

function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Uint8Array.from(bytes);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function encodeLengthDelimited(fieldNumber: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.byteLength);
  return concatBytes([tag, len, payload]);
}

function encodeString(fieldNumber: number, value: string): Uint8Array {
  return encodeLengthDelimited(fieldNumber, encoder.encode(value));
}

function encodeVarintField(fieldNumber: number, value: number): Uint8Array {
  return concatBytes([encodeVarint((fieldNumber << 3) | 0), encodeVarint(value)]);
}

function buildSyntheticOnnxModel(opts: {
  inputs: string[];
  initializers?: string[];
  outputs?: string[];
  ops: string[];
  metadataProps?: Record<string, string>;
}): Uint8Array {
  const graphFields: Uint8Array[] = [];

  for (const opType of opts.ops) {
    // NodeProto: field 4 = op_type
    const node = encodeString(4, opType);
    graphFields.push(encodeLengthDelimited(1, node));
  }

  for (const initName of opts.initializers ?? []) {
    // TensorProto: field 8 = name, field 9 = raw_data
    const tensor = concatBytes([
      encodeString(8, initName),
      encodeLengthDelimited(9, new Uint8Array([1, 2, 3, 4])),
    ]);
    graphFields.push(encodeLengthDelimited(5, tensor));
  }

  for (const inputName of opts.inputs) {
    // ValueInfoProto: field 1 = name
    graphFields.push(encodeLengthDelimited(11, encodeString(1, inputName)));
  }

  for (const outputName of opts.outputs ?? ["logits"]) {
    // ValueInfoProto: field 1 = name
    graphFields.push(encodeLengthDelimited(12, encodeString(1, outputName)));
  }

  const graph = concatBytes(graphFields);
  // ModelProto: field 1 = ir_version (varint), field 7 = graph (GraphProto), field 14 = metadata_props
  const modelFields: Uint8Array[] = [encodeVarintField(1, 9), encodeLengthDelimited(7, graph)];
  for (const [key, value] of Object.entries(opts.metadataProps ?? {})) {
    const entry = concatBytes([encodeString(1, key), encodeString(2, value)]);
    modelFields.push(encodeLengthDelimited(14, entry));
  }
  return concatBytes(modelFields);
}

describe("ONNX graph-signature validator (scripts/onnx-signature.mjs)", () => {
  it("accepts a valid dual-input selective-Conv graph and excludes initializers from inputs", () => {
    const ops = [
      ...Array(6).fill("Conv"),
      ...Array(13).fill("ConvInteger"),
      ...Array(41).fill("DynamicQuantizeLinear"),
    ];
    const model = buildSyntheticOnnxModel({
      inputs: ["image", "widths", "stem.weight"],
      initializers: ["stem.weight"],
      outputs: ["logits"],
      ops,
    });

    const summary = assertOnnxGraphSignature(model, DEFAULT_GLYPH_CORE_SIGNATURE, "glyph-core.int8.onnx");
    expect(summary.inputs).toEqual(["image", "widths"]);
    expect(summary.outputs).toEqual(["logits"]);
    expect(summary.opCounts.Conv).toBe(6);
    expect(summary.opCounts.ConvInteger).toBe(13);
    expect(summary.opCounts.DynamicQuantizeLinear).toBe(41);
  });

  it("rejects a legacy v1.0.0 single-input all-ConvInteger graph", () => {
    const ops = [
      ...Array(19).fill("ConvInteger"),
      ...Array(47).fill("DynamicQuantizeLinear"),
    ];
    const legacyModel = buildSyntheticOnnxModel({
      inputs: ["image"],
      outputs: ["logits"],
      ops,
    });

    const summary = inspectOnnxGraphSignature(legacyModel);
    expect(summary.inputs).toEqual(["image"]);
    expect(summary.opCounts.Conv ?? 0).toBe(0);
    expect(summary.opCounts.ConvInteger).toBe(19);

    expect(() =>
      assertOnnxGraphSignature(legacyModel, DEFAULT_GLYPH_CORE_SIGNATURE, "glyph-core.int8.onnx")
    ).toThrow(/missing required graph input\(s\) \[widths\].*expected at least 1 FP32 Conv op\(s\)/);
  });

  it("rejects a dual-input graph that quantizes all Conv ops to ConvInteger", () => {
    const model = buildSyntheticOnnxModel({
      inputs: ["image", "widths"],
      ops: Array(19).fill("ConvInteger"),
    });

    expect(() =>
      assertOnnxGraphSignature(model, DEFAULT_GLYPH_CORE_SIGNATURE, "glyph-core.int8.onnx")
    ).toThrow(/expected at least 1 FP32 Conv op\(s\).*found Conv=0 \(ConvInteger=19\)/);
  });

  it("rejects a single-input graph even when FP32 Conv ops are present", () => {
    const model = buildSyntheticOnnxModel({
      inputs: ["image"],
      ops: [...Array(6).fill("Conv"), ...Array(13).fill("ConvInteger")],
    });

    expect(() =>
      assertOnnxGraphSignature(model, DEFAULT_GLYPH_CORE_SIGNATURE, "glyph-core.int8.onnx")
    ).toThrow(/missing required graph input\(s\) \[widths\]/);
  });

  it("validates detector graphs with DEFAULT_DET_SIGNATURE and rejects invalid detectors", () => {
    const validDet = buildSyntheticOnnxModel({
      inputs: ["x"],
      outputs: ["fetch_name_0"],
      ops: [...Array(18).fill("Conv"), ...Array(54).fill("ConvInteger")],
    });
    const summary = assertOnnxGraphSignature(validDet, DEFAULT_DET_SIGNATURE, "det.onnx");
    expect(summary.inputs).toEqual(["x"]);
    expect(summary.outputs).toEqual(["fetch_name_0"]);
    expect(summary.opCounts.Conv).toBe(18);
    expect(summary.opCounts.ConvInteger).toBe(54);

    const wrongInput = buildSyntheticOnnxModel({
      inputs: ["image"],
      outputs: ["fetch_name_0"],
      ops: ["Conv"],
    });
    expect(() =>
      assertOnnxGraphSignature(wrongInput, DEFAULT_DET_SIGNATURE, "det.onnx")
    ).toThrow(/missing required graph input\(s\) \[x\]/);

    const noFp32Conv = buildSyntheticOnnxModel({
      inputs: ["x"],
      outputs: ["fetch_name_0"],
      ops: Array(10).fill("ConvInteger"),
    });
    expect(() =>
      assertOnnxGraphSignature(noFp32Conv, DEFAULT_DET_SIGNATURE, "det.onnx")
    ).toThrow(/expected at least 1 FP32 Conv op\(s\)/);
  });

  it("rejects empty, truncated, or graphless buffers cleanly", () => {
    expect(() => inspectOnnxGraphSignature(new Uint8Array(0))).toThrow(/empty buffer/);
    expect(() => inspectOnnxGraphSignature(encodeVarintField(1, 9))).toThrow(/missing a graph/);
    // Truncated length-delimited graph field claiming 100 bytes with only 2 present
    const truncated = concatBytes([encodeVarint((7 << 3) | 2), encodeVarint(100), new Uint8Array([1, 2])]);
    expect(() => inspectOnnxGraphSignature(truncated)).toThrow(/exceeds buffer bounds/);
  });

  it("parses ONNX ModelProto metadata_props and validates commercial provenance", () => {
    const provenance = {
      commercial_eligible: true,
      manifest_schema_version: "1.0",
      cleared_sources: ["synth", "ne_hw_lines"],
    };
    const commercialModel = buildSyntheticOnnxModel({
      inputs: ["image", "widths"],
      ops: ["Conv", "ConvInteger"],
      metadataProps: {
        commercial_eligible: "true",
        license_provenance: JSON.stringify(provenance),
      },
    });

    const sig = inspectOnnxGraphSignature(commercialModel);
    expect(sig.metadataProps.commercial_eligible).toBe("true");
    expect(JSON.parse(sig.metadataProps.license_provenance)).toEqual(provenance);

    const verified = assertOnnxCommercialProvenance(commercialModel, "glyph-core.int8.onnx");
    expect(verified.commercial_eligible).toBe(true);
    expect(verified.license_provenance).toEqual(provenance);

    // Also accepts pre-parsed signature objects
    expect(assertOnnxCommercialProvenance(sig, "glyph-core.int8.onnx").commercial_eligible).toBe(true);
  });

  it("rejects ONNX models missing, false, or malformed commercial provenance metadata", () => {
    const unverified = buildSyntheticOnnxModel({
      inputs: ["image", "widths"],
      ops: ["Conv"],
    });
    expect(() => assertOnnxCommercialProvenance(unverified, "glyph-core.int8.onnx")).toThrow(
      /lacks commercial_eligible="true"/
    );

    const nonCommercial = buildSyntheticOnnxModel({
      inputs: ["image", "widths"],
      ops: ["Conv"],
      metadataProps: {
        commercial_eligible: "false",
        license_provenance: JSON.stringify({ commercial_eligible: false }),
      },
    });
    expect(() => assertOnnxCommercialProvenance(nonCommercial, "glyph-core.int8.onnx")).toThrow(
      /lacks commercial_eligible="true"/
    );

    const missingProv = buildSyntheticOnnxModel({
      inputs: ["image", "widths"],
      ops: ["Conv"],
      metadataProps: {
        commercial_eligible: "true",
      },
    });
    expect(() => assertOnnxCommercialProvenance(missingProv, "glyph-core.int8.onnx")).toThrow(
      /missing "license_provenance"/
    );

    const malformedProv = buildSyntheticOnnxModel({
      inputs: ["image", "widths"],
      ops: ["Conv"],
      metadataProps: {
        commercial_eligible: "true",
        license_provenance: "{not-valid-json",
      },
    });
    expect(() => assertOnnxCommercialProvenance(malformedProv, "glyph-core.int8.onnx")).toThrow(
      /malformed metadata_props/
    );

    const contradictoryProv = buildSyntheticOnnxModel({
      inputs: ["image", "widths"],
      ops: ["Conv"],
      metadataProps: {
        commercial_eligible: "true",
        license_provenance: JSON.stringify({ commercial_eligible: false }),
      },
    });
    expect(() => assertOnnxCommercialProvenance(contradictoryProv, "glyph-core.int8.onnx")).toThrow(
      /does not mark commercial_eligible=true/
    );
  });
});
