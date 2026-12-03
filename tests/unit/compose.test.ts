import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { composeRoom, reapplyProducts, visibleDims } from "@/server/ai/compose";
import { keepMainObject } from "@/server/ai/cutout";

const solid = (w: number, h: number, r: number, g: number, b: number, alpha = 255) =>
  sharp({ create: { width: w, height: h, channels: 4, background: { r, g, b, alpha: alpha / 255 } } }).png().toBuffer();

describe("visibleDims", () => {
  it("uses the longest of W/L/D as visible width and H as height", () => {
    expect(visibleDims("Size: W 80cm L 100cm")).toEqual({ widthCm: 100, heightCm: null });
    expect(visibleDims("D 30cm H 55cm")).toEqual({ widthCm: 30, heightCm: 55 });
    expect(visibleDims("all set")).toEqual({ widthCm: null, heightCm: null });
  });
});

describe("keepMainObject", () => {
  it("removes small stray regions and keeps the main object", () => {
    const size = 256;
    const mask = Buffer.alloc(size * size);
    for (let y = 60; y < 200; y++) for (let x = 60; x < 200; x++) mask[y * size + x] = 255; // product
    for (let y = 5; y < 25; y++) for (let x = 5; x < 25; x++) mask[y * size + x] = 255; // stray object
    keepMainObject(mask, size);
    expect(mask[100 * size + 100]).toBe(255);
    expect(mask[10 * size + 10]).toBe(0);
  });
});

describe("composeRoom", () => {
  it("places real product cut-outs into the room and keeps them exact after blending", async () => {
    const room = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#e8e2d8" } })
      .composite([{ input: await solid(800, 220, 160, 120, 80), top: 380, left: 0 }])
      .jpeg()
      .toBuffer();
    const table = await solid(200, 80, 20, 120, 200);
    const lamp = await solid(40, 200, 220, 30, 30);
    const out = await composeRoom(
      room,
      [
        { role: "coffee_table", cutout: table, cutW: 200, cutH: 80, widthCm: 100, heightCm: null, quantity: 1 },
        { role: "floor_lamp", cutout: lamp, cutW: 40, cutH: 200, widthCm: null, heightCm: 160, quantity: 1 },
      ],
      { width: 800, height: 600 },
    );
    expect(out.placed).toBe(2);
    expect(out.floorY).toBeGreaterThan(330);
    expect(out.floorY).toBeLessThan(420);
    // The product layer contains the coffee table's exact colour somewhere near the centre-front.
    const { data, info } = await sharp(out.productLayer).raw().toBuffer({ resolveWithObject: true });
    let blue = 0;
    for (let i = 0; i < info.width * info.height; i++) if (data[i * 4 + 3]! > 250 && data[i * 4]! === 20 && data[i * 4 + 2]! === 200) blue++;
    expect(blue).toBeGreaterThan(1000);
    // A blended image that stayed aligned gets the exact product pixels back.
    const blended = await sharp(out.image).modulate({ brightness: 1.05 }).jpeg().toBuffer();
    const merged = await reapplyProducts(blended, out.image, out.productLayer, { width: 800, height: 600 });
    expect(merged.exactProducts).toBe(true);
  });
});
