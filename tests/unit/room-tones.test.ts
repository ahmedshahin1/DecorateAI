import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { roomTones } from "@/server/ai/room-tones";

// A room with an ochre wall and a brown floor; the "answer" of the model is the same room cooler and brighter, with a white pot in it.
const W = 512, H = 384, pot = { x: 200, y: 200, w: 80, h: 100 };
const make = (f: (x: number, y: number) => [number, number, number]) => {
  const b = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b.set(f(x, y).map((v) => Math.max(0, Math.min(255, Math.round(v)))), (y * W + x) * 3);
  return sharp(b, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
};
const room = (x: number, y: number): [number, number, number] => { const s = 1 - x / 1400; return y < 240 ? [150 * s, 100 * s, 30 * s] : [95 * s, 55 * s, 40 * s]; };
const inPot = (x: number, y: number) => x >= pot.x && x < pot.x + pot.w && y >= pot.y && y < pot.y + pot.h;
const at = async (b: Buffer, x: number, y: number) => [...(await sharp(b).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer())];

describe("the client's room keeps its own colours", () => {
  it("undoes a colour cast over the whole picture and leaves a new shadow in", async () => {
    const shadow = (x: number, y: number) => (x > 290 && x < 340 && y > 270 && y < 300 ? 0.5 : 1);
    const answer = await make((x, y) => { const [r, g, b] = inPot(x, y) ? [225, 222, 215] : room(x, y), k = shadow(x, y); return [r * 0.85 * k + 8, g * 1.1 * k + 14, b * 1.1 * k + 22]; });
    const r = await roomTones(answer, await make(room), [pot], W, H);
    expect(r.before).toBeGreaterThan(8);
    expect(r.after).toBeLessThan(2.5);
    const wall = await at(r.image!, 60, 80), want = room(60, 80);
    wall.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThan(8));
    expect((await at(r.image!, 315, 285))[0]!).toBeLessThan((await at(r.image!, 100, 285))[0]! * 0.75);
  });
  it("changes nothing when the room already has its colours", async () => {
    const answer = await make((x, y) => (inPot(x, y) ? [225, 222, 215] : room(x, y)));
    expect((await roomTones(answer, await make(room), [pot], W, H)).image).toBeNull();
  });
});
