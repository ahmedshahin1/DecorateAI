import { describe, expect, it } from "vitest";
import { keepMainObject } from "@/server/ai/cutout";

describe("keepMainObject", () => {
  it("removes small stray regions and keeps the main object", () => {
    const size = 256;
    const mask = Buffer.alloc(size * size);
    for (let y = 60; y < 200; y++) for (let x = 60; x < 200; x++) mask[y * size + x] = 255; // product
    for (let y = 5; y < 25; y++) for (let x = 5; x < 25; x++) mask[y * size + x] = 255; // stray object
    keepMainObject(mask, size);
    expect(mask[100 * size + 100]).toBe(255);
    expect(mask[10 * size + 10]).toBe(0);
  });
});

import { pickProductBox } from "@/server/ai/detect";
describe("pickProductBox", () => {
  const d = (score: number, xmin: number, ymin: number, xmax: number, ymax: number) => ({ label: "a side table", score, box: { xmin, ymin, xmax, ymax } });
  it("takes ONE instance when the top box is a group of several pieces", () => {
    const group = d(0.7, 0, 0, 300, 100);
    const pieces = [d(0.65, 0, 0, 95, 100), d(0.62, 100, 0, 195, 100), d(0.6, 205, 0, 300, 100)];
    const pick = pickProductBox([group, ...pieces], false)!;
    expect(pick.box.xmax - pick.box.xmin).toBeLessThan(100);
  });
  it("keeps all pieces for a set", () => {
    const pick = pickProductBox([d(0.65, 0, 0, 95, 100), d(0.62, 100, 0, 195, 100)], true)!;
    expect(pick.box).toEqual({ xmin: 0, ymin: 0, xmax: 195, ymax: 100 });
  });
});
