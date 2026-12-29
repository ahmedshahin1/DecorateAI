import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { colourChange, fromLab, trueColours } from "@/server/ai/true-colours";
import { toLab, type RenderVerification, type VerifyInstance } from "@/server/ai/verify-render";

const W = 200, H = 160, rect = { x: 70, y: 40, w: 60, h: 60 };
type Px = [number, number, number];
const box = (x: number, y: number) => x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
const picture = (colour: (x: number, y: number) => Px) => {
  const b = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b.set(colour(x, y), (y * W + x) * 3);
  return sharp(b, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
};
const wall: Px = [220, 216, 210], terracotta: Px = [190, 128, 108], orange: Px = [205, 100, 50];
const pixel = async (b: Buffer, x: number, y: number) => { const d = await sharp(b).removeAlpha().raw().toBuffer(); return [...d.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)] as Px; };
const ab = (p: Px, q: Px) => { const a = toLab(...p), b = toLab(...q); return Math.hypot(a[1] - b[1], a[2] - b[2]); };
const lamp = async () => [{ key: "a", index: 0, name: "Lamp", role: "pendant_light", rect, layer: { input: await sharp({ create: { width: 60, height: 60, channels: 4, background: "#be806c" } }).png().toBuffer(), left: 70, top: 40 } }] as unknown as VerifyInstance[];
const checked = (verdict: string) => ({ instances: [{ key: "a", index: 0, name: "Lamp", verdict, likeProduct: 0.85, drawn: rect }] }) as unknown as RenderVerification;

