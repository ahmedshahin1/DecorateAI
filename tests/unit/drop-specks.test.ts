import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { dropSpecks } from "@/server/ai/mesh-assets";

async function cutout(rects: [number, number, number, number][], W = 200, H = 120) {
  const px = Buffer.alloc(W * H * 4);
  for (const [x0, y0, w, h] of rects)
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) px.set([120, 110, 100, 255], (y * W + x) * 4);
  return sharp(px, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
}

describe("dropSpecks", () => {
  it("removes small detached specks and trims to the product", async () => {
    const r = await dropSpecks(await cutout([[50, 20, 120, 90], [2, 2, 4, 4], [10, 60, 3, 3]]));
    expect(r.removed).toBe(2);
    const m = await sharp(r.png).metadata();
    expect([m.width, m.height]).toEqual([120, 90]);
  });
  it("keeps separate parts that are not specks (a second leg, a set piece)", async () => {
    const r = await dropSpecks(await cutout([[10, 10, 60, 100], [120, 10, 60, 100]]));
    expect(r.removed).toBe(0);
  });
});
