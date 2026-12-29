import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { cutOff, LIMITS, objectInLight, outlineScale, patternLeft, shapeVerdict, wrongPart, zoneColour } from "@/server/ai/verify-render";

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

describe("colour of a frame and of a lamp's foot", () => {
  const paint = (colour: (x: number, y: number) => [number, number, number]) => { const b = Buffer.alloc(W * H * 3); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b.set(colour(x, y), (y * W + x) * 3); return b; };
  const beige: [number, number, number] = [190, 175, 140], brown: [number, number, number] = [95, 60, 42], glass: [number, number, number] = [150, 140, 115], sky: [number, number, number] = [205, 215, 220];
  const mirror = (frame: [number, number, number], inside: [number, number, number]) => paint((x, y) => (x < 14 || y < 14 || x >= W - 14 || y >= H - 14 ? frame : inside));
  const rim = (b: Buffer) => Math.hypot(...zoneColour(mirror(beige, glass), b, () => true, rect, W, H, "rim")!);
  it("lets the glass reflect the room, but not the frame change", () => {
    expect(rim(mirror(beige, sky))).toBeLessThan(LIMITS.frameColour);
    expect(rim(mirror(brown, glass))).toBeGreaterThan(LIMITS.frameColour);
  });
  it("lets the shade light up, but not the foot change its tint", () => {
    const lamp = (shade: [number, number, number], foot: [number, number, number]) => paint((_, y) => (y < 60 ? shade : foot));
    const tint = (b: Buffer) => { const z = zoneColour(lamp([220, 215, 205], [175, 172, 168]), b, () => true, rect, W, H, "foot")!; return Math.hypot(z[1], z[2]); };
    expect(tint(lamp([255, 230, 170], [185, 178, 168]))).toBeLessThan(LIMITS.footTint);
    expect(tint(lamp([255, 230, 170], [180, 140, 95]))).toBeGreaterThan(LIMITS.footTint);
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

describe("a piece that is cut off", () => {
  // A 60 × 80 piece in the middle of a 160 × 120 picture, in front of a wall.
  const PW = 160, PH = 120, at = { x: 50, y: 20, w: 60, h: 80 };
  const pic = (colour: (x: number, y: number) => number) => { const b = Buffer.alloc(PW * PH * 3); for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) b.fill(colour(x, y), (y * PW + x) * 3, (y * PW + x) * 3 + 3); return b; };
  const on = (i: number) => { const x = i % PW, y = (i / PW) | 0; return x >= at.x && x < at.x + at.w && y >= at.y && y < at.y + at.h; };
  const wall = (x: number) => 190 + Math.round(x / 16);
  const missing = (piece: number, result: (x: number, y: number) => number) => cutOff(pic(wall), pic((x, y) => (on(y * PW + x) ? piece : wall(x))), pic(result), on, (i) => !on(i), at, PW, PH);
  it("a complete piece lacks nothing, also in another light", () => {
    expect(missing(60, (x, y) => (on(y * PW + x) ? 60 : wall(x)))).toBe(0);
    expect(missing(60, (x, y) => (on(y * PW + x) ? 50 : wall(x) * 0.85))).toBe(0);
  });
  it("finds a missing top and a missing foot", () => {
    expect(missing(60, (x, y) => (on(y * PW + x) && y >= at.y + 24 ? 60 : wall(x)))).toBeGreaterThan(LIMITS.cutOff);
    expect(missing(60, (x, y) => (on(y * PW + x) && y < at.y + 56 ? 60 : wall(x)))).toBeGreaterThan(LIMITS.cutOff);
  });
  it("a pale piece that got the colour of the wall still has its outline", () => {
    const rim = (x: number) => Math.abs(x - at.x) < 2 || Math.abs(x - at.x - at.w) < 2;
    expect(missing(245, (x, y) => (y >= at.y && y < at.y + at.h && rim(x) ? 160 : wall(x)))).toBeLessThan(LIMITS.cutOff);
    expect(missing(200, (x) => wall(x))).toBeNull(); // the piece itself looks like the wall
  });
});

describe("the surface pattern of a piece", () => {
  const W = 100, H = 100, r = { x: 20, y: 20, w: 60, h: 60 }, all = () => true;
  const paint = (f: (x: number, y: number) => number) => { const b = Buffer.alloc(W * H * 3); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b.fill(f(x, y), (y * W + x) * 3, (y * W + x) * 3 + 3); return b; };
  const speckled = paint((x, y) => ((x * 7 + y * 13) % 5 < 2 ? 170 : 70));
  it("notices a speckled lamp drawn smooth", () => {
    expect(patternLeft(speckled, paint(() => 90), all, r, W, H)!).toBeLessThan(LIMITS.patternLeft);
  });
  it("accepts the pattern when it is softer or darker, and does not judge plain pieces", () => {
    expect(patternLeft(speckled, paint((x, y) => ((x * 7 + y * 13) % 5 < 2 ? 120 : 65)), all, r, W, H)!).toBeGreaterThan(LIMITS.patternLeft);
    expect(patternLeft(paint(() => 200), paint(() => 90), all, r, W, H)).toBeNull();
  });
});

describe("shape seen from close up (values measured on real test pictures)", () => {
  it("refuses a piece of another shape and a lamp with another foot", () => {
    expect(shapeVerdict([0.61, 0.52, 0.44], 200)?.verdict).toBe("wrong_product");
    expect(shapeVerdict([0.91, 0.87, 0.73], 200)?.verdict).toBe("wrong_product");
    expect(shapeVerdict([0.55, 0.58, 0.6], 16)?.verdict).toBe("wrong_product");
  });
  it("accepts right pieces, also a pot whose opening is seen from above", () => {
    expect(shapeVerdict([0.9, 0.93, 0.88], 200)).toBeNull();
    expect(shapeVerdict([0.71, 0.8, 0.78], 120)).toBeNull();
    expect(shapeVerdict([1, 0.92, 0.86], 120)).toBeNull(); // the upper third is hidden
  });
  it("does not call a very small piece right when it cannot be seen well enough", () => expect(shapeVerdict([0.66, 0.8, 0.7], 30)?.verdict).toBe("uncertain"));
});
