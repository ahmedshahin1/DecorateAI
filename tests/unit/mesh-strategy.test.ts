import { describe, expect, it } from "vitest";
import { checkDims, diameterLabel, planLabel, planStrategies, shapeClass, TOLERANCE, type Probe } from "@/server/ai/mesh-strategy";
import { variantSizeRank } from "@/server/ai/product-assets";
import type { Dims } from "@/server/catalog/product-dims";

const probe = (o: Partial<Probe> & { mirror?: number; agree?: number } = {}): Probe => ({
  W: 200, H: 400, aspect: 2, fill: 0.7, gap: 0, legs: 0, split_row: -1, widest_row: 10, quad_fill: 0.7, vertical_edges: 0.5, top_ellipse_px: 0, top_ellipse_ratio: 0,
  symmetry: { centred_rows: 0.95, solid_rows: 0.95, mirror_iou: o.mirror ?? 0.95, half_profiles_agree: o.agree ?? 0.95 },
  ...o,
});
const dims = (w: number | null, h: number | null, d: number | null, approximate = false): Dims => ({ widthCm: w, heightCm: h, depthCm: d, source: "variant", approximate, issues: [] });

describe("size labels", () => {
  it("reads diameter and plan notation", () => {
    expect(diameterLabel("Size: D 30cm H 55cm")).toBe(true);
    expect(diameterLabel("Size: W 50cm L 50cm H 75cm")).toBe(false);
    expect(planLabel("Size: W 100cm L 100cm H 50cm")).toBe(true);
    expect(planLabel("Size: W 38cm H 40cm")).toBe(false);
  });
});

describe("shapeClass", () => {
  it("wall pieces are flat, wall lights half-round", () => {
    expect(shapeClass({ role: "wall_art", name: "Oliva Limestone Set" }).cls).toBe("wall_flat");
    expect(shapeClass({ role: "wall_light", name: "Oliva Limestone Set" }).cls).toBe("wall_halfround");
  });
  it("diameter labels and round names give a round class when the photo agrees", () => {
    expect(shapeClass({ role: "side_table", name: "Columnar Tables", variantLabel: "D 30cm H 55cm", probe: probe() }).cls).toBe("round");
    expect(shapeClass({ role: "floor_lamp", name: "Torché Lamp", probe: probe() }).cls).toBe("round");
  });
  it("never assumes symmetry for a visibly asymmetric product", () => {
    const r = shapeClass({ role: "decor", name: "Column Sculpture", probe: probe({ mirror: 0.4, agree: 0.1 }) });
    expect(r.cls).toBe("organic");
  });
  it("W × L plans are boxes; tables with legs are slab tables", () => {
    expect(shapeClass({ role: "planter", name: "Geometra Planter Pots", variantLabel: "W 50cm L 50cm H 75cm", probe: probe() }).cls).toBe("box");
    expect(shapeClass({ role: "coffee_table", name: "Atlas Table", variantLabel: "W 100cm L 100cm H 50cm", probe: probe({ legs: 0.6 }) }).cls).toBe("table_slab");
  });
  it("never revolves a console or counter, however symmetric its front (two pillar legs are not a drum)", () => {
    const pillars = probe({ top_ellipse_ratio: 0.1, legs: 0.5 });
    expect(shapeClass({ role: "console", name: "Tuscan Console", variantLabel: "Console: W 120cm H 90cm", probe: pillars }).cls).toBe("table_slab");
    expect(shapeClass({ role: "console", name: "Pillar Console", variantLabel: "W 120cm H 90cm", probe: probe({ top_ellipse_ratio: 0.1 }) }).cls).toBe("box");
  });
  it("falls back to learned image-to-3D without a shape prior", () => {
    expect(shapeClass({ role: "decor", name: "Ripple Sculpture", probe: probe({ mirror: 0.7, agree: 0.5 }) }).cls).toBe("organic");
  });
});

