/**
 * Photorealistic scene engine — pure parts: asset quality gate, illustrative-furniture planning, identity
 * similarity and engine sizing. The generative passes themselves need the local engine (scripts/eval-placement.ts
 * --refine runs them on real catalog products).
 */
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { assessQuality } from "@/server/ai/asset-quality";
import { workingSize } from "@/server/ai/local-engine";
import { planPlacement, type PlanInput } from "@/server/ai/placement";
import { geometryFromLines } from "@/server/ai/room-geometry";
import { planIllustrative, similarity } from "@/server/ai/scene-render";
import { normalizeDims } from "@/server/catalog/product-dims";

/** A textured ellipse (shaded, like a real product) or a flat block on a transparent canvas. */
async function cutout(kind: "product" | "flat" | "dust", W = 200, H = 160): Promise<Buffer> {
  const px = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const inside = ((x - W / 2) / (W * 0.42)) ** 2 + ((y - H / 2) / (H * 0.42)) ** 2 < 1;
    if (kind === "dust") {
      if ((x * 7 + y * 13) % 11 === 0) px[i + 3] = 255; // scattered specks = failed mask
      px[i] = px[i + 1] = px[i + 2] = 120;
      continue;
    }
    if (!inside) continue;
    const shade = kind === "product" ? 90 + ((x * 3 + y * 5) % 70) + Math.round(40 * (y / H)) : 200;
    px[i] = shade; px[i + 1] = Math.round(shade * 0.85); px[i + 2] = Math.round(shade * 0.7); px[i + 3] = 255;
  }
  return sharp(px, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
}

describe("asset quality gate", () => {
  it("accepts a clean, detailed silhouette", async () => {
    const q = await assessQuality(await cutout("product"), { hidden: null, notes: [] }, "side_table");
    expect(q.status).toBe("ok");
  });
  it("rejects a flat single-colour cut-out (mask captured the background)", async () => {
    const q = await assessQuality(await cutout("flat"), { hidden: null, notes: [] }, "pendant_light");
    expect(q.status).toBe("needs_review");
    expect(q.reasons.join(" ")).toMatch(/flat colour/);
  });
  it("rejects a fragmented mask", async () => {
    const q = await assessQuality(await cutout("dust"), { hidden: null, notes: [] }, "side_table");
    expect(q.status).toBe("needs_review");
  });
  it("rejects a cut-out that kept the wall behind the product (straight backdrop edges)", async () => {
    const W = 200, H = 160;
    const { data } = await sharp(await cutout("product", W, H)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // A textured wall band down the left side and along the top, as when the mask spills onto the backdrop.
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < 30 || y < 25) {
      const i = (y * W + x) * 4;
      data[i] = 60 + ((x * 7 + y * 3) % 40); data[i + 1] = 60; data[i + 2] = 60; data[i + 3] = 255;
    }
    const png = await sharp(data, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
    const q = await assessQuality(png, { hidden: null, notes: [] }, "pendant_light");
    expect(q.status).toBe("needs_review");
    expect(q.reasons.join(" ")).toMatch(/backdrop/);
  });
  it("sends a product cut by the photo edge to completion", async () => {
    const q = await assessQuality(await cutout("product"), { hidden: { cutSides: ["bottom"], occluders: [] }, notes: [] }, "side_table");
    expect(q.status).toBe("needs_completion");
  });
});

const input = (key: string, role: string, quantity: number, label: string, aspect: number): PlanInput => ({
  key, productId: key, name: key, role, quantity, dims: normalizeDims({ role, variantLabel: label }),
  asset: { aspect, widthPx: 200, heightPx: Math.round(200 * aspect), classification: "isolated", status: "ready", confidence: 0.9 },
});

describe("complete-interior planning", () => {
  const g = geometryFromLines({ W: 1024, H: 768, floorY: 470, horizonY: 300, cameraHeightCm: 140 });
  const plan = planPlacement(g, [input("table", "coffee_table", 1, "W 100cm D 60cm H 40cm", 0.45), input("side", "side_table", 2, "D 45cm H 55cm", 1.1)]);
  it("adds an illustrative sofa behind the coffee table and a rug under the group", () => {
    const ill = planIllustrative(g, plan, "living_room", ["coffee_table", "side_table"]);
    const sofa = ill.find((x) => x.kind === "sofa");
    const rug = ill.find((x) => x.kind === "rug");
    const table = plan.items[0]!.instances[0]!;
    expect(sofa).toBeDefined();
    expect(rug).toBeDefined();
    expect(sofa!.Z).toBeGreaterThan(table.Z); // behind the table, facing the camera
    expect(sofa!.Z + sofa!.d / 2).toBeLessThanOrEqual(g.wallZ); // inside the room
    expect(sofa!.label).toMatch(/not a catalog product/);
    expect(rug!.footprint.x0).toBeLessThan(table.X);
  });
  it("never invents a sofa when the selection already has one, or outside living spaces", () => {
    expect(planIllustrative(g, plan, "living_room", ["sofa"]).some((x) => x.kind === "sofa")).toBe(false);
    expect(planIllustrative(g, plan, "bathroom", []).length).toBe(0);
  });
});

describe("identity check", () => {
  it("scores an unchanged product as identical and a recoloured one as shifted", async () => {
    const W = 64, H = 48;
    const a = await sharp(await cutout("product", W, H)).flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer();
    const mask = Buffer.alloc(W * H, 255);
    const same = similarity(a, a, mask, W, H);
    expect(same.structure).toBeCloseTo(1, 5);
    expect(same.colourShift).toBe(0);
    const tinted = Buffer.from(a.map((v, i) => (i % 3 === 0 ? Math.max(0, v - 80) : v)));
    expect(similarity(a, tinted, mask, W, H).colourShift).toBeGreaterThan(15);
  });
});

describe("local engine sizing", () => {
  it("keeps the aspect ratio on a multiple-of-8 grid", () => {
    expect(workingSize(1024, 768)).toEqual({ width: 768, height: 576 });
    const s = workingSize(4000, 3000, 512);
    expect(s.width % 8).toBe(0);
    expect(s.height % 8).toBe(0);
  });
});
