/**
 * Product-placement pipeline: dimension parsing, photo classification, room projection, quantity-aware
 * planning, validation and rendering (pure parts; the vision models are covered by scripts/eval-placement.ts).
 */
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { normalizeDims, parseSize, piecesPerUnit } from "@/server/catalog/product-dims";
import { aspectDeviation, aspectRange, assetConfidence, classifyPhoto, nms, pickBest, type ProductAsset } from "@/server/ai/product-assets";
import { applyMeasurements, backWallWidth, findOpenings, findWindows, floorToImage, geometryFromLines, imageToFloor, measureWallDetail, pickDoor, pointAt, takenShare } from "@/server/ai/room-geometry";
import { planPlacement, sizeInstance, validatePlan, wallBusyShare, wallDetailShare, type Place, type PlanInput } from "@/server/ai/placement";
import { prepareCutout, renderPlan } from "@/server/ai/plan-render";
import { reapplyProducts } from "@/server/ai/compose";

const solid = (w: number, h: number, r: number, g: number, b: number) =>
  sharp({ create: { width: w, height: h, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer();

describe("catalog dimensions", () => {
  it("parses tagged sizes, W/L pairs and triplets in cm/mm/m", () => {
    expect(parseSize("Size: W 80cm L 140cm H 35cm")).toMatchObject({ w: 140, d: 80, h: 35 });
    expect(parseSize("D 30cm H 55cm")).toMatchObject({ d: 30, h: 55 });
    expect(parseSize("120 x 60 x 45 cm")).toMatchObject({ w: 120, d: 60, h: 45 });
    expect(parseSize("H 1.2 m")).toMatchObject({ h: 120 });
    expect(parseSize("all set")).toMatchObject({ w: null, h: null });
  });
  it("counts pieces sold together", () => {
    expect(piecesPerUnit("Planter set of 3")).toBe(3);
    expect(piecesPerUnit("Sconce pair")).toBe(2);
    expect(piecesPerUnit("Side chair")).toBe(1);
  });
  it("uses the variant size, rejects impossible values and labels typical sizes as approximate", () => {
    // "D18cm" without a space is a diameter of 18, not "D1 = 8"; "D1 14cm D2 27cm" still means top and bottom diameter.
    expect(normalizeDims({ role: "pendant_light", variantLabel: "Size: H30cm X D18cm" })).toMatchObject({ widthCm: 18, heightCm: 30 });
    expect(normalizeDims({ role: "pendant_light", variantLabel: "Size: H 35cm D1 14cm D2 27cm" })).toMatchObject({ widthCm: 27, heightCm: 35 });
    const round = normalizeDims({ role: "side_table", variantLabel: "Size: D 30cm H 55cm" });
    expect(round).toMatchObject({ widthCm: 30, depthCm: 30, heightCm: 55, source: "variant", approximate: false });
    const low = normalizeDims({ role: "dining_table", variantLabel: "W 80cm L 140cm H 35cm" });
    expect(low.heightCm).toBe(35); // merchant value kept, flagged as unusual for the category
    expect(low.issues.join()).toMatch(/unusual/);
    const typo = normalizeDims({ role: "floor_lamp", variantLabel: "H 1cm D 30cm" });
    expect(typo.heightCm).toBeNull();
    expect(typo.issues.join()).toMatch(/implausible/);
    const none = normalizeDims({ role: "floor_lamp", variantLabel: "all set" });
    expect(none.approximate).toBe(true);
    expect(none.source).toBe("typical");
  });
});

describe("product photo classification", () => {
  const d = (score: number, xmin: number, ymin: number, xmax: number, ymax: number) => ({ label: "a side table", score, box: { xmin, ymin, xmax, ymax } });
  const opts = { isSet: false, plainBackground: true, W: 1000, H: 600 };
  it("removes duplicate boxes", () => {
    expect(nms([d(0.8, 0, 0, 100, 100), d(0.7, 2, 2, 101, 99), d(0.6, 300, 0, 400, 100)])).toHaveLength(2);
  });
  it("isolates ONE piece when the photo shows several (never the whole group)", () => {
    const r = classifyPhoto([d(0.7, 0, 0, 600, 400), d(0.65, 0, 0, 190, 400), d(0.62, 200, 0, 390, 400), d(0.6, 410, 0, 600, 400)], [], opts);
    expect(r.classification).toBe("multiple_instances");
    expect(r.targetCount).toBe(3);
    expect(r.chosen).toHaveLength(1);
    expect(r.chosen[0]!.xmax - r.chosen[0]!.xmin).toBeLessThan(200);
  });
  it("picks the piece whose proportions match the requested variant", () => {
    const wide = d(0.7, 0, 200, 300, 400), tall = d(0.62, 400, 0, 520, 400);
    expect(classifyPhoto([wide, tall], [], { ...opts, expectedAspect: 3.2 }).chosen[0]).toEqual(tall.box);
    expect(classifyPhoto([wide, tall], [], { ...opts, expectedAspect: 0.7 }).chosen[0]).toEqual(wide.box);
  });
  it("keeps all pieces of a set together, flags staged scenes and missing targets", () => {
    expect(classifyPhoto([d(0.7, 0, 0, 190, 400), d(0.68, 200, 0, 390, 400)], [], { ...opts, isSet: true }).classification).toBe("set");
    expect(classifyPhoto([d(0.7, 0, 0, 190, 400)], [{ label: "sofa", score: 0.6, box: { xmin: 300, ymin: 0, xmax: 900, ymax: 400 } }], opts).classification).toBe("staged_scene");
    expect(classifyPhoto([], [], opts).classification).toBe("no_target");
  });
  it("lowers confidence for occlusion, cut-off and shape mismatch", () => {
    const clean = assetConfidence({ detScore: 0.6, boxFit: 0.95, occlusion: 0, cut: 0, aspect: 1.8, expectedAspect: 1.8, classification: "isolated" }).confidence;
    const messy = assetConfidence({ detScore: 0.6, boxFit: 0.95, occlusion: 0.4, cut: 1, aspect: 0.9, expectedAspect: 1.8, classification: "staged_scene" }).confidence;
    expect(clean).toBeGreaterThan(0.85);
    expect(messy).toBeLessThan(clean - 0.25);
  });
  it("chooses the reference matching the variant, preferring usable and featured photos", () => {
    const a = (url: string, aspect: number, confidence: number, status: ProductAsset["status"] = "ready"): ProductAsset => ({
      productId: "p", sourceUrl: url, status, classification: "staged_scene", targetCount: 1, objectCount: 1, confidence, box: null, cutoutPath: `x/${url}`, widthPx: 100, heightPx: 100 * aspect, aspect, method: "sam", notes: [],
    });
    const dims = normalizeDims({ role: "side_table", variantLabel: "D 30cm H 55cm" });
    const wide = a("1.jpg", 1.0, 0.85), tall = a("2.jpg", 1.85, 0.6);
    expect(pickBest([wide, tall], ["1.jpg", "2.jpg"], dims, "Columnar Tables", "side_table")).toBe(tall);
    expect(pickBest([a("1.jpg", 1.8, 0.5, "ambiguous"), a("2.jpg", 1.8, 0.6)], ["1.jpg", "2.jpg"], dims, "x", "side_table")?.sourceUrl).toBe("2.jpg");
    expect(pickBest([a("1.jpg", 1.8, 0.7), a("2.jpg", 1.8, 0.75)], ["1.jpg", "2.jpg"], dims, "x", "side_table")?.sourceUrl).toBe("1.jpg");
  });
  it("knows which photo proportions a catalog size can show", () => {
    const round = aspectRange(normalizeDims({ role: "side_table", variantLabel: "D 30cm H 55cm" }), "side_table")!;
    expect(aspectDeviation(1.9, round)).toBe(0); // tall slim table: fits
    expect(aspectDeviation(1.05, round)).toBeGreaterThan(0.4); // a wide table: another variant
    const chair = aspectRange(normalizeDims({ role: "seating", variantLabel: "W 60cm D 70cm H 80cm" }), "seating")!;
    expect(aspectDeviation(0.9, chair)).toBe(0); // three-quarter view from above
  });
});

describe("room projection", () => {
  const g = geometryFromLines({ W: 1000, H: 750, floorY: 480, horizonY: 300, cameraHeightCm: 140 });
  it("maps floor points to pixels and back", () => {
    const p = floorToImage(g, 50, 350);
    const back = imageToFloor(g, p.x, p.y);
    expect(back.X).toBeCloseTo(50, 3);
    expect(back.Z).toBeCloseTo(350, 3);
  });
  it("puts the camera-height point on the horizon and scales objects with distance", () => {
    expect(pointAt(g, 0, 400, 140).y).toBeCloseTo(300, 5);
    const near = floorToImage(g, 0, 300).y - pointAt(g, 0, 300, 100).y;
    const far = floorToImage(g, 0, 600).y - pointAt(g, 0, 600, 100).y;
    expect(near / far).toBeCloseTo(2, 5);
    expect(g.nearZ).toBeLessThan(g.wallZ);
  });
  it("only trusts door-shaped detections as a scale cue", () => {
    const wall = { label: "door", x: 0, y: 0, w: 1020, h: 510, source: "detector" as const }; // whole wall called "door"
    const window = { label: "door", x: 630, y: 110, w: 270, h: 300, source: "detector" as const }; // squat → window
    const real = { label: "door", x: 100, y: 180, w: 140, h: 330, source: "detector" as const };
    expect(pickDoor([wall, window], 1024, 768)).toBeUndefined();
    expect(pickDoor([wall, window, real], 1024, 768)).toBe(real);
  });
  it("does not rescale the room from a hidden floor edge and caps the camera height", () => {
    // Floor edge mostly hidden (75 px of 1024): use the visible frame instead of blowing up the camera height.
    const hidden = backWallWidth({ rowPx: 75, W: 1024, cameraHeightCm: 140, floorY: 512, horizonY: 345 });
    expect(hidden.cameraHeightCm).toBe(140);
    expect(hidden.widthCm).toBeGreaterThan(400);
    // A really implausible full-width measurement rescales, but the camera stays within 90–220 cm.
    const huge = backWallWidth({ rowPx: 1000, W: 1024, cameraHeightCm: 140, floorY: 400, horizonY: 390 });
    expect(huge.cameraHeightCm).toBeGreaterThanOrEqual(90);
    expect(huge.warnings.join(" ")).toMatch(/implausible/);
  });
});

const input = (key: string, role: string, quantity: number, label: string, aspect: number, classification = "isolated"): PlanInput => ({
  key, productId: key, name: key, role, quantity, dims: normalizeDims({ role, variantLabel: label }),
  asset: { aspect, widthPx: 200, heightPx: Math.round(200 * aspect), classification, status: "ready", confidence: 0.9 },
});

describe("placement planner", () => {
  const g = geometryFromLines({ W: 1024, H: 768, floorY: 470, horizonY: 300, cameraHeightCm: 140, obstacles: [{ label: "door", x: 80, y: 180, w: 150, h: 290, source: "detector" }] });
  const inputs = [
    input("coffee", "coffee_table", 1, "W 120cm D 60cm H 40cm", 0.4),
    input("chairs", "seating", 4, "W 55cm D 55cm H 80cm", 1.45),
    input("sides", "side_table", 2, "D 40cm H 50cm", 1.25),
    input("lamp", "floor_lamp", 1, "H 160cm D 40cm", 4),
    input("plants", "planter", 2, "D 45cm H 70cm", 1.5),
    input("art", "wall_art", 2, "W 60cm H 90cm", 1.5),
    input("pendants", "pendant_light", 3, "H 30cm D 25cm", 1.2),
    input("vase", "decor", 1, "H 30cm D 15cm", 2),
  ];
  const plan = planPlacement(g, inputs);
  const item = (k: string) => plan.items.find((i) => i.key === k)!;

  it("places every requested unit (quantity-aware)", () => {
    for (const it of plan.items) expect(it.quantityPlaced).toBe(it.quantityRequested);
    expect(plan.items.reduce((s, i) => s + i.instances.length, 0)).toBe(1 + 4 + 2 + 1 + 2 + 2 + 3 + 1);
  });
  it("keeps floor footprints from overlapping", () => {
    const fps = plan.items.flatMap((i) => i.instances.filter((x) => x.mount === "floor").map((x) => x.footprint!));
    for (let a = 0; a < fps.length; a++) for (let b = a + 1; b < fps.length; b++) {
      const A = fps[a]!, B = fps[b]!;
      const overlap = A.x0 < B.x1 && A.x1 > B.x0 && A.z0 < B.z1 && A.z1 > B.z0;
      expect(overlap).toBe(false);
    }
  });
  it("sizes each instance from its catalog size and its distance (perspective)", () => {
    const lamp = item("lamp").instances[0]!;
    const zFront = lamp.Z - 20; // depth 40 → front edge
    expect(lamp.rect.h).toBeCloseTo((160 * g.focalPx) / zFront, -1);
    const coffee = item("coffee").instances[0]!;
    expect(coffee.rect.w).toBeCloseTo((120 * g.focalPx) / (coffee.Z - 30), -1);
    // Nearer chairs render larger than the ones behind the table.
    const chairs = item("chairs").instances.sort((a, b) => a.Z - b.Z);
    expect(chairs[0]!.rect.h).toBeGreaterThan(chairs[3]!.rect.h);
  });
  it("arranges pairs symmetrically without mirroring the product, hangs pendants and puts decor on a table", () => {
    const [s1, s2] = item("sides").instances;
    expect(Math.sign(s1!.X - plan.anchor.X)).toBe(-Math.sign(s2!.X - plan.anchor.X));
    expect(s2!.orientation).toBe("front"); // a mirrored pattern would be another product
    for (const p of item("pendants").instances) expect(p.mount).toBe("ceiling");
    for (const a of item("art").instances) expect(a.rect.y + a.rect.h).toBeLessThan(g.floorY);
    expect(item("vase").instances[0]!.mount).toBe("surface");
  });
  it("keeps the doorway clear and validates the plan", () => {
    const v = validatePlan(g, plan, inputs);
    expect(v.checks.filter((c) => c.name.endsWith("quantity")).every((c) => c.ok)).toBe(true);
    expect(v.score).toBeGreaterThan(0.4);
    const door = g.obstacles[0]!;
    for (const it of plan.items) for (const x of it.instances.filter((i) => i.mount === "floor")) {
      const inDoorway = x.rect.x < door.x + door.w && x.rect.x + x.rect.w > door.x && x.footprint!.z1 > g.wallZ - 120;
      expect(inDoorway).toBe(false);
    }
  });
  it("does not hang wall pieces across fixtures already in the photo", () => {
    // A toilet in the middle of the back wall: the wall lights and the mirror go beside it, not on it.
    const toilet = { label: "toilet", x: 400, y: 200, w: 220, h: 280, source: "detector" as const };
    const gb = geometryFromLines({ W: 1024, H: 768, floorY: 470, horizonY: 300, cameraHeightCm: 140, obstacles: [toilet] });
    const ins = [input("lights", "wall_light", 2, "W 20cm H 35cm", 1.75), input("mirror", "mirror", 1, "W 40cm H 60cm", 1.5)];
    const p = planPlacement(gb, ins);
    for (const it of p.items) for (const x of it.instances) {
      const ox = Math.max(0, Math.min(x.rect.x + x.rect.w, toilet.x + toilet.w) - Math.max(x.rect.x, toilet.x));
      const oy = Math.max(0, Math.min(x.rect.y + x.rect.h, toilet.y + toilet.h) - Math.max(x.rect.y, toilet.y));
      expect(ox * oy).toBeLessThanOrEqual(0.1 * x.rect.w * x.rect.h);
    }
  });
  it("keeps wall pieces off wall cells the depth map shows as taken (no detector box needed)", () => {
    const gb = geometryFromLines({ W: 1024, H: 768, floorY: 470, horizonY: 300, cameraHeightCm: 140 });
    const G = 32, cols = 1024 / G, rows = Math.ceil(470 / G);
    const busy = new Uint8Array(cols * rows);
    for (let gy = 0; gy < rows; gy++) for (let gx = 12; gx < 20; gx++) busy[gy * cols + gx] = 1; // x 384–640 taken (a cistern)
    const g2 = { ...gb, wallBusy: busy, wallGrid: G };
    const p = planPlacement(g2, [input("lights", "wall_light", 2, "W 20cm H 35cm", 1.75), input("mirror", "mirror", 1, "W 40cm H 60cm", 1.5)]);
    for (const it of p.items) for (const x of it.instances) expect(wallBusyShare(g2, x.rect)).toBeLessThanOrEqual(0.25);
  });
  it("reports when the room cannot hold the requested quantity", () => {
    // Only ~1 m of floor depth is visible: eight 1 m planters cannot all stand on it without overlapping.
    const tiny = geometryFromLines({ W: 640, H: 480, floorY: 440, horizonY: 300, cameraHeightCm: 140 });
    const many = [input("t", "coffee_table", 1, "W 120cm D 60cm H 40cm", 0.4), input("p", "planter", 8, "D 100cm H 90cm", 1)];
    const p2 = planPlacement(tiny, many);
    const v = validatePlan(tiny, p2, many);
    expect(v.warnings.length).toBeGreaterThan(0);
  });
  it("seats the chairs around the dining table before a second table takes floor space", () => {
    const dining = [
      input("set", "coffee_table", 1, "W 110cm D 60cm H 42cm", 0.4, "set"),
      input("table", "dining_table", 1, "W 160cm D 90cm H 75cm", 0.45),
      input("chairs", "seating", 4, "W 50cm D 50cm H 85cm", 1.7),
    ];
    const p = planPlacement(g, dining);
    expect(p.items[0]!.key).toBe("table");
    const chairs = p.items.find((i) => i.key === "chairs")!.instances;
    expect(chairs.every((c) => /beside table|behind table/.test(c.zone))).toBe(true);
    expect(p.items.find((i) => i.key === "set")!.instances[0]!.zone).not.toBe("centre");
  });
  it("warns when a table piece is about as wide as its table (catalog size typo)", () => {
    const items = [input("atlas", "coffee_table", 1, "W 100cm L 100cm H 50cm", 0.5), input("ashtray", "decor", 1, "D 80cm", 1)];
    const p = planPlacement(g, items);
    expect(p.items.find((i) => i.key === "ashtray")!.instances[0]!.mount).toBe("surface");
    expect(validatePlan(g, p, items).warnings.join(" ")).toMatch(/ashtray: 80 cm wide on a 100 cm atlas/);
  });
  it("flags photos whose proportions cannot match the catalog size", () => {
    const wrong = input("w", "side_table", 1, "D 30cm H 55cm", 0.5);
    expect(sizeInstance(wrong, 2).conflict).toMatch(/wider than the catalog/);
    expect(sizeInstance(input("ok", "side_table", 1, "D 30cm H 55cm", 1.8), 2).conflict).toBeNull();
  });
});

describe("plan renderer", () => {
  it("removes a lamp's cord and ceiling cup, but keeps a shade of two stacked parts whole", async () => {
    const lamp = (b: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="400">${b}</svg>`)).png().toBuffer();
    const shade = `<rect x="98" y="0" width="4" height="140"/><rect x="55" y="140" width="90" height="100"/><rect x="80" y="240" width="40" height="20"/><rect x="0" y="260" width="200" height="140"/>`;
    expect((await prepareCutout("pendant_light", await lamp(shade))).trimmedTop).toBe(140);
    const cup = `<rect x="55" y="0" width="90" height="30"/><rect x="98" y="30" width="4" height="230"/><rect x="0" y="260" width="200" height="140"/>`;
    expect((await prepareCutout("pendant_light", await lamp(cup))).trimmedTop).toBe(260);
  });
  it("draws every planned instance, trims pendant cords and keeps exact pixels after blending", async () => {
    const g = geometryFromLines({ W: 800, H: 600, floorY: 380, horizonY: 240, cameraHeightCm: 140 });
    const room = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#e8e2d8" } })
      .composite([{ input: await solid(800, 220, 160, 120, 80), top: 380, left: 0 }])
      .jpeg()
      .toBuffer();
    const inputs = [input("table", "coffee_table", 1, "W 100cm D 50cm H 40cm", 0.4), input("chairs", "seating", 2, "W 50cm D 50cm H 80cm", 1.6)];
    const plan = planPlacement(g, inputs);
    const cut = new Map([["table", await solid(200, 80, 20, 120, 200)], ["chairs", await solid(100, 160, 220, 30, 30)]]);
    const out = await renderPlan(room, g, plan, cut, { debug: true });
    expect(out.drawn).toBe(3);
    expect(out.debug).not.toBeNull();
    const { data, info } = await sharp(out.productLayer).raw().toBuffer({ resolveWithObject: true });
    let blue = 0;
    for (let i = 0; i < info.width * info.height; i++) if (data[i * 4 + 3]! > 250 && data[i * 4 + 2]! > data[i * 4]! + 100) blue++;
    expect(blue).toBeGreaterThan(1000);
    const blended = await sharp(out.image).modulate({ brightness: 1.05 }).jpeg().toBuffer();
    expect((await reapplyProducts(blended, out.image, out.productLayer, { width: 800, height: 600 })).exactProducts).toBe(true);

    // Pendant photo: 4 px cord above a 100 px shade → cord trimmed.
    const pendant = await sharp({ create: { width: 100, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await solid(4, 200, 20, 20, 20), left: 48, top: 0 }, { input: await solid(100, 100, 200, 200, 200), left: 0, top: 200 }])
      .png()
      .toBuffer();
    const prep = await prepareCutout("pendant_light", pendant);
    expect(prep.height).toBe(100);
    expect((await prepareCutout("floor_lamp", pendant)).height).toBe(300);
  });
});

describe("pieces on table tops", () => {
  it("an 80 cm piece does not stand on a 40 cm side table; a 15 cm one does", async () => {
    const { fitsOnTop } = await import("@/server/ai/placement");
    expect(fitsOnTop({ w: 80, d: 80 }, { w: 40, d: 40 })).toBe(false);
    expect(fitsOnTop({ w: 15, d: 15 }, { w: 40, d: 40 })).toBe(true);
    expect(fitsOnTop({ w: 30, d: 30 }, { w: 120, d: 0 })).toBe(true); // unknown depth: use the width
  });
});

describe("the client's own room measurements", () => {
  const g = geometryFromLines({ W: 1024, H: 768, floorY: 500, horizonY: 300, cameraHeightCm: 140 }), at = (x: typeof g) => floorToImage(x, 100, x.wallZ);
  it("a wider room makes every product smaller in the picture, in proportion", () => {
    const wide = applyMeasurements(g, { wall_width_cm: Math.round(g.backWallWidthCm * 1.5) });
    expect(wide.backWallWidthCm).toBeCloseTo(g.backWallWidthCm * 1.5, -1);
    expect((at(wide).x - 512) / (at(g).x - 512)).toBeCloseTo(1 / 1.5, 2); // one metre on the back wall
    expect(wide.floorY).toBe(g.floorY);
    expect(wide.cameraSource).toBe("confirmed");
  });
  it("uses the ceiling height when only that is known, and refuses numbers that cannot fit the photo", () => {
    const seen = { ...g, ceilingY: 100 }, est = (500 - 100) / ((500 - 300) / 140);
    expect(applyMeasurements(seen, { ceiling_height_cm: est * 1.2 }).cameraHeightCm).toBeCloseTo(168, 0);
    const bad = applyMeasurements(g, { wall_width_cm: g.backWallWidthCm * 6 });
    expect(bad.cameraHeightCm).toBe(g.cameraHeightCm);
    expect(bad.warnings.join()).toContain("does not fit this photo");
    expect(applyMeasurements(g, null)).toBe(g);
  });
});

describe("windows and doors read from the photo (no model)", () => {
  const W = 1024, H = 768, floorY = 500, WINDOW = { x: 400, y: 150, w: 230, h: 190 }, DOOR = { x: 90, y: 185, w: 120, h: 315 };
  const photo = sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="${W}" height="${floorY}" fill="#e8e2d8"/><rect y="${floorY}" width="${W}" height="${H - floorY}" fill="#a9774a"/>
    <rect x="400" y="150" width="230" height="190" fill="#7fb2e5" stroke="#fff" stroke-width="10"/>
    <rect x="96" y="191" width="108" height="306" fill="#e6e0d6" stroke="#8a8378" stroke-width="12"/></svg>`)).jpeg({ quality: 95 }).toBuffer();
  const make = async () => {
    const g = geometryFromLines({ W, H, floorY, horizonY: 300, cameraHeightCm: 140 });
    const wallDetail = await measureWallDetail(await photo, W, H, g.floorY);
    const openings = findOpenings({ ...g, wallDetail });
    return { ...g, wallDetail, openings, windows: findWindows({ ...g, wallDetail, openings }) };
  };
  const item = (key: string, role: string, w: number, d: number, h: number, quantity = 1): PlanInput => ({ key, productId: key, name: key, role, quantity,
    dims: { widthCm: w, depthCm: d, heightCm: h, source: "variant", approximate: false, issues: [], raw: null } as unknown as PlanInput["dims"], asset: { aspect: h / w, widthPx: 100, heightPx: Math.round((100 * h) / w), classification: "isolated", status: "ready", confidence: 0.9 } as unknown as PlanInput["asset"] });
  const meet = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  it("tells plain wall from a window and finds the door", async () => {
    const g = await make();
    expect(wallDetailShare(g, WINDOW)).toBeGreaterThan(0.8);
    expect(wallDetailShare(g, { x: 700, y: 150, w: 200, h: 200 })).toBeLessThan(0.04);
    expect(g.openings).toHaveLength(1);
    expect(meet(g.openings[0]!, DOOR)).toBe(true);
    expect(g.openings[0]!.w).toBeLessThan(180);
    expect(g.windows).toHaveLength(1); // the window, not the door
    expect(meet(g.windows[0]!, WINDOW)).toBe(true);
  });
  it("hangs a mirror on plain wall, not over the window, the door or behind the lamp", async () => {
    const g = await make();
    const plan = planPlacement(g, [item("table", "coffee_table", 120, 70, 40), item("lamp", "pendant_light", 35, 35, 25), item("mirror", "mirror", 80, 4, 100)]);
    const rect = (k: string) => plan.items.find((i) => i.key === k)!.instances[0]!.rect;
    for (const r of [WINDOW, DOOR, rect("lamp")]) expect(meet(rect("mirror"), r)).toBe(false);
  });
  it("hangs a lamp beside a ceiling fan, not in front of it", async () => {
    const g = await make(), all = [item("table", "coffee_table", 120, 70, 40), item("lamp", "pendant_light", 30, 30, 30)];
    const plain = { ...g, windows: [], openings: [], wallDetail: new Uint8Array(g.wallDetail.length) }, cols = Math.ceil(W / 16);
    const rect = (x: typeof plain) => planPlacement(x, all).items.find((i) => i.key === "lamp")!.instances[0]!.rect;
    const before = rect(plain), fan = { x: before.x - 20, y: 0, w: before.w + 40, h: before.y + before.h + 20 };
    const busy = plain.wallDetail.map((_, i) => (meet({ x: (i % cols) * 16, y: Math.floor(i / cols) * 16, w: 16, h: 16 }, fan) ? 100 : 0));
    const after = rect({ ...plain, wallDetail: busy });
    expect(Math.abs(after.x - before.x)).toBeGreaterThan(before.w * 0.8);
  });
  it("does not hang a lamp from a ceiling fan that is above it", async () => {
    const g = await make(), all = [item("table", "coffee_table", 120, 70, 40), item("lamp", "pendant_light", 30, 30, 30)];
    const plain = { ...g, windows: [], openings: [], wallDetail: new Uint8Array(g.wallDetail.length) }, cols = Math.ceil(W / 16);
    const rect = (geo: typeof plain) => planPlacement(geo, all).items.find((i) => i.key === "lamp")!.instances[0]!.rect;
    // The fan ends above the lamp: only the cord would meet it.
    const before = rect(plain), fan = { x: before.x - 20, y: 0, w: before.w + 40, h: Math.max(20, before.y - before.h) };
    const busy = plain.wallDetail.map((_, i) => (meet({ x: (i % cols) * 16, y: Math.floor(i / cols) * 16, w: 16, h: 16 }, fan) ? 100 : 0));
    const after = rect({ ...plain, wallDetail: busy }), mid = after.x + after.w / 2;
    expect(mid < fan.x || mid > fan.x + fan.w).toBe(true);
  });
  it("leaves pinned pieces where they are and puts a replacement in the old spot", async () => {
    const g = await make();
    const first = planPlacement(g, [item("table", "coffee_table", 120, 70, 40), item("side", "side_table", 40, 40, 45), item("pot", "planter", 50, 50, 60)]);
    const at = (p: typeof first, k: string) => p.items.find((i) => i.key === k)!.instances;
    const old = at(first, "side")[0]!;
    const next = planPlacement(g, [item("table", "coffee_table", 120, 70, 40), item("new", "side_table", 45, 45, 50), item("pot", "planter", 50, 50, 60)], { variant: 1, pinned: new Map([["table", at(first, "table")], ["pot", at(first, "pot")]]), prefer: new Map([["new", [{ X: old.X, Z: old.Z }]]]) });
    expect(at(next, "table")[0]!.rect).toEqual(at(first, "table")[0]!.rect);
    expect(at(next, "pot")[0]!.rect).toEqual(at(first, "pot")[0]!.rect);
    expect(at(next, "new")[0]).toMatchObject({ X: old.X, Z: old.Z });
  });
  it("moves one piece where the client asks and leaves the rest", async () => {
    const g = await make(), all = [item("table", "coffee_table", 120, 70, 40), item("side", "side_table", 40, 40, 45), item("pot", "planter", 50, 50, 90)];
    const first = planPlacement(g, all), at = (p: typeof first, k: string) => p.items.find((i) => i.key === k)!.instances;
    const move = (place: Place) => planPlacement(g, all, { pinned: new Map([["table", at(first, "table")], ["side", at(first, "side")]]), places: new Map([["pot", place]]) });
    const gapTo = (r: { x: number; w: number }, o: { x: number; w: number }) => Math.max(o.x - (r.x + r.w), r.x - (o.x + o.w));
    const win = move({ to: "window" });
    expect(win.warnings.filter((w) => w.includes("pot"))).toEqual([]);
    expect(gapTo(at(win, "pot")[0]!.rect, WINDOW)).toBeLessThan(60); // beside it, not across the room
    expect(at(win, "table")[0]!.rect).toEqual(at(first, "table")[0]!.rect);
    const from = [{ X: 0, Z: at(first, "table")[0]!.Z - 60 }];
    expect(at(move({ to: "left", from }), "pot")[0]!.X).toBeLessThan(-60);
    expect(at(move({ to: "right", from }), "pot")[0]!.X).toBeGreaterThan(60);
    const side = at(first, "side")[0]!, near = at(move({ to: "near", nearKey: "side" }), "pot")[0]!;
    expect(Math.hypot(near.X - side.X, near.Z - side.Z)).toBeLessThan(110);
    // No window in the photo: said openly, never silently ignored.
    const none = planPlacement({ ...g, windows: [], obstacles: [] }, all, { places: new Map([["pot", { to: "window" }]]) });
    expect(none.warnings.join(" ")).toContain("no window was recognised");
  });
  it("does not hide furniture that is already in the room", async () => {
    const g = await make(), all = [item("table", "coffee_table", 120, 70, 40), item("pot", "planter", 50, 50, 60)];
    const pot = (r: typeof g & { taken?: { cols: number; rows: number; v: Uint8Array } }) => planPlacement(r, all).items.find((i) => i.key === "pot")!.instances[0]!.rect;
    const before = pot(g), cols = 73, rows = Math.round((73 * g.H) / g.W), pw = g.W / cols, ph = g.H / rows;
    // A chair stands exactly where the pot would go.
    const v = Uint8Array.from({ length: cols * rows }, (_, i) => { const x = ((i % cols) + 0.5) * pw, y = (Math.floor(i / cols) + 0.5) * ph; return Number(Math.abs(x - before.x - before.w / 2) < (before.w + pw) / 2 && Math.abs(y - before.y - before.h / 2) < (before.h + ph) / 2); });
    const room = { ...g, windows: [], openings: [], taken: { cols, rows, v } };
    expect(takenShare(room, before)).toBeGreaterThan(0.8);
    expect(takenShare(room, pot(room))).toBeLessThan(0.1);
  });
  it("keeps the floor in front of a door free and a pair of planters symmetric", async () => {
    const g = await make();
    const plan = planPlacement(g, [item("table", "coffee_table", 120, 70, 40), item("pot", "planter", 50, 50, 60, 2)]);
    const [a, b] = plan.items.find((i) => i.key === "pot")!.instances, table = plan.items.find((i) => i.key === "table")!.instances[0]!;
    const o = g.openings[0]!, X0 = imageToFloor(g, o.x, g.floorY + 1).X, X1 = imageToFloor(g, o.x + o.w, g.floorY + 1).X;
    for (const p of [a!, b!]) expect(p.footprint!.x0 < X1 && p.footprint!.x1 > X0 && p.footprint!.z1 > g.wallZ - 130).toBe(false);
    expect(a!.X + b!.X - 2 * table.X).toBeCloseTo(0, 0);
    expect(a!.Z).toBeCloseTo(b!.Z, 0);
  });
});
