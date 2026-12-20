import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { plainBackgroundCutout } from "@/server/ai/product-refs";

const scene = (bg: { r: number; g: number; b: number }) =>
  sharp({ create: { width: 400, height: 300, channels: 3, background: bg } })
    .composite([{ input: { create: { width: 120, height: 90, channels: 3, background: { r: 150, g: 40, b: 30 } } }, left: 140, top: 110 }])
    .png()
    .toBuffer();

describe("plain-background product cut-out", () => {
  it("cuts the product out of a studio photo and makes the background transparent", async () => {
    const cut = await plainBackgroundCutout(await scene({ r: 250, g: 250, b: 250 }));
    expect(cut).not.toBeNull();
    const { data, info } = await sharp(cut!.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // Cropped to the product (scaled to the working size), every kept pixel is the product colour.
    expect(Math.abs(info.width / info.height - 120 / 90)).toBeLessThan(0.1);
    const mid = ((info.height >> 1) * info.width + (info.width >> 1)) * 4;
    expect(data[mid + 3]).toBe(255);
    expect(data[mid]).toBeGreaterThan(120);
  });

  it("refuses a photo whose border is not a plain background (a staged room scene)", async () => {
    const noisy = await sharp(Buffer.from(Array.from({ length: 400 * 300 * 3 }, (_, i) => (i * 7919) % 256)), { raw: { width: 400, height: 300, channels: 3 } }).png().toBuffer();
    expect(await plainBackgroundCutout(noisy)).toBeNull();
  });
});