describe("planStrategies", () => {
  it("round: revolution first, TripoSR as bounded fallback", () => {
    const c = planStrategies("round", { role: "planter", name: "Capri Botanical Pot", dims: dims(38, 40, 38), probe: probe({ W: 200, H: 210 }) });
    expect(c.map((x) => x.strategy)).toEqual(["revolve", "triposr"]);
    expect(c[0]!.params.scale_by).toBe("height");
  });
  it("round tables: top + legs / pedestal first (approximate), then revolution and TripoSR", () => {
    const c = planStrategies("round", { role: "coffee_table", name: "Octopia Table", dims: dims(110, 45, 110), probe: probe({ W: 300, H: 180 }) });
    expect(c.map((x) => x.strategy)).toEqual(["round_table", "round_table", "revolve", "triposr"]);
    expect(c.slice(0, 2).map((x) => x.params.legs)).toEqual(["visible", "double"]);
    expect(c[0]!.approximate).toBe(true);
    // never from a typical (guessed) size
    expect(planStrategies("round", { role: "coffee_table", name: "X", dims: dims(110, 45, 110, true) }).map((x) => x.strategy)).not.toContain("round_table");
  });
  it("round with a hidden end scales by the catalog diameter and is approximate", () => {
    // catalog H/W = 80/60 = 1.33, photo shows only 0.9 → the bottom is hidden
    const c = planStrategies("round", { role: "planter", name: "Alabaster Planter Pots", dims: dims(60, 80, 60), probe: probe({ W: 300, H: 270 }) });
    expect(c[0]).toMatchObject({ strategy: "revolve", approximate: true, params: { scale_by: "diameter", hollow: true, bottom_hidden: false } });
    // the engine may extend a curved (visible) base only when the reference analysis found the bottom occluded
    const hid = planStrategies("round", { role: "planter", name: "Alabaster Planter Pots", dims: dims(60, 80, 60), probe: probe({ W: 300, H: 270 }), hiddenBottom: true });
    expect(hid[0]!.params.bottom_hidden).toBe(true);
  });
  it("sinks are open vessels with a shallow basin, even on a tall pedestal", () => {
    const c = planStrategies("round", { role: "sink", name: "Ravora Stone Sink", dims: dims(40, 90, 40), probe: probe({ W: 200, H: 450 }) });
    const rev = c.filter((x) => x.strategy === "revolve");
    expect(rev.length).toBeGreaterThan(0);
    for (const x of rev) expect(x.params).toMatchObject({ hollow: true, inner_depth_cm: 15 });
    expect(planStrategies("round", { role: "planter", name: "Capri Botanical Pot", dims: dims(40, 60, 40) })[0]!.params.inner_depth_cm).toBeUndefined();
  });
  it("box: prism at the catalog size, square plans fourfold, containers open", () => {
    const c = planStrategies("box", { role: "planter", name: "Geometra Planter Pots", dims: dims(50, 75, 50) });
    expect(c[0]).toMatchObject({ strategy: "hull", params: { depth_cm: 50, fourfold: true, opening: true } });
  });
  it("wall art: a thin panel, never image-to-3D", () => {
    const c = planStrategies("wall_flat", { role: "wall_art", name: "Oliva Limestone Set", dims: dims(100, 70, null) });
    expect(c.map((x) => x.strategy)).toEqual(["panel", "hull"]);
    expect(c[0]!.params.thickness_cm).toBe(3);
    expect(c[1]!.params).toEqual({ depth_cm: 3, fourfold: false, opening: false, fill_holes: true });
  });
  it("shaped wall piece (does not fill its corner quad): its own outline first, rectangle as fallback", () => {
    const probe = { quad_fill: 0.72, top_ellipse_ratio: 0, symmetry: { half_profiles_agree: 0.5 } } as unknown as Parameters<typeof planStrategies>[1]["probe"];
    const c = planStrategies("wall_flat", { role: "mirror", name: "Tuscan Wall Mirror", dims: dims(40, 60, null), probe });
    expect(c.map((x) => x.strategy)).toEqual(["hull", "panel"]);
    expect(c.some((x) => x.strategy === "triposr")).toBe(false);
  });
});

describe("checkDims", () => {
  it("reports per-axis error against verified dimensions only", () => {
    const r = checkDims({ w: 39.6, h: 40, d: 39.6 }, dims(38, 40, 38), TOLERANCE.round, { depthVerified: true });
    expect(r.ok).toBe(true);
    expect(r.errors.w!.errorPct).toBeCloseTo(4.2, 1);
    const bad = checkDims({ w: 31.3, h: 40, d: 30.6 }, dims(38, 40, 38), TOLERANCE.box, { depthVerified: true });
    expect(bad.ok).toBe(false);
    expect(bad.errors.w!.ok).toBe(false);
  });
  it("typical (guessed) sizes are not checked", () => {
    expect(checkDims({ w: 10, h: 10, d: 10 }, dims(50, 50, 50, true), TOLERANCE.box, { depthVerified: true }).ok).toBe(true);
  });
});

describe("variantSizeRank", () => {
  it("ranks a variant among its siblings by height", () => {
    const sib = ["Size: H 50cm D 50cm", "Size: H 60cm D 55cm", "Size: H 70cm D 60cm", "Size: H 80cm D 60cm"];
    expect(variantSizeRank("Size: H 80cm D 60cm", sib)).toEqual({ index: 3, count: 4 });
    expect(variantSizeRank("Size: H 50cm D 50cm", sib)).toEqual({ index: 0, count: 4 });
  });
});

describe("checkDims for wall pieces", () => {
  it("accepts a portrait panel for a face size given without an explicit height", () => {
    const d = dims(100, 70, null);
    expect(checkDims({ w: 70, h: 100, d: 3 }, d, TOLERANCE.wall_flat, { depthVerified: false, faceAnyOrientation: true }).ok).toBe(true);
    expect(checkDims({ w: 70, h: 100, d: 3 }, d, TOLERANCE.wall_flat, { depthVerified: false }).ok).toBe(false);
  });
});

describe("variantSizeRank with differently shaped siblings", () => {
  it("does not rank by height when the sibling proportions differ (the shape decides)", () => {
    const sib = ["Size: W 75cm L 75cm H 60cm", "Size: W 50cm L 50cm H 75cm", "Size: W 45cm L 140cm H 70cm"];
    expect(variantSizeRank("Size: W 50cm L 50cm H 75cm", sib)).toBeNull();
  });
});
