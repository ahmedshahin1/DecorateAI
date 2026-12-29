import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { applyLocalEdit, localEdit, onSheet, tilesFor, withoutExtras, withoutRemains } from "@/server/ai/guided-render";
import type { RenderVerification, VerifyInstance } from "@/server/ai/verify-render";

const W = 400, H = 300;
type Px = [number, number, number];
const picture = (at: (x: number, y: number) => Px) => {
  const b = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = at(x, y); for (let c = 0; c < 3; c++) b[(y * W + x) * 3 + c] = p[c]!; }
  return sharp(b, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
};
const wall = (x: number): Px => { const v = 170 + Math.round(x / 10); return [v, v, v]; }; // light falls off along the wall
const box = (x: number, y: number, l: number, t: number, w: number, h: number) => x >= l && x < l + w && y >= t && y < t + h;
const pixel = async (b: Buffer, x: number, y: number) => { const { data, info } = await sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)] as Px; };
const off = (a: Px, b: Px) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

const lamp = { x: 180, y: 120, w: 40, h: 30 };
const room = await picture((x) => wall(x));
const red: Px = [190, 60, 40];
/** The model's answer covers the crop only, scaled to the full size. */
const answerOf = (full: Buffer, crop: { x: number; y: number; w: number; h: number }) => sharp(full).extract({ left: crop.x, top: crop.y, width: crop.w, height: crop.h }).resize(W, H, { fit: "fill" }).png().toBuffer();

