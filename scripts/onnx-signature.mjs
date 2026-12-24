/**
 * Lightweight, zero-dependency ONNX protobuf wire parser for verifying
 * model graph inputs and operator counts (e.g., dual-input ['image', 'widths']
 * and selective FP32 Conv retention) during asset setup and CI.
 *
 * ONNX protobuf field numbers used (from onnx.proto):
 *   ModelProto:
 *     7  -> graph (GraphProto, wire type 2)
 *   GraphProto:
 *     1  -> node (repeated NodeProto, wire type 2)
 *     5  -> initializer (repeated TensorProto, wire type 2)
 *     11 -> input (repeated ValueInfoProto, wire type 2)
 *     12 -> output (repeated ValueInfoProto, wire type 2)
 *   NodeProto:
 *     4  -> op_type (string, wire type 2)
 *   TensorProto:
 *     8  -> name (string, wire type 2)
 *   ValueInfoProto:
 *     1  -> name (string, wire type 2)
 */

const textDecoder = new TextDecoder("utf-8", { fatal: false });

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError("Expected Uint8Array, Buffer, or ArrayBuffer for ONNX model bytes.");
}

function readVarint(buf, pos, end) {
  let value = 0;
  let multiplier = 1;
  let count = 0;
  while (pos < end) {
    const byte = buf[pos++];
    count++;
    if (count > 10) {
      throw new Error("Invalid ONNX protobuf: varint exceeds 10 bytes.");
    }
    if (count <= 7) {
      value += (byte & 0x7f) * multiplier;
      multiplier *= 128;
    }
    if ((byte & 0x80) === 0) {
      return { value, pos };
    }
  }
  throw new Error("Invalid ONNX protobuf: unexpected EOF while reading varint.");
}

function skipField(buf, pos, end, wireType) {
  switch (wireType) {
    case 0:
      return readVarint(buf, pos, end).pos;
    case 1:
      if (pos + 8 > end) {
        throw new Error("Invalid ONNX protobuf: unexpected EOF in 64-bit field.");
      }
      return pos + 8;
    case 2: {
      const len = readVarint(buf, pos, end);
      const next = len.pos + len.value;
      if (len.value < 0 || next > end) {
        throw new Error("Invalid ONNX protobuf: length-delimited field exceeds buffer bounds.");
      }
      return next;
    }
    case 5:
      if (pos + 4 > end) {
        throw new Error("Invalid ONNX protobuf: unexpected EOF in 32-bit field.");
      }
      return pos + 4;
    default:
      throw new Error(`Invalid ONNX protobuf: unsupported wire type ${wireType}.`);
  }
}

function readStringField(buf, start, end, targetField) {
  let pos = start;
  while (pos < end) {
    const tag = readVarint(buf, pos, end);
    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value & 7;
    pos = tag.pos;
    if (fieldNumber === targetField && wireType === 2) {
      const len = readVarint(buf, pos, end);
      const next = len.pos + len.value;
      if (len.value < 0 || next > end) {
        throw new Error("Invalid ONNX protobuf: string field exceeds buffer bounds.");
      }
      return textDecoder.decode(buf.subarray(len.pos, next));
    }
    pos = skipField(buf, pos, end, wireType);
  }
  return null;
}

/**
 * Parses an ONNX ModelProto buffer and returns its graph input names
 * (excluding initializers), output names, and operator type counts.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} modelBytes
 * @returns {{ inputs: string[], outputs: string[], opCounts: Record<string, number> }}
 */
