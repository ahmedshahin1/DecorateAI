import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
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

describe("floor-skirt cleanup", () => {
  it("removes the photo studio's floor, never a white body or a white band of it", async () => {
    const { trimStudioFloor } = await import("@/server/ai/plan-render");
    const W = 200, H = 200;
    const make = (paint: (x: number, y: number) => [number, number, number] | null) => { const d = Buffer.alloc(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = paint(x, y); if (c) d.set([...c, 255], (y * W + x) * 4); } return d; };
    const alpha = (d: Buffer, x: number, y: number) => d[(y * W + x) * 4 + 3];
    const floor: [number, number, number] = [238, 238, 236], dark: [number, number, number] = [60, 50, 45];
    const bowl = make((x, y) => (x > 50 && x < 150 && y < 190 ? dark : y > 180 && x > 25 && x < 175 ? floor : null));
    expect(trimStudioFloor(bowl, W, H)).toBe(true);
    expect([alpha(bowl, 35, 185), alpha(bowl, 100, 196), alpha(bowl, 100, 170)]).toEqual([0, 0, 255]);
    const whitePot = make((x) => (x > 50 && x < 150 ? floor : null));
    expect(trimStudioFloor(whitePot, W, H)).toBe(false);
    const banded = make((x, y) => (x > 50 && x < 150 ? (y > 140 && y < 160 ? floor : dark) : null));
    expect(trimStudioFloor(banded, W, H)).toBe(false);
  });
  it("removes a white studio-floor patch beside the base but keeps the product", async () => {
    const { trimFloorSkirt } = await import("@/server/ai/plan-render");
    const W = 100, H = 100, d = Buffer.alloc(W * H * 4);
    const put = (x: number, y: number, v: number) => { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; };
    for (let y = 0; y < 100; y++) for (let x = 40; x < 60; x++) put(x, y, 90); // dark column product
    for (let y = 88; y < 100; y++) for (let x = 60; x < 95; x++) put(x, y, 235); // white floor patch to the right
    expect(trimFloorSkirt(d, W, H)).toBe(true);
    expect(d[(95 * W + 80) * 4 + 3]).toBe(0);
    expect(d[(95 * W + 50) * 4 + 3]).toBe(255);
  });
});

describe("catalog reference pack", () => {
  it("gives every colour of a product its own photo, and the page name the first one", async () => {
    const { packRef } = await import("@/server/ai/product-refs");
    const at = "https://shaheenfaroukdesigns.com/wp-content/uploads/", blue = `${at}2025/10/P1279.jpg`, red = `${at}2026/09/WhatsApp-Image-2026-09-03-at-11.15.02-AM.jpeg`;
    expect((await packRef([red, blue], "", "noura-planter-pot"))!.sourceUrl).toBe(red);
    expect((await packRef([blue], "", "noura-planter-pot"))!.sourceUrl).toBe(blue);
    expect((await packRef([], "", "noura-planter-pot"))!.sourceUrl).toBe(blue);
  });
  it("finds a product by its photo address, and by its page name when the shop changed its photos", async () => {
    const { packKeys, packRef } = await import("@/server/ai/product-refs");
    const { urls, slugs } = packKeys();
    expect(urls.length).toBeGreaterThan(30);
    const all = (JSON.parse(readFileSync("catalog-data/shaheen-farouk-designs/refs/manifest.json", "utf8")) as { entries: { slug?: string }[] }).entries;
    expect(all.filter((e) => !e.slug)).toEqual([]); // every photo belongs to a product page
    const caldera = slugs.find((s) => s.includes("caldera"))!;
    const byName = await packRef(["https://shaheenfaroukdesigns.com/a-new-photo.jpg"], "", caldera);
    expect(byName?.sourceUrl).toMatch(/Caldera/);
    expect((await packRef([byName!.sourceUrl], ""))?.png.length).toBe(byName!.png.length);
    expect(await packRef([], "", "no-such-product")).toBeNull();
  });
  it("a piece of a set has its own photo; the whole product page never borrows it", async () => {
    const { packHas, packRef } = await import("@/server/ai/product-refs");
    const [mirror, sink, shelf] = await Promise.all(["mirror", "sink", "shelf"].map((p) => packRef([], `single:${p}`, "terrava-sink")));
    expect(new Set([mirror!.sourceUrl, sink!.sourceUrl, shelf!.sourceUrl]).size).toBe(3);
    expect(await packRef([mirror!.sourceUrl], "", "terrava-sink")).toBeNull();
    expect([packHas("terrava-sink", "single:sink"), packHas("terrava-sink", "set"), packHas(null, "single:sink")]).toEqual([true, false, false]);
  });
});
