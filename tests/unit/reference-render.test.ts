import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { buildReferencePrompt, upperRoomChange, ROOM_CHANGE_MAX } from "@/server/ai/reference-render";
import { parseGradioResult, ProviderUnavailableError } from "@/server/ai/providers/free-image";

const dims = (w: number, h: number) => ({ widthCm: w, heightCm: h, depthCm: null, source: "variant" as const, approximate: false, issues: [] });

describe("reference render prompt", () => {
  it("names every product, its image number, size, quantity and the no-extras rules", () => {
    const p = buildReferencePrompt(
      [
        { key: "a", name: "Nero Side Table", role: "side_table", quantity: 1, dims: dims(55, 70), look: "black", where: "on the left", photoUrl: "x" },
        { key: "b", name: "Orvix Planter Pot", role: "planter", quantity: 2, dims: dims(50, 60), look: "", where: "on the right", photoUrl: "y" },
      ],
      { roomType: "living_room", keepExisting: false },
    );
    expect(p).toContain("ONE Nero Side Table (side table) from image 2 (55 cm wide, 70 cm tall; black)");
    expect(p).toContain("exactly 2 Orvix Planter Pot (planter) from image 3");
    expect(p).toContain("empty, no plant");
    expect(p).toContain("take only the side table from image 2");
    expect(p).toContain("Do not add any other furniture");
    expect(p).toContain("table tops stay completely empty");
    expect(p).not.toContain("already in image 1");
    expect(buildReferencePrompt([{ key: "a", name: "X", role: "pendant_light", quantity: 1, dims: dims(35, 17), look: "", where: "above", photoUrl: "x" }], { roomType: "bedroom", keepExisting: true }))
      .toContain("Keep every object already in image 1");
  });
});

describe("room preservation check", () => {
  const room = () => sharp({ create: { width: 320, height: 240, channels: 3, background: "#e8e4dc" } }).composite([{ input: { create: { width: 60, height: 50, channels: 3, background: "#8aa0b8" } }, left: 200, top: 20 }]).jpeg().toBuffer();
  it("accepts furniture added low in the photo", async () => {
    const r = await room();
    const furnished = await sharp(r).composite([{ input: { create: { width: 120, height: 80, channels: 3, background: "#202020" } }, left: 60, top: 150 }]).jpeg().toBuffer();
    expect(await upperRoomChange(r, furnished)).toBeLessThan(ROOM_CHANGE_MAX);
  });
  it("rejects a picture where the room is gone", async () => {
    const other = await sharp({ create: { width: 320, height: 240, channels: 3, background: "#d06040" } }).jpeg().toBuffer();
    expect(await upperRoomChange(await room(), other)).toBeGreaterThan(ROOM_CHANGE_MAX);
  });
});

describe("Gradio result parsing", () => {
  it("reads an image tuple and reports quota errors", () => {
    const ok = `data: {"msg":"process_starts"}\ndata: {"msg":"process_completed","success":true,"output":{"data":[{"path":"/tmp/a.png","url":"https://h/file=/tmp/a.png"},7]}}\n`;
    expect(parseGradioResult(ok, "t").url).toBe("https://h/file=/tmp/a.png");
    const quota = `data: {"msg":"process_completed","success":false,"output":{"error":"You have exceeded your free ZeroGPU quota"}}\n`;
    expect(() => parseGradioResult(quota, "t")).toThrow(ProviderUnavailableError);
    expect(() => parseGradioResult(quota, "t")).toThrow(/quota used up/);
  });
});

describe("prompt layout", () => {
  const items = [
    { key: "c", role: "coffee_table", mount: "floor" }, { key: "s", role: "side_table", mount: "floor" },
    { key: "l", role: "floor_lamp", mount: "floor" }, { key: "p", role: "planter", mount: "floor" }, { key: "h", role: "pendant_light", mount: "ceiling" },
  ];
  it("spreads the products like the approved PoC layout, each in its own spot", async () => {
    const { promptLayout } = await import("@/server/ai/reference-render");
    const m = promptLayout(items, 0);
    expect(m.get("c")).toBe("in the centre of the floor");
    expect(m.get("s")).toBe("beside the coffee table on its left");
    expect(m.get("h")).toBe("hanging from the ceiling above the coffee table");
    expect(m.get("l")).not.toBe(m.get("p"));
    expect(m.get("l")).toBe("in the back-left corner");
    expect(m.get("p")).toBe("in the back-right corner");
  });
  it("gives other versions a different arrangement", async () => {
    const { promptLayout } = await import("@/server/ai/reference-render");
    const a = promptLayout(items, 0), b = promptLayout(items, 1), c = promptLayout(items, 2);
    expect(b.get("s")).toBe("beside the coffee table on its right");
    expect(c.get("l")).not.toBe(a.get("l"));
  });
});