export function inspectOnnxGraphSignature(modelBytes) {
  const buf = toUint8Array(modelBytes);
  if (buf.byteLength === 0) {
    throw new Error("Invalid ONNX protobuf: empty buffer.");
  }

  let graphStart = -1;
  let graphEnd = -1;
  let pos = 0;
  const end = buf.byteLength;

  while (pos < end) {
    const tag = readVarint(buf, pos, end);
    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value & 7;
    pos = tag.pos;

    if (fieldNumber === 7 && wireType === 2) {
      const len = readVarint(buf, pos, end);
      const next = len.pos + len.value;
      if (len.value < 0 || next > end) {
        throw new Error("Invalid ONNX protobuf: graph field exceeds buffer bounds.");
      }
      graphStart = len.pos;
      graphEnd = next;
      break;
    }
    pos = skipField(buf, pos, end, wireType);
  }

  if (graphStart === -1) {
    throw new Error("Invalid ONNX protobuf: ModelProto is missing a graph (field 7).");
  }

  const rawInputs = [];
  const outputs = [];
  const initializers = new Set();
  const opCounts = Object.create(null);

  pos = graphStart;
  while (pos < graphEnd) {
    const tag = readVarint(buf, pos, graphEnd);
    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value & 7;
    pos = tag.pos;

    if (wireType === 2 && (fieldNumber === 1 || fieldNumber === 5 || fieldNumber === 11 || fieldNumber === 12)) {
      const len = readVarint(buf, pos, graphEnd);
      const next = len.pos + len.value;
      if (len.value < 0 || next > graphEnd) {
        throw new Error("Invalid ONNX protobuf: graph submessage exceeds bounds.");
      }

      if (fieldNumber === 1) {
        const opType = readStringField(buf, len.pos, next, 4);
        if (opType) {
          opCounts[opType] = (opCounts[opType] ?? 0) + 1;
        }
      } else if (fieldNumber === 5) {
        const name = readStringField(buf, len.pos, next, 8);
        if (name) initializers.add(name);
      } else if (fieldNumber === 11) {
        const name = readStringField(buf, len.pos, next, 1);
        if (name) rawInputs.push(name);
      } else if (fieldNumber === 12) {
        const name = readStringField(buf, len.pos, next, 1);
        if (name) outputs.push(name);
      }

      pos = next;
    } else {
      pos = skipField(buf, pos, graphEnd, wireType);
    }
  }

  const inputs = rawInputs.filter((name) => !initializers.has(name));
  return {
    inputs,
    outputs,
    opCounts: { ...opCounts },
  };
}

export const DEFAULT_GLYPH_CORE_SIGNATURE = {
  requiredInputs: ["image", "widths"],
  minFp32ConvOps: 1,
};

export const DEFAULT_GLYPH_PLUS_SIGNATURE = {
  requiredInputs: ["image", "widths"],
  minFp32ConvOps: 1,
};

export const DEFAULT_DET_SIGNATURE = {
  requiredInputs: ["x"],
  minFp32ConvOps: 1,
};

/**
 * Validates an ONNX model's graph signature against required inputs and
 * minimum FP32 Conv operator count. Throws a descriptive Error on violation.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} modelBytes
 * @param {{ requiredInputs?: string[], minFp32ConvOps?: number }} [requirements]
 * @param {string} [assetName]
 * @returns {{ inputs: string[], outputs: string[], opCounts: Record<string, number> }}
 */
export function assertOnnxGraphSignature(
  modelBytes,
  requirements = DEFAULT_GLYPH_CORE_SIGNATURE,
  assetName = "glyph-core.int8.onnx"
) {
  const signature = inspectOnnxGraphSignature(modelBytes);
  const requiredInputs = requirements.requiredInputs ?? DEFAULT_GLYPH_CORE_SIGNATURE.requiredInputs;
  const minFp32ConvOps = requirements.minFp32ConvOps ?? DEFAULT_GLYPH_CORE_SIGNATURE.minFp32ConvOps;

  const missingInputs = requiredInputs.filter((name) => !signature.inputs.includes(name));
  const convOps = signature.opCounts.Conv ?? 0;
  const convIntOps = signature.opCounts.ConvInteger ?? 0;

  const failures = [];
  if (missingInputs.length > 0) {
    failures.push(
      `missing required graph input(s) [${missingInputs.join(", ")}] (found [${signature.inputs.join(", ")}])`
    );
  }
  if (convOps < minFp32ConvOps) {
    failures.push(
      `expected at least ${minFp32ConvOps} FP32 Conv op(s) for sensitive layers, found Conv=${convOps} (ConvInteger=${convIntOps})`
    );
  }

  if (failures.length > 0) {
    throw new Error(`ONNX graph-signature check failed for ${assetName}: ${failures.join("; ")}.`);
  }

  return signature;
}
