import { describe, expect, it, vi } from "vitest";
import * as ort from "onnxruntime-web/wasm";
import { detectBoxes, infer, inferBatch } from "../ocr.worker";
import { makeGroups } from "../recognition";

describe("ONNX tensor disposal in ocr.worker", () => {
  it("detectBoxes disposes input and output tensors on success and when session.run throws", async () => {
    const W = 64;
    const H = 64;
    const rgba = new Uint8ClampedArray(W * H * 4).fill(250);

    const outputDispose = vi.fn();
    let capturedInput: ort.Tensor | null = null;
    const inputDisposeSpy = vi.spyOn(ort.Tensor.prototype, "dispose");

    const mockSession = {
      inputNames: ["x"],
      outputNames: ["y"],
      run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
        capturedInput = feeds.x;
        return {
          y: {
            dims: [1, 1, 640, 640],
            data: new Float32Array(640 * 640),
            dispose: outputDispose,
          } as unknown as ort.Tensor,
        };
      }),
    } as unknown as ort.InferenceSession;

    const boxes = await detectBoxes(mockSession, rgba, W, H);
    expect(boxes).toEqual([]);
    expect(capturedInput).not.toBeNull();
    expect(inputDisposeSpy).toHaveBeenCalledTimes(1);
    expect(outputDispose).toHaveBeenCalledTimes(1);

    inputDisposeSpy.mockClear();
    const failingSession = {
      inputNames: ["x"],
      outputNames: ["y"],
      run: vi.fn(async () => {
        throw new Error("WASM OOM");
      }),
    } as unknown as ort.InferenceSession;

    await expect(detectBoxes(failingSession, rgba, W, H)).rejects.toThrow("WASM OOM");
    expect(inputDisposeSpy).toHaveBeenCalledTimes(1);

    inputDisposeSpy.mockRestore();
  });

  it("infer disposes input and output tensors on success and when session.run throws", async () => {
    const chars = "abc";
    const groups = makeGroups(chars);
    const H = 64;
    const W = 32;
    const inp = new Float32Array(H * W).fill(1);
    const T = 4;
    const K = chars.length + 1;

    const outputDispose = vi.fn();
    const inputDisposeSpy = vi.spyOn(ort.Tensor.prototype, "dispose");

    const mockSession = {
      inputNames: ["input"],
      outputNames: ["logits"],
      run: vi.fn(async () => ({
        logits: {
          dims: [1, T, K],
          data: new Float32Array(T * K),
          dispose: outputDispose,
        } as unknown as ort.Tensor,
      })),
    } as unknown as ort.InferenceSession;

    const model = {
      session: mockSession,
      chars,
      groups,
      geo: { height: H, wstretch: 1, wmax: 896 },
    };

    const res = await infer(model, inp, W, false);
    expect(typeof res.text).toBe("string");
    expect(inputDisposeSpy).toHaveBeenCalledTimes(1);
    expect(outputDispose).toHaveBeenCalledTimes(1);

    inputDisposeSpy.mockClear();
    const failingModel = {
      ...model,
      session: {
        inputNames: ["input"],
        outputNames: ["logits"],
        run: vi.fn(async () => {
          throw new Error("inference failed");
        }),
      } as unknown as ort.InferenceSession,
    };

    await expect(infer(failingModel, inp, W, false)).rejects.toThrow("inference failed");
    expect(inputDisposeSpy).toHaveBeenCalledTimes(1);

    inputDisposeSpy.mockRestore();
  });

  it("infer and inferBatch dispose both image and widths tensors on success and when session.run throws", async () => {
    const chars = "abc";
    const groups = makeGroups(chars);
    const H = 64;
    const K = chars.length + 1;
    const disposeSpy = vi.spyOn(ort.Tensor.prototype, "dispose");

    const outputDispose = vi.fn();
    const dualSession = {
      inputNames: ["image", "widths"],
      outputNames: ["logits"],
      run: vi.fn(async (feeds: Record<string, ort.Tensor>) => {
        const [B, , , bucketW] = feeds.image.dims;
        const T = Math.ceil(bucketW / 4);
        return {
          logits: {
            dims: [B, T, K],
            data: new Float32Array(B * T * K),
            dispose: outputDispose,
          } as unknown as ort.Tensor,
        };
      }),
    } as unknown as ort.InferenceSession;

    const model = {
      session: dualSession,
      chars,
      groups,
      geo: { height: H, wstretch: 1, wmax: 896 },
    };

    // Dual-input infer success: image + widths = 2 input tensors disposed
    await infer(model, new Float32Array(H * 32).fill(1), 32, false);
    expect(disposeSpy).toHaveBeenCalledTimes(2);
    expect(outputDispose).toHaveBeenCalledTimes(1);

    // Dual-input inferBatch success: image + widths = 2 input tensors disposed
    disposeSpy.mockClear();
    outputDispose.mockClear();
    await inferBatch(
      model,
      [
        { data: new Float32Array(H * 32).fill(1), outW: 32, relaxOrtho: false },
        { data: new Float32Array(H * 40).fill(1), outW: 40, relaxOrtho: false },
      ],
      40
    );
    expect(disposeSpy).toHaveBeenCalledTimes(2);
    expect(outputDispose).toHaveBeenCalledTimes(1);

    // Dual-input inferBatch failure: both image and widths still disposed
    disposeSpy.mockClear();
    const failingDualModel = {
      ...model,
      session: {
        inputNames: ["image", "widths"],
        outputNames: ["logits"],
        run: vi.fn(async () => {
          throw new Error("batch WASM OOM");
        }),
      } as unknown as ort.InferenceSession,
    };
    await expect(
      inferBatch(
        failingDualModel,
        [{ data: new Float32Array(H * 32).fill(1), outW: 32, relaxOrtho: false }],
        32
      )
    ).rejects.toThrow("batch WASM OOM");
    expect(disposeSpy).toHaveBeenCalledTimes(2);

    disposeSpy.mockRestore();
  });
});
