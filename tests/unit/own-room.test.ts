import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ownRoom } from "@/server/ai/own-room";
import type { VerifyInstance } from "@/server/ai/verify-render";

const W = 400, H = 300, rect = { x: 180, y: 160, w: 50, h: 60 };
type Px = [number, number, number];
const box = (x: number, y: number, a: number, b: number, w: number, h: number) => x >= a && x < a + w && y >= b && y < b + h;
const picture = (colour: (x: number, y: number) => Px) => {
  const b = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b.set(colour(x, y), (y * W + x) * 3);
  return sharp(b, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
};
const pixel = async (b: Buffer, x: number, y: number) => { const d = await sharp(b).removeAlpha().raw().toBuffer(); return [...d.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)] as Px; };
const off = (a: Px, b: Px) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
// A room with a wall, a floor, a dark TV panel close to the product and a plant far away.
const room = (x: number, y: number): Px => (box(x, y, 60, 60, 24, 60) ? [40, 120, 50] : box(x, y, 120, 150, 40, 70) ? [30, 30, 34] : y < 200 ? [210, 200, 185] : [150, 110, 80]);
const pot: Px = [70, 90, 160];
const piece = async (role = "planter") => [{ key: "a", index: 0, name: "Pot", role, rect, layer: { input: await sharp({ create: { width: 50, height: 60, channels: 4, background: "#465aa0" } }).png().toBuffer(), left: 180, top: 160 } }] as VerifyInstance[];

describe("the client's own room around the products", () => {
  it("keeps the product and its shadow, gives back what vanished or changed, drops what was invented", async () => {
    const drawn = await picture((x, y) =>
      box(x, y, 178, 158, 54, 64) ? pot // a little larger than planned
        : box(x, y, 232, 210, 14, 12) ? [70, 52, 40] // contact shadow, joined to the pot
          : box(x, y, 60, 60, 24, 60) ? [210, 200, 185] // the plant is gone
            : box(x, y, 120, 150, 40, 70) ? [235, 240, 250] // the TV became a window
              : box(x, y, 320, 60, 30, 30) ? [20, 20, 20] // an invented lamp
                : room(x, y));
    const out = await ownRoom(drawn, await picture(room), await piece(), W, H);
    for (const [x, y] of [[205, 190], [182, 162], [228, 215]] as const) expect(off(await pixel(out, x, y), pot)).toBeLessThanOrEqual(8);
    expect((await pixel(out, 238, 216))[0]).toBeLessThan(110); // floor 150
    expect(off(await pixel(out, 72, 90), room(72, 90))).toBeLessThanOrEqual(6);
    for (const [x, y] of [[125, 180], [140, 180], [156, 180]] as const) expect(off(await pixel(out, x, y), room(x, y))).toBeLessThanOrEqual(12);
    expect(off(await pixel(out, 335, 75), room(335, 75))).toBeLessThanOrEqual(6);
  });
  it("broad new light on a wall stays, softly", async () => {
    const glow = (x: number, y: number) => 1 + 0.18 * Math.exp(-((x - 300) ** 2 + (y - 90) ** 2) / 3000);
    const drawn = await picture((x, y) => room(x, y).map((v) => Math.min(255, Math.round(v * glow(x, y)))) as Px);
    const out = await ownRoom(drawn, await picture(room), await piece(), W, H);
    expect((await pixel(out, 300, 90))[0]).toBeGreaterThan(room(300, 90)[0] + 12);
    expect(off(await pixel(out, 20, 280), room(20, 280))).toBeLessThanOrEqual(3);
  });
  it("a hanging lamp keeps its cord up to the ceiling", async () => {
    const drawn = await picture((x, y) => (box(x, y, 180, 160, 50, 60) ? pot : box(x, y, 204, 0, 3, 160) ? [20, 20, 20] : room(x, y)));
    const out = await ownRoom(drawn, await picture(room), await piece("pendant_light"), W, H);
    for (const y of [5, 60, 120, 155]) expect((await pixel(out, 205, y))[0]).toBeLessThan(60);
  });
  it("a product drawn much too large stays in one piece, so that the check sees its real size", async () => {
    const drawn = await picture((x, y) => (box(x, y, 168, 116, 76, 106) ? pot : room(x, y)));
    const out = await ownRoom(drawn, await picture(room), await piece(), W, H);
    for (const [x, y] of [[172, 120], [240, 120], [205, 130], [240, 218]] as const) expect(off(await pixel(out, x, y), pot)).toBeLessThanOrEqual(8);
  });
  it("of an invented object at the edge of a product's surroundings not even half stays behind", async () => {
    const drawn = await picture((x, y) => (box(x, y, 180, 160, 50, 60) ? pot : box(x, y, 238, 170, 26, 50) ? [235, 225, 205] : room(x, y)));
    const out = await ownRoom(drawn, await picture(room), await piece(), W, H);
    for (const [x, y] of [[242, 205], [250, 210], [260, 190]] as const) expect(off(await pixel(out, x, y), room(x, y))).toBeLessThanOrEqual(12);
    expect(off(await pixel(out, 226, 190), pot)).toBeLessThanOrEqual(8);
  });
});
