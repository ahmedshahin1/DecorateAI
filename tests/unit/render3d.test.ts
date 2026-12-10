/**
 * 3-D engine — pure parts: shape prior, catalog size used for meshes, scene building (quantity = instances of one
 * mesh, rotation, world coordinates, bounding boxes, support surface), collision check.
 */
import { describe, expect, it } from "vitest";
import { meshDims, roundHint } from "@/server/ai/mesh-assets";
import { planPlacement, type PlanInput } from "@/server/ai/placement";
import { geometryFromLines } from "@/server/ai/room-geometry";
import { normalizeDims } from "@/server/catalog/product-dims";
import { aabb, buildScene, collisions, toWorld, yawTowards, type SceneInstance, type SceneMesh } from "@/server/render3d/room-scene";

describe("shape prior", () => {
  it("treats lamps, columns and globes as round, square/geometric pieces never", () => {
    expect(roundHint("floor_lamp", "Torché Lamp")).toBe(true);
    expect(roundHint("side_table", "Columnar Tables")).toBe(true);
    expect(roundHint("planter", "Geometra Planter Pots")).toBe(false);
    expect(roundHint("side_table", "Square Cube Table")).toBe(false);
    expect(roundHint("seating", "Side chair")).toBe(false);
  });
  it("uses the catalog size; an unknown depth of a round piece is its diameter", () => {
    expect(meshDims("side_table", { widthCm: 30, heightCm: 55, depthCm: null, source: "variant", approximate: false } as never)).toMatchObject({ w: 30, h: 55, d: 30 });
    expect(meshDims("seating", { widthCm: 50, heightCm: 80, depthCm: null, source: "variant", approximate: false } as never).d).toBeNull();
  });
});

const g = geometryFromLines({ W: 1024, H: 768, floorY: 470, horizonY: 300, cameraHeightCm: 140 });
const input = (key: string, role: string, quantity: number, label: string): PlanInput => ({
  key, productId: `p-${key}`, name: key, role, quantity, dims: normalizeDims({ role, variantLabel: label }),
  asset: { aspect: 1.5, widthPx: 200, heightPx: 300, classification: "isolated", status: "ready", confidence: 0.9 },
});
const mesh = (ref: string, w: number, h: number, d: number): SceneMesh => ({ glb: Buffer.alloc(0), meshRef: ref, sizeCm: { w, h, d }, confidence: 0.9 });

describe("scene building", () => {
  const plan = planPlacement(g, [input("table", "coffee_table", 1, "W 100cm D 60cm H 40cm"), input("col", "side_table", 3, "D 30cm H 55cm"), input("lamp", "floor_lamp", 1, "H 110cm")]);
  const meshes = new Map([["table", mesh("m/table.glb", 100, 40, 60)], ["col", mesh("m/col.glb", 30, 55, 30)], ["lamp", mesh("m/lamp.glb", 32, 110, 32)]]);
  const scene = buildScene(g, plan, meshes, { seed: 1 });

  it("instantiates the same mesh once per requested unit", () => {
    const cols = scene.filter((s) => s.itemKey === "col");
    expect(cols.length).toBe(plan.items.find((i) => i.key === "col")!.quantityPlaced);
    expect(new Set(cols.map((c) => c.meshReference))).toEqual(new Set(["m/col.glb"]));
    expect(new Set(cols.map((c) => c.instanceId)).size).toBe(cols.length);
  });
  it("only instantiates catalog items that have a validated mesh", () => {
    const partial = buildScene(g, plan, new Map([["lamp", meshes.get("lamp")!]]), { seed: 1 });
    expect(partial.every((s) => s.itemKey === "lamp")).toBe(true);
  });
  it("places floor pieces on the floor in front of the camera, with full scene fields", () => {
    for (const s of scene.filter((x) => x.supportSurface === "floor")) {
      expect(s.position.y).toBe(0);
      expect(s.position.z).toBeLessThan(0); // camera looks down −Z
      expect(s.bbox.max[1] - s.bbox.min[1]).toBeCloseTo(s.dimsCm.h / 100, 5);
      expect(s).toHaveProperty("productId");
      expect(s).toHaveProperty("confidence");
    }
  });
  it("varies rotations (no identical straight rows) and honours an explicit rotation", () => {
    const cols = scene.filter((s) => s.itemKey === "col");
    expect(new Set(cols.map((c) => c.rotation.y)).size).toBeGreaterThan(1);
    const turned = buildScene(g, plan, meshes, { seed: 1, rotationOverride: { [cols[0]!.instanceId]: 90 } });
    expect(turned.find((s) => s.instanceId === cols[0]!.instanceId)!.rotation.y).toBe(90);
  });
  it("puts wall pieces against the back wall", () => {
    const inst = { index: 0, mount: "wall", zone: "wall", X: 0, Z: g.wallZ, elevationCm: 150, orientation: "front", rect: { x: 0, y: 0, w: 1, h: 1 }, baseY: 0, pxPerCm: 1, footprint: null, penalty: 0 } as const;
    const p = toWorld(g, inst as never, { w: 60, h: 80, d: 4 });
    expect(p.z).toBeCloseTo(-(g.wallZ - 3) / 100, 5);
    expect(p.y).toBe(1.5);
  });
});

describe("geometry helpers", () => {
  it("turns the front (+Z) towards a target", () => {
    expect(yawTowards({ x: 0, z: -3 }, { x: 0, z: 0 })).toBeCloseTo(0);
    expect(yawTowards({ x: 0, z: 0 }, { x: 1, z: 0 })).toBeCloseTo(90);
  });
  it("grows the bounding box of a rotated piece", () => {
    const b0 = aabb({ x: 0, y: 0, z: 0 }, { w: 100, h: 40, d: 50 }, 0);
    const b90 = aabb({ x: 0, y: 0, z: 0 }, { w: 100, h: 40, d: 50 }, 90);
    expect(b0.max[0] - b0.min[0]).toBeCloseTo(1);
    expect(b90.max[0] - b90.min[0]).toBeCloseTo(0.5);
  });
  it("reports overlapping floor pieces", () => {
    const s = (id: string, x: number): SceneInstance => ({
      instanceId: id, productId: id, variantId: null, itemKey: id, name: id, role: "side_table", meshReference: id, position: { x, y: 0, z: -2 }, rotation: { x: 0, y: 0, z: 0 },
      dimsCm: { w: 40, h: 50, d: 40 }, bbox: aabb({ x, y: 0, z: -2 }, { w: 40, h: 50, d: 40 }, 0), supportSurface: "floor", confidence: 1,
    });
    expect(collisions([s("a", 0), s("b", 0.2)]).length).toBe(1);
    expect(collisions([s("a", 0), s("b", 0.5)]).length).toBe(0);
  });
});
