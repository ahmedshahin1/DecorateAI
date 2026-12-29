import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { LIMITS, objectInLight, outlineScale, wrongPart } from "@/server/ai/verify-render";

// A 100×100 picture of a product: a top (upper third), a dark body, and a lighter strip on its left side.
const W = 100, H = 100, rect = { x: 0, y: 0, w: W, h: H };
const draw = (colour: (x: number, y: number) => number) => {
  const b = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b.fill(colour(x, y), (y * W + x) * 3, (y * W + x) * 3 + 3);
  return b;
};
const product = (x: number, y: number) => (x < 20 ? 170 : y < 33 ? 45 : 30);
const share = (result: (x: number, y: number) => number) => wrongPart(draw(product), draw(result), () => true, rect, W, H);

describe("one wrong part of a product", () => {
  it("accepts the same product, a brighter photo, a small shift and the mirrored product", () => {
    expect(share(product)).toBe(0);
    expect(share((x, y) => product(x, y) + 25)).toBeLessThan(0.03);
    expect(share((x, y) => product(Math.max(0, x - 4), y))).toBeLessThan(0.03);
    expect(share((x, y) => product(W - 1 - x, y))).toBeLessThan(0.03);
  });
  it("finds a white top on a black table, which the median colour does not show", () => {
    expect(share((x, y) => (y < 33 ? 245 : product(x, y)))).toBeGreaterThan(LIMITS.partShare);
  });
  it("accepts a lamp that is switched on, and finds a white foot drawn black", () => {
    const lamp = (x: number, y: number) => (y < 33 ? 190 : 215); // shade above, white foot below
    const lampShare = (result: (x: number, y: number) => number) => wrongPart(draw(lamp), draw(result), () => true, rect, W, H, true);
    expect(lampShare((x, y) => (y < 33 ? 255 : 200))).toBe(0);
    expect(lampShare((x, y) => lamp(x, y) - 30)).toBe(0); // a darker room
    expect(lampShare((x, y) => (y < 33 ? 230 : 25))).toBeGreaterThan(LIMITS.partShare);
  });
  it("does not judge a product that is almost completely hidden", () => {
    expect(wrongPart(draw(product), draw(() => 245), (i) => i % W < 2 && i < W * 20, rect, W, H)).toBe(0);
  });
});

describe("width of a hanging lamp in front of a window frame", () => {
  const box = (x: number, y: number, w: number, h: number, fill: string) => ({ input: { create: { width: w, height: h, channels: 4 as const, background: fill } }, left: x, top: y });
  const room = (shift: number, ...over: ReturnType<typeof box>[]) => sharp({ create: { width: 600, height: 400, channels: 3, background: "#e6e4e0" } })
    .composite([box(300 + shift, 60, 200, 14, "#7b745c"), box(300 + shift, 60, 14, 300, "#7b745c"), box(314 + shift, 74, 186, 286, "#cfe2f7"), ...over]).png().toBuffer();
  const rect = { x: 280, y: 100, w: 40, h: 40 };
  const measure = async (w: number, shift: number) => outlineScale(await room(0), await room(0, box(280, 100, 40, 40, "#4a3420")), await room(shift, box(300 - w / 2, 100, w, w, "#4a3420")), rect, 600, 400,
    { input: await sharp({ create: { width: 40, height: 40, channels: 4, background: "#4a3420" } }).png().toBuffer(), left: 280, top: 100 });
  it("does not count a frame that moved by a pixel as part of the lamp", async () => {
    expect((await measure(40, 1))!.scale).toBeCloseTo(1, 0.8);
    expect((await measure(48, 1))!.scale).toBeLessThan(LIMITS.tooBig);
  });
  it("still finds a lamp that is drawn far too large", async () => {
    expect((await measure(70, 1))!.scale).toBeGreaterThan(LIMITS.tooBig);
  });
});

describe("a small object inside a patch of light", () => {
  const g = { cols: 12, rows: 12 }, side = 12 * 12, all = Array.from({ length: 144 }, (_, i) => i);
  const wall = (colour: (x: number, y: number) => [number, number, number]) => {
    const b = Buffer.alloc(side * side * 3);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) b.set(colour(x, y), (y * side + x) * 3);
    return b;
  };
  const glow = (x: number, y: number) => 215 + 30 * Math.exp(-((x - 72) ** 2 + (y - 72) ** 2) / 1500);
  const plain = wall(() => [215, 213, 208]);
  it("finds a lamp nobody asked for in its own glow", () => {
    const hit = objectInLight(plain, wall((x, y) => (x > 56 && x < 90 && y > 62 && y < 84 ? [190, 160, 130] : [glow(x, y), glow(x, y) - 3, glow(x, y) - 14])), all, g);
    expect(hit.length).toBeGreaterThanOrEqual(LIMITS.newEdgePatches);
  });
  it("accepts plain light, a soft shadow, and edges that the room had before", () => {
    expect(objectInLight(plain, wall((x, y) => [glow(x, y), glow(x, y) - 3, glow(x, y) - 20]), all, g)).toEqual([]);
    expect(objectInLight(plain, wall((x, y) => { const v = 215 - 90 * Math.exp(-((x - 72) ** 2 + (y - 72) ** 2) / 900); return [v, v, v - 5]; }), all, g)).toEqual([]);
    const boards = (dim: number) => wall((x) => (Math.floor(x / 14) % 2 ? [170 * dim, 120 * dim, 80 * dim] : [120 * dim, 80 * dim, 50 * dim]));
    expect(objectInLight(boards(1), boards(0.8), all, g)).toEqual([]);
  });
});
