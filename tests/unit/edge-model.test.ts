/** The 7 GB cut-out model is used only when that much memory is free; otherwise the lite one (no OOM kill). */
import { describe, expect, it } from "vitest";
import { chooseEdgeModel, FULL_MODEL_MIN_FREE } from "@/server/ai/cutout";

const both = () => true;
const GB = 1024 ** 3;
describe("edge model choice", () => {
  it("plenty of free memory → full", () => expect(chooseEdgeModel({ free: 20 * GB, has: both }).file).toBe("birefnet_full.onnx"));
  it("a busy 16 GB PC (≈8 GB free) → lite", () => expect(chooseEdgeModel({ free: 8 * GB, has: both }).file).toBe("birefnet_lite.onnx"));
  it("threshold is inclusive", () => expect(chooseEdgeModel({ free: FULL_MODEL_MIN_FREE, has: both }).file).toBe("birefnet_full.onnx"));
  it("offline older install with only the full model keeps working", () =>
    expect(chooseEdgeModel({ free: 4 * GB, has: (f) => f === "birefnet_full.onnx" }).file).toBe("birefnet_full.onnx"));
  it("low memory + lite missing + downloads allowed → fetch the lite one", () =>
    expect(chooseEdgeModel({ free: 4 * GB, has: (f) => f === "birefnet_full.onnx", canDownload: true }).file).toBe("birefnet_lite.onnx"));
  it("LOCAL_AI_QUALITY forces a model", () => {
    expect(chooseEdgeModel({ quality: "high", free: 1 * GB, has: both }).file).toBe("birefnet_full.onnx");
    expect(chooseEdgeModel({ quality: "balanced", free: 64 * GB, has: both }).file).toBe("birefnet_lite.onnx");
  });
});