describe("bringing a right piece to the colour of its photo", () => {
  it("Lab there and back", () => {
    for (const p of [terracotta, orange, wall, [20, 20, 22], [30, 90, 160]] as Px[]) fromLab(...toLab(...p)).forEach((v, i) => expect(Math.abs(v - p[i]!)).toBeLessThanOrEqual(1));
  });
  it("an orange lamp becomes terracotta again, the wall and its shading stay", async () => {
    const guide = await picture((x, y) => (box(x, y) ? terracotta : wall)), shade = (x: number) => 1 - Math.abs(x - 100) / 150;
    const drawn = await picture((x, y) => (box(x, y) ? (orange.map((v) => Math.round(v * shade(x))) as Px) : wall));
    const out = await trueColours(drawn, guide, await lamp(), checked("ok"), W, H);
    expect(out!.changed).toEqual(["Lamp"]);
    expect(ab(await pixel(drawn, 100, 70), terracotta)).toBeGreaterThan(20);
    expect(ab(await pixel(out!.image, 100, 70), terracotta)).toBeLessThan(8);
    expect((await pixel(out!.image, 76, 70))[0]).toBeLessThan((await pixel(out!.image, 100, 70))[0] - 10);
    expect(ab(await pixel(out!.image, 30, 70), wall)).toBeLessThan(3);
  });
  it("a champagne-coloured disc drawn pure white gets its tone back", async () => {
    const beige: Px = [190, 178, 166], white: Px = [236, 238, 243];
    const guide = await picture((x, y) => (box(x, y) ? beige : wall)), drawn = await picture((x, y) => (box(x, y) ? white : wall));
    const out = await trueColours(drawn, guide, await lamp(), checked("ok"), W, H);
    expect(ab(await pixel(drawn, 100, 70), beige)).toBeGreaterThan(8);
    expect(ab(await pixel(out!.image, 100, 70), beige)).toBeLessThan(3);
    expect(ab(await pixel(out!.image, 30, 70), wall)).toBeLessThan(3);
  });
  it("no halo: a pale wall around a white disc keeps its colour, also where the disc is drawn smaller than planned", async () => {
    const beige: Px = [190, 178, 166], white: Px = [250, 250, 252], pale: Px = [226, 226, 228], small = (x: number, y: number) => box(x, y) && x < rect.x + rect.w - 5;
    const guide = await picture((x, y) => (box(x, y) ? beige : pale)), drawn = await picture((x, y) => (small(x, y) ? white : pale));
    const out = await trueColours(drawn, guide, await lamp(), checked("ok"), W, H);
    expect(ab(await pixel(out!.image, 95, 70), beige)).toBeLessThan(3);
    for (const [x, y] of [[66, 70], [100, 36], [100, 104], [128, 70], [133, 70]] as const) expect(ab(await pixel(out!.image, x, y), pale)).toBeLessThan(2);
  });
  it("a white lamp drawn beside its planned outline does not recolour the orange wall around it", async () => {
    const ochre: Px = [205, 160, 100], white: Px = [205, 190, 175], lit: Px = [240, 228, 205], moved = (x: number, y: number) => box(x - 36, y) && y < 90;
    const guide = await picture((x, y) => (box(x, y) ? white : ochre)), drawn = await picture((x, y) => (moved(x, y) ? lit : ochre));
    const v = checked("ok"); v.instances[0]!.drawn = { x: 66, y: 36, w: 104, h: 70 };
    const out = (await trueColours(drawn, guide, await lamp(), v, W, H))?.image ?? drawn;
    for (const [x, y] of [[69, 60], [76, 60], [90, 60], [100, 96], [140, 98]] as const) expect(ab(await pixel(out, x, y), ochre)).toBeLessThan(4);
  });
  it("a grey foot under a right shade gets the colour of the photo; the shade stays", async () => {
    const shade: Px = [236, 214, 196], foot: Px = [200, 188, 178], grey: Px = [118, 122, 128], two = (below: Px) => picture((x, y) => (box(x, y) ? (y < 70 ? shade : below) : wall));
    const guide = await two(foot), drawn = await two(grey), table = (await lamp()).map((l) => ({ ...l, role: "table_lamp" }));
    const out = await trueColours(drawn, guide, table, checked("ok"), W, H);
    expect(ab(await pixel(out!.image, 100, 85), foot)).toBeLessThan(3);
    expect((await pixel(out!.image, 100, 85))[0]).toBeGreaterThan(grey[0] + 15);
    expect(ab(await pixel(out!.image, 100, 55), shade)).toBeLessThan(2);
  });
  it("a mirror: the frame gets the colour of the product photo, the glass keeps what it shows", async () => {
    const sand: Px = [200, 184, 146], pink: Px = [188, 160, 146], glass: Px = [150, 152, 156], inside = (x: number, y: number) => x >= rect.x + 12 && x < rect.x + rect.w - 12 && y >= rect.y + 12 && y < rect.y + rect.h - 12;
    const guide = await picture((x, y) => (inside(x, y) ? [170, 160, 140] : box(x, y) ? sand : wall)), drawn = await picture((x, y) => (inside(x, y) ? glass : box(x, y) ? pink : wall));
    const out = await trueColours(drawn, guide, (await lamp()).map((l) => ({ ...l, role: "mirror" })), checked("ok"), W, H);
    const mid = [rect.x + 5, rect.y + (rect.h >> 1)] as const;
    expect(ab(await pixel(drawn, ...mid), sand)).toBeGreaterThan(9);
    expect(ab(await pixel(out!.image, ...mid), sand)).toBeLessThan(4);
    expect(ab(await pixel(out!.image, 100, 70), glass)).toBeLessThan(1.5);
    expect(ab(await pixel(out!.image, 30, 70), wall)).toBeLessThan(3);
  });
  it("a pale lamp drawn clearly too dark gets lighter, one that is only in a dimmer light does not", () => {
    expect(colourChange([82, 1, 3], [60, 1, 12])!.light).toBeGreaterThan(8);
    expect(colourChange([82, 1, 3], [74, 1, 12])!.light).toBe(0);
  });
  it("leaves alone: a wrong piece, the right colour, a darker room", async () => {
    const guide = await picture((x, y) => (box(x, y) ? terracotta : wall)), drawn = await picture((x, y) => (box(x, y) ? orange : wall));
    expect(await trueColours(drawn, guide, await lamp(), checked("wrong_product"), W, H)).toBeNull();
    expect(await trueColours(guide, guide, await lamp(), checked("ok"), W, H)).toBeNull();
    const dim = await picture((x, y) => (box(x, y) ? terracotta : wall).map((v) => Math.round(v * 0.8)) as Px);
    expect(await trueColours(dim, guide, await lamp(), checked("ok"), W, H)).toBeNull();
    expect(colourChange([60, 20, 22], [40, 1, 1])).toBeNull(); // terracotta drawn black
  });
});
