import { describe, expect, it } from "vitest";
import { fitAdvice, type FitItem, type RoomSizes } from "@/lib/room-fit";
import { applyMeasurements, geometryFromLines, roomSizes } from "@/server/ai/room-geometry";

const room: RoomSizes = { source: "confirmed", wall_width_cm: 300, depth_cm: 400, ceiling_height_cm: 240 };
const item = (o: Partial<FitItem>): FitItem => ({ name: "X", role: "coffee_table", quantity: 1, w: 90, d: 60, h: 35, ...o });

describe("does it fit", () => {
  it("says nothing when everything fits", () => expect(fitAdvice(room, [item({}), item({ role: "mirror", w: 80, h: 120, d: null })])).toEqual([]));
  it("finds a mirror wider than the wall, a planter higher than the ceiling and a table that blocks the way", () => {
    expect(fitAdvice(room, [item({ role: "mirror", w: 320 })])).toEqual([{ kind: "too_wide", name: "X", size: 320, room: 300 }]);
    expect(fitAdvice(room, [item({ role: "planter", h: 250 })]).map((a) => a.kind)).toEqual(["too_high"]);
    expect(fitAdvice(room, [item({ w: 240 })]).map((a) => a.kind)).toEqual(["narrow_passage"]);
  });
  it("counts how much of the floor is covered, and never guesses a missing size", () => {
    expect(fitAdvice(room, [item({ role: "seating", w: 90, d: 90, quantity: 7 })])).toEqual([{ kind: "crowded", size: 47, room: 40 }]);
    expect(fitAdvice(room, [item({ w: null, d: null, h: null })])).toEqual([]);
  });
});

describe("where the room's size comes from", () => {
  const photo = geometryFromLines({ W: 1024, H: 768, floorY: 520, horizonY: 380 });
  it("one photo is an estimate; only a length the client measured, or a device, makes it more", () => {
    expect(roomSizes(photo).source).toBe("estimated");
    const typed = roomSizes(applyMeasurements(photo, { wall_width_cm: Math.round(photo.backWallWidthCm * 1.2) }));
    expect(typed.source).toBe("confirmed");
    expect(typed.wall_width_cm).toBeCloseTo(photo.backWallWidthCm * 1.2, -1);
    expect(roomSizes(applyMeasurements(photo, { wall_width_cm: photo.backWallWidthCm, source: "device" })).source).toBe("device");
  });
  it("a number that cannot belong to the photo leaves the estimate an estimate", () => expect(roomSizes(applyMeasurements(photo, { wall_width_cm: 2900 })).source).toBe("estimated"));
});
