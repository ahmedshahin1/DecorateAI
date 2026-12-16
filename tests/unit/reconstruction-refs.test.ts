import { describe, expect, it } from "vitest";
import { classifyPhoto, stripFoliage } from "@/server/ai/product-assets";

const d = (score: number, xmin: number, ymin: number, xmax: number, ymax: number) => ({ label: "a plant pot", score, box: { xmin, ymin, xmax, ymax } });
const opts = { isSet: false, plainBackground: false, W: 600, H: 600 };

describe("multi-pot photos", () => {
  // Real detections of SFD photo P1015 (Bolder Planter Pot): large pot, small pot, small pot + fern.
  const large = d(0.41, 60, 247, 379, 546), small = d(0.33, 334, 181, 540, 369), smallWithPlant = d(0.31, 318, 57, 558, 371);
  it("a box around a pot and its plant is the same pot, not a third piece", () => {
    const r = classifyPhoto([large, small, smallWithPlant], [], { ...opts, keepInner: true });
    expect(r.targetCount).toBe(2);
    expect(r.rivals).not.toContainEqual(smallWithPlant.box);
  });
  it("the largest variant (D 80 of D 80 / 60 / 47) gets the large pot, not the small pot made tall by its plant", () => {
    const r = classifyPhoto([large, small, smallWithPlant], [], { ...opts, keepInner: true, sizeRank: { index: 2, count: 3 } });
    expect(r.chosen[0]).toEqual(large.box);
  });
  it("other products keep the outer box (the whole object)", () => {
    const shade = d(0.5, 100, 100, 200, 180), lamp = d(0.45, 90, 95, 210, 400);
    expect(classifyPhoto([shade, lamp], [], opts).chosen[0]).toEqual(lamp.box);
  });
});

describe("plant removal from a planter cut-out", () => {
  // 40×40 mask: grey pot in rows 20–39 (full width 10..29), green foliage in rows 0–19 with a 2-px brown stem.
  const W = 40, H = 40;
  const make = (potRgb: [number, number, number]) => {
    const alpha = Buffer.alloc(W * H), rgb = Buffer.alloc(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let c: [number, number, number] | null = null;
      if (y >= 20 && x >= 10 && x < 30) c = potRgb;
      else if (y >= 4 && y < 16 && x >= 5 && x < 35) c = [60, 140, 50];
      else if (y >= 16 && y < 20 && (x === 19 || x === 20)) c = [90, 70, 50];
      if (c) { alpha[i] = 255; rgb.set(c, i * 3); }
    }
    return { alpha, rgb };
  };
  const rows = (a: Buffer) => { let top = -1; for (let i = 0; i < a.length; i++) if (a[i]! > 127) { top = (i / W) | 0; break; } return top; };
  it("keeps only the pot (foliage and stem gone)", () => {
    const { alpha, rgb } = make([150, 150, 145]);
    const r = stripFoliage(alpha, rgb, W, H);
    expect(r.removed).toBeGreaterThan(0.4);
    expect(rows(r.alpha)).toBe(20);
  });
  it("never strips a green pot", () => {
    const { alpha, rgb } = make([70, 150, 60]);
    const r = stripFoliage(alpha, rgb, W, H);
    expect(r.removed).toBe(0);
    expect(r.alpha).toBe(alpha);
  });
  it("leaves a pot without a plant untouched", () => {
    const alpha = Buffer.alloc(W * H), rgb = Buffer.alloc(W * H * 3, 140);
    for (let i = 20 * W; i < W * H; i++) alpha[i] = 255;
    expect(stripFoliage(alpha, rgb, W, H).removed).toBe(0);
  });
});
