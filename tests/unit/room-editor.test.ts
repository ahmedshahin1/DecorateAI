import { describe, expect, it } from "vitest";
import { constrain, overlaps, type EditorPiece } from "@/components/workspace/room-editor-3d";

const room = { wallZcm: 400, backWallWidthCm: 500, nearZcm: 120 };
const piece = (key: string, x: number, z: number, o: Partial<EditorPiece> = {}): EditorPiece => ({
  key, productId: "p", itemKey: "i", name: key, position: { x, y: 0, z }, rotationY: 0, dimsCm: { w: 100, h: 50, d: 60 }, support: "floor", ...o,
});

describe("room editor constraints", () => {
  it("keeps floor pieces on the floor, inside the back-wall width and in front of the wall", () => {
    const c = constrain(piece("a", 9, -9, { position: { x: 9, y: 0.7, z: -9 } }), room);
    expect(c.position.y).toBe(0);
    expect(c.position.x).toBeCloseTo(2.5 - 0.5); // half wall width minus half the piece width
    expect(c.position.z).toBeCloseTo(-4 + 0.3); // wall at 4 m, half the depth in front of it
  });
  it("does not let a piece come closer than the camera's near floor", () => {
    expect(constrain(piece("a", 0, 0), room).position.z).toBeCloseTo(-1.2);
  });
  it("uses the rotated footprint (90° swaps width and depth)", () => {
    const c = constrain(piece("a", 9, -2, { rotationY: 90 }), room);
    expect(c.position.x).toBeCloseTo(2.5 - 0.3);
  });
  it("pins wall pieces to the wall plane but keeps their height", () => {
    const c = constrain(piece("m", 0, -1, { support: "wall", position: { x: 0, y: 1.5, z: -1 }, dimsCm: { w: 80, h: 100, d: 4 } }), room);
    expect(c.position.y).toBe(1.5);
    expect(c.position.z).toBeCloseTo(-4 + 0.02 + 0.01);
  });
});

describe("room editor overlap check", () => {
  it("flags overlapping floor footprints only", () => {
    const bad = overlaps([piece("a", 0, -2), piece("b", 0.5, -2), piece("c", 2, -3)]);
    expect([...bad].sort()).toEqual(["a", "b"]);
  });
  it("ignores pieces that only touch, and wall pieces", () => {
    expect(overlaps([piece("a", 0, -2), piece("b", 1.0, -2)]).size).toBe(0);
    expect(overlaps([piece("a", 0, -2), piece("w", 0, -2, { support: "wall" })]).size).toBe(0);
  });
});