describe("putting a correction back into the picture", () => {
  it("keeps the client's wall, although the model changed its light", async () => {
    const e = await localEdit(room, room, [{ rect: lamp, grow: 0.3 }], W, H, null, room);
    const full = await picture((x, y) => (box(x, y, lamp.x, lamp.y, lamp.w, lamp.h) ? red : (wall(x).map((v, c) => v + (x < 200 ? 3 : -3) + (c === 2 ? 2 : 0)) as Px)));
    const out = await applyLocalEdit(room, await answerOf(full, e.tiles[0]!.crop), e, W, H);
    expect(off(await pixel(out, 200, 135), red)).toBeLessThan(12); // the piece is there
    for (const x of [172, 228]) expect(off(await pixel(out, x, 135), wall(x))).toBeLessThanOrEqual(3);
  });

  it("in an orange room the wall gets the colour of the photo, a white and navy piece keeps its own", async () => {
    const orange = await picture(() => [214, 120, 24]), white: Px = [226, 224, 220], navy: Px = [40, 52, 88];
    const striped = (x: number, y: number): Px => ((y - lamp.y) % 10 < 5 ? white : navy);
    const plan = await picture((x, y) => (box(x, y, lamp.x, lamp.y, lamp.w, lamp.h) ? striped(x, y) : [214, 120, 24]));
    const solid = Buffer.alloc(W * H); for (let y = lamp.y; y < lamp.y + lamp.h; y++) solid.fill(255, y * W + lamp.x, y * W + lamp.x + lamp.w);
    const e = await localEdit(orange, plan, [{ rect: lamp, grow: 0.3 }], W, H, null, orange, solid);
    // The model painted the wall paler and yellower, the piece right and a little wider.
    const full = await picture((x, y) => (box(x, y, lamp.x - 3, lamp.y, lamp.w + 6, lamp.h) ? striped(x, y) : [216, 140, 62]));
    const out = await applyLocalEdit(orange, await answerOf(full, e.tiles[0]!.crop), e, W, H);
    const pale = await pixel(out, 200, 132), dark = await pixel(out, 200, 137); // the light may follow the room, the tint may not
    expect(Math.max(...pale) - Math.min(...pale)).toBeLessThan(20); // was 100: cream instead of white
    expect(pale[0]).toBeGreaterThan(165);
    expect(dark[2] - dark[0]).toBeGreaterThan(25); // still blue, not olive
    expect(off(await pixel(out, 171, 135), [214, 120, 24])).toBeLessThanOrEqual(10);
  });

  it("a hanging lamp: the thin pale cord stays, a shadow in the air below it goes", async () => {
    const e = await localEdit(room, room, [{ rect: lamp, grow: 0.8, hanging: true }], W, H, null, room);
    const full = await picture((x, y) => box(x, y, lamp.x, lamp.y, lamp.w, lamp.h) ? red : x >= 199 && x <= 200 && y < lamp.y ? [205, 205, 200] : box(x, y, 184, 158, 32, 10) ? [90, 90, 90] : wall(x));
    const out = await applyLocalEdit(room, await answerOf(full, e.tiles[0]!.crop), e, W, H);
    expect((await pixel(out, 200, 60))[0]).toBeGreaterThan(wall(200)[0] + 6);
    expect(off(await pixel(out, 200, 162), wall(200))).toBeLessThan(10);
    expect(off(await pixel(out, 200, 135), red)).toBeLessThan(12);
  });

  it("a hanging lamp's shadow on the wall beside it ends softly, not in a straight line; the lamp keeps its shaded side", async () => {
    const solid = Buffer.alloc(W * H); for (let y = lamp.y; y < lamp.y + lamp.h; y++) solid.fill(255, y * W + lamp.x, y * W + lamp.x + lamp.w);
    const e = { ...(await localEdit(room, room, [{ rect: lamp, grow: 0.8, hanging: true }], W, H, null, room, solid)), plan: undefined }, a = e.areas[0]!;
    const shaded: Px = [165, 165, 165], shadow: Px = [120, 120, 120];
    const full = await picture((x, y) => (box(x, y, lamp.x, lamp.y, lamp.w, lamp.h) ? (x >= lamp.x + lamp.w - 10 ? shaded : [235, 235, 235]) : box(x, y, lamp.x + lamp.w, lamp.y, 200, 60) ? shadow : wall(x)));
    const out = await applyLocalEdit(room, await answerOf(full, e.tiles[0]!.crop), e, W, H);
    const right: number[] = []; for (let x = lamp.x + lamp.w + 4; x < a.x + a.w + 6; x++) right.push((await pixel(out, x, lamp.y + 12))[0]);
    expect(right[0]).toBeLessThan(150); // the shadow is there
    for (let k = 1; k < right.length; k++) expect(Math.abs(right[k]! - right[k - 1]!)).toBeLessThan(16);
    // The whole answer is lifted by a tenth to the light of the room (165 → 182); the shaded side is not mixed with the wall (192) or eaten.
    for (const x of [8, 6, 4, 3]) expect(Math.abs((await pixel(out, lamp.x + lamp.w - x, lamp.y + 25))[0] - 182)).toBeLessThan(5);
  });

  it("a wall light gets no cord, also when the model draws one", async () => {
    const e = await localEdit(room, room, [{ rect: lamp, grow: 0.8, onWall: true }], W, H, null, room);
    const full = await picture((x, y) => (box(x, y, lamp.x, lamp.y, lamp.w, lamp.h) ? red : x >= 199 && x <= 200 && y < lamp.y ? [120, 120, 120] : wall(x)));
    const out = await applyLocalEdit(room, await answerOf(full, e.tiles[0]!.crop), e, W, H);
    expect(off(await pixel(out, 200, e.areas[0]!.y + 12), wall(200))).toBeLessThan(12);
    expect(off(await pixel(out, 200, 135), red)).toBeLessThan(12);
  });

  it("an object nobody asked for is replaced by the client's room, unless it touches a piece", async () => {
    const image = await picture((x, y) => (box(x, y, 60, 60, 30, 30) ? [20, 20, 20] : wall(x)));
    const v = { extras: [{ rect: { x: 60, y: 60, w: 30, h: 30 } }] } as unknown as RenderVerification;
    const at = (rect: typeof lamp) => [{ key: "a", index: 0, role: "pendant_light", rect }] as unknown as VerifyInstance[];
    const out = await withoutExtras(image, room, v, at(lamp), W, H);
    expect(off(await pixel(out!, 75, 75), wall(75))).toBeLessThanOrEqual(4);
    expect(await withoutExtras(image, room, v, at({ x: 80, y: 60, w: 40, h: 40 }), W, H)).toBeNull();
    const beside = await withoutExtras(image, room, v, at({ x: 94, y: 60, w: 40, h: 40 }), W, H); // only the margin meets the piece
    for (const x of [62, 75, 88]) expect(off(await pixel(beside!, x, 75), wall(x))).toBeLessThanOrEqual(4);
  });

  it("a removed object takes its shadow and its wall-coloured middle with it", async () => {
    const spot = { x: 60, y: 60, w: 40, h: 40 }; // dark rim, the middle has the colour of the wall, a shadow runs out below
    const image = await picture((x, y) => box(x, y, 60, 60, 40, 40) ? (box(x, y, 70, 70, 20, 20) ? (wall(x).map((v) => v + 9) as Px) : [30, 30, 30]) : box(x, y, 66, 100, 28, 12) ? [120, 118, 115] : wall(x));
    const v = { extras: [{ rect: spot }] } as unknown as RenderVerification;
    const out = await withoutExtras(image, room, v, [], W, H);
    for (const [x, y] of [[80, 80], [62, 80], [80, 105], [80, 110]] as const) expect(off(await pixel(out!, x, y), wall(x))).toBeLessThanOrEqual(5);
  });

  it("no patch of light stays on the wall where an object was removed above a sunny floor", async () => {
    const day = await picture((x, y) => (y < 190 ? [225, 219, 210] : [176, 122, 76])); // the model drew the wall a little darker and the floor in warm light
    const now = (x: number, y: number): Px => (y < 190 ? [Math.round(212 - x / 60), Math.round(211 - x / 60), Math.round(204 - x / 60)] : [228, 160, 88]);
    const extra = { x: 170, y: 60, w: 60, h: 120 }, image = await picture((x, y) => (box(x, y, 170, 60, 60, 120) ? [250, 236, 200] : now(x, y)));
    const out = await withoutExtras(image, day, { extras: [{ rect: extra }] } as unknown as RenderVerification, [], W, H);
    for (const [x, y] of [[175, 70], [200, 115], [225, 150], [200, 172], [164, 115], [200, 184], [236, 150]] as const) expect(off(await pixel(out!, x, y), now(x, y))).toBeLessThanOrEqual(3);
    expect(off(await pixel(out!, 200, 230), now(200, 230))).toBeLessThanOrEqual(2);
  });

  it("a lamp that is still missing after the corrections leaves no ghost and no cord; other pieces stay", async () => {
    const pot = { x: 300, y: 200, w: 40, h: 50 };
    const image = await picture((x, y) => (box(x, y, 184, 118, 34, 30) ? [205, 204, 200] : box(x, y, 199, 0, 2, 118) ? [40, 40, 40] : box(x, y, 300, 200, 40, 50) ? red : wall(x)));
    const all = [{ key: "a", index: 0, role: "pendant_light", rect: lamp }, { key: "p", index: 0, role: "planter", rect: pot }] as unknown as VerifyInstance[];
    const v = (lampIs: string) => ({ instances: [{ key: "a", index: 0, verdict: lampIs, drawn: null }, { key: "p", index: 0, verdict: "ok", drawn: pot }], extras: [] }) as unknown as RenderVerification;
    const out = await withoutRemains(image, room, v("missing"), all, W, H);
    for (const [x, y] of [[200, 130], [186, 120], [200, 60], [200, 5]] as const) expect(off(await pixel(out!, x, y), wall(x))).toBeLessThanOrEqual(5);
    expect(off(await pixel(out!, 320, 225), red)).toBeLessThanOrEqual(3);
    expect(await withoutRemains(image, room, v("wrong_product"), all, W, H)).toBeNull();
  });

  it("changes far apart become two zoomed parts of one sheet, each put back in its own place", async () => {
    const a = { x: 20, y: 200, w: 30, h: 30 }, b = { x: 350, y: 40, w: 30, h: 30 }, blue: Px = [40, 60, 190];
    const e = await localEdit(room, room, [{ rect: a, grow: 0.3 }, { rect: b, grow: 0.3 }], W, H, null, room);
    expect(e.tiles).toHaveLength(2);
    expect(Math.min(...e.tiles.map((t) => t.at.w / t.crop.w))).toBeGreaterThan(1.5);
    const on = onSheet(e.tiles, [a, b].map((rect, index) => ({ key: "k", index, name: "k", role: "decor", rect }) as VerifyInstance)).map((i) => i.rect);
    const answer = await picture((x, y) => (box(x, y, on[0]!.x, on[0]!.y, on[0]!.w, on[0]!.h) ? red : box(x, y, on[1]!.x, on[1]!.y, on[1]!.w, on[1]!.h) ? blue : wall(200)));
    const out = await applyLocalEdit(room, answer, e, W, H);
    expect(off(await pixel(out, 35, 215), red)).toBeLessThan(25);
    expect(off(await pixel(out, 365, 55), blue)).toBeLessThan(25);
    expect(off(await pixel(out, 200, 150), wall(200))).toBeLessThanOrEqual(2);
  });
  it("one change, or changes close together, stay one part", () => {
    expect(tilesFor([{ x: 20, y: 200, w: 60, h: 60 }], W, H)).toHaveLength(1);
    expect(tilesFor([{ x: 20, y: 200, w: 60, h: 60 }, { x: 90, y: 200, w: 60, h: 60 }], W, H)).toHaveLength(1);
  });
});
