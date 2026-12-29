/**
 * PLACEMENT PLANNER — products laid out in real centimetres, then projected into the photo
 * ======================================================================================
 * Coordinates: camera at the origin looking along +Z (depth), X to the right, both in cm on the
 * floor plane. RoomGeometry (room-geometry.ts) converts between floor (X, Z) and image pixels.
 *
 * Steps
 *   1. Anchor: the coffee/dining table (else seating, else a virtual point) goes in the free floor at a
 *      natural staging distance; moved closer if it would render tiny.
 *   2. Every unit of every product (quantity) becomes an instance with a role-specific list of candidate
 *      positions (flanking, around the table, corners, along walls, on table tops, on the back wall, under
 *      the ceiling…). The first candidate that satisfies all constraints wins; otherwise the least-bad one
 *      is used and a warning is recorded.
 *   3. Constraints: footprint inside the free-floor mask, no overlap with placed footprints (+ clearance),
 *      no overlap with existing furniture, doorways kept clear, projected image stays inside the photo.
 *   4. Scale: px/cm = f / Z at the instance's front edge. Wide-low pieces are fitted by width, tall pieces by
 *      height; when the photo's proportions disagree with the catalog size, the conflict is flagged.
 *   5. Validation (validatePlan): counts vs quantity, collisions, sizes, floor contact, ambiguity, approximate
 *      dimensions → per-item confidence and warnings that are shown to the user.
 */
import type { Dims } from "@/server/catalog/product-dims";
import { DETAIL_CELL, floorExtentAt, imageToFloor, pointAt, takenShare, type RoomGeometry } from "./room-geometry";

export const MAX_INSTANCES_RENDERED = 8;

export type PlanInput = {
  key: string; // design item id
  productId: string;
  name: string;
  role: string;
  quantity: number;
  dims: Dims;
  asset: { aspect: number; widthPx: number; heightPx: number; classification: string; status: string; confidence: number } | null;
};

/** The client's wish for one piece: "move the planter next to the window". `from`: where it stood ("left" is left of that). */
export const PLACES = ["window", "door", "corner", "left", "right", "center", "front", "back", "near"] as const;
export type Place = { to: (typeof PLACES)[number]; nearKey?: string; from?: { X: number; Z: number }[] };

export type Rect = { x: number; y: number; w: number; h: number };
export type Instance = {
  index: number;
  mount: "floor" | "wall" | "ceiling" | "surface";
  zone: string;
  X: number;
  Z: number;
  elevationCm: number; // height of the base above the floor (wall/surface/ceiling items)
  orientation: "front" | "mirrored";
  rect: Rect; // pixel box of the product image
  baseY: number; // pixel row of the base (floor/surface contact)
  pxPerCm: number;
  footprint: { x0: number; x1: number; z0: number; z1: number } | null; // cm, floor items only
  supportKey?: string;
  penalty: number;
};
export type ItemPlan = {
  key: string;
  productId: string;
  name: string;
  role: string;
  quantityRequested: number;
  quantityPlaced: number;
  dims: Dims;
  fit: "height" | "width" | "photo-aspect";
  sizeConflict: string | null;
  instances: Instance[];
  confidence: number;
  warnings: string[];
};
export type PlacementPlan = { anchor: { X: number; Z: number; role: string | null }; items: ItemPlan[]; warnings: string[] };

const FLOOR_CLEARANCE_CM = 8;
const WIDE_LOW_ROLES = new Set(["coffee_table", "dining_table", "console", "counter", "fireplace", "sink", "bathroom"]);
const WALL = new Set(["wall_art", "mirror", "wall_light", "sink", "bathroom"]);
const CEILING = new Set(["pendant_light", "lighting"]);
const SURFACE = new Set(["decor", "table_lamp"]);
const ANCHOR = ["coffee_table", "dining_table"];

type Placed = { key: string; role: string; inst: Instance; w: number; d: number; h: number };
/** A piece can stand on a table top only if its footprint fits inside it (with a small margin). */
export const fitsOnTop = (piece: { w: number; d: number }, top: { w: number; d: number }, share = 0.9) =>
  piece.w <= top.w * share && piece.d <= (top.d || top.w) * share;
/** From this height on a wash basin is a pedestal that stands on the floor; a lower one is a bowl for a counter. */
const PEDESTAL_CM = 60;
/** In a very deep room (a hall, an attic) the pieces are staged in its front part: metres away they are too small to see. */
const STAGE_CM = 480;

/**
 * Pixel size of an instance (px/cm comes from its depth in the room).
 *
 * The catalog box (W × D × H) bounds the silhouette a product photo can show:
 *   - height ≈ H, plus up to ~20% of the depth for low pieces photographed slightly from above (top visible);
 *   - width between W (front view) and the W/D diagonal (three-quarter view).
 * Tall pieces are fitted by height (the most reliable dimension in a photo) and their width is kept inside that
 * range; wide, low pieces (coffee / dining tables, consoles, benches) are fitted by width and their height capped.
 * A photo whose proportions cannot fit the catalog box is flagged (sizeConflict) instead of silently distorted.
 */
export function sizeInstance(input: PlanInput, pxPerCm: number): { w: number; h: number; fit: ItemPlan["fit"]; conflict: string | null } {
  const Wcm = input.dims.widthCm, Hcm = input.dims.heightCm, Dcm = input.dims.depthCm ?? Wcm;
  const aspect = input.asset && input.asset.aspect > 0 ? input.asset.aspect : (Hcm ?? 60) / (Wcm ?? 50);
  // A set photo shows several pieces side by side: its width is not one piece's width → fit by height.
  const isSet = input.asset?.classification === "set";
  const low = WIDE_LOW_ROLES.has(input.role) || (input.role === "seating" && !!Wcm && !!Hcm && Wcm > 1.6 * Hcm);
  const topExtra = low || input.role === "side_table" || input.role === "seating" ? 0.2 * (Dcm ?? 0) : 0;
  let wCm: number, hCm: number, fit: ItemPlan["fit"];
  let conflict: string | null = null;
  if (Wcm && input.role === "pendant_light" && !isSet) {
    // The catalog height of a hanging lamp often includes the neck or cord, which is not drawn as part of the shade → the width counts.
    wCm = Wcm;
    hCm = wCm * aspect;
    fit = "width";
    if (Hcm && hCm > Hcm * 1.35) conflict = `photo proportions (h/w ${aspect.toFixed(2)}) do not fit the catalog size ${Math.round(Wcm)}×${Math.round(Hcm)} cm`;
  } else if (Wcm && low && !isSet) {
    wCm = Wcm;
    hCm = wCm * aspect;
    fit = "width";
    const hMax = Hcm ? Hcm + 0.5 * (Dcm ?? 0) : Infinity;
    if (hCm > hMax * 1.05) {
      hCm = hMax;
      wCm = hCm / aspect;
      if (wCm < Wcm * 0.75) conflict = `photo proportions (h/w ${aspect.toFixed(2)}) do not fit the catalog size ${Math.round(Wcm)}×${Math.round(Hcm!)} cm`;
    }
  } else if (Hcm) {
    hCm = Hcm + topExtra;
    wCm = hCm / aspect;
    fit = "height";
    if (Wcm && !isSet) {
      const wMax = Math.hypot(Wcm, Dcm ?? Wcm) * 1.05, wMin = Wcm * 0.8;
      if (wCm > wMax) {
        // Wider than any view of the catalog box allows → the width binds.
        if (wCm > wMax * 1.25) conflict = `photo proportions (h/w ${aspect.toFixed(2)}) are wider than the catalog size ${Math.round(Wcm)}×${Math.round(Hcm)} cm`;
        wCm = wMax;
        hCm = wCm * aspect;
        fit = "width";
      } else if (wCm < wMin * 0.8) {
        conflict = `photo proportions (h/w ${aspect.toFixed(2)}) are narrower than the catalog size ${Math.round(Wcm)}×${Math.round(Hcm)} cm`;
      }
    }
  } else if (Wcm) {
    wCm = Wcm;
    hCm = wCm * aspect;
    fit = "width";
  } else {
    hCm = 60;
    wCm = hCm / aspect;
    fit = "photo-aspect";
  }
  return { w: Math.max(6, Math.round(wCm * pxPerCm)), h: Math.max(6, Math.round(hCm * pxPerCm)), fit, conflict };
}

export type Footprint = { x0: number; x1: number; z0: number; z1: number };

/**
 * @param opts.reserved floor footprints (cm) already taken by something that is not a catalog product (e.g. an
 *   illustrative sofa in "complete interior" mode); catalog pieces avoid them like placed furniture.
 */
/** How much of a wall rectangle is not plain wall (0–1), read from the photo (0 when not measured). */
export function wallDetailShare(g: RoomGeometry, r: Rect): number {
  if (!g.wallDetail) return 0;
  const cols = Math.ceil(g.W / DETAIL_CELL), rows = Math.floor(g.wallDetail.length / cols);
  let sum = 0, n = 0;
  for (let gy = Math.max(0, Math.floor(r.y / DETAIL_CELL)); gy <= Math.min(rows - 1, Math.floor((r.y + r.h) / DETAIL_CELL)); gy++)
    for (let gx = Math.max(0, Math.floor(r.x / DETAIL_CELL)); gx <= Math.min(cols - 1, Math.floor((r.x + r.w) / DETAIL_CELL)); gx++) { sum += g.wallDetail[gy * cols + gx]!; n++; }
  return n ? sum / n / 100 : 0;
}

/** Share of a wall rectangle covered by wall cells the depth map shows as taken (0 without a depth map). */
export function wallBusyShare(g: RoomGeometry, r: { x: number; y: number; w: number; h: number }): number {
  const G = g.wallGrid, busy = g.wallBusy;
  if (!G || !busy || r.w <= 0 || r.h <= 0) return 0;
  const cols = Math.ceil(g.W / G), rows = Math.floor(busy.length / cols);
  let hit = 0;
  for (let gy = Math.max(0, Math.floor(r.y / G)); gy <= Math.min(rows - 1, Math.floor((r.y + r.h - 1) / G)); gy++) {
    for (let gx = Math.max(0, Math.floor(r.x / G)); gx <= Math.min(cols - 1, Math.floor((r.x + r.w - 1) / G)); gx++) {
      if (!busy[gy * cols + gx]) continue;
      const ox = Math.min(r.x + r.w, gx * G + G) - Math.max(r.x, gx * G), oy = Math.min(r.y + r.h, gy * G + G) - Math.max(r.y, gy * G);
      if (ox > 0 && oy > 0) hit += ox * oy;
    }
  }
  return hit / (r.w * r.h);
}

export function planPlacement(g: RoomGeometry, inputs: PlanInput[], opts: { reserved?: Footprint[]; variant?: number; /** pieces that stay exactly where they are (an edit of an existing design), by item key */ pinned?: Map<string, Instance[]>; /** preferred spots, e.g. of the piece this one replaces */ prefer?: Map<string, { X: number; Z: number }[]>; /** the client's own wishes, by item key */ places?: Map<string, Place> } = {}): PlacementPlan {
  // "Try another look": odd variants mirror the arrangement (all products and sizes stay the same).
  const start: 1 | -1 = (opts.variant ?? 0) % 2 ? 1 : -1;
  const warnings: string[] = [];
  const placed: Placed[] = [];
  const span = Math.min(STAGE_CM, g.wallZ - g.nearZ);
  const doors = g.obstacles.filter((o) => /door/.test(o.label));
  const furniture = g.obstacles.filter((o) => !/door|window/.test(o.label) && o.y + o.h > g.floorY);
  const windows = g.obstacles.filter((o) => /window/.test(o.label));
  // Fixtures and furniture already in the photo (toilet, sink, desk, shelf …): wall pieces are not hung across them.
  const wallBlockers = g.obstacles.filter((o) => !/door|window/.test(o.label));
  // Existing furniture → floor footprints (cm) from the bottom edge of their image box.
  const furnitureFootprints = furniture.map((o) => {
    const bottom = Math.min(g.H - 1, o.y + o.h);
    const a = imageToFloor(g, o.x, bottom), b = imageToFloor(g, o.x + o.w, bottom);
    return { x0: a.X, x1: b.X, z0: a.Z - 10, z1: a.Z + 70 };
  });
  // Walk-through zones only for door-shaped boxes that reach the floor: the detector sometimes calls a window or
  // a whole wall "door" — those still keep wall art off them, but must not block the floor in front of the wall.
  const walkDoors = doors.filter((o) => o.y + o.h >= g.floorY - g.H * 0.06 && o.w < g.W * 0.45 && o.h / Math.max(1, o.w) > 1.2);
  const doorZones = [...walkDoors, ...(g.openings ?? [])].map((o) => {
    const a = imageToFloor(g, o.x, Math.max(g.floorY + 1, o.y + o.h)), b = imageToFloor(g, o.x + o.w, Math.max(g.floorY + 1, o.y + o.h));
    return { x0: Math.min(a.X, b.X) - 10, x1: Math.max(a.X, b.X) + 10, z0: g.wallZ - 130, z1: g.wallZ + 50 };
  });
  const overlaps = (a: { x0: number; x1: number; z0: number; z1: number }, b: { x0: number; x1: number; z0: number; z1: number }) => a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0;
  const onFloor = (X: number, Z: number) => {
    const p = { x: g.W / 2 + (X * g.focalPx) / Z, y: g.horizonY + (g.focalPx * g.cameraHeightCm) / Z };
    const x = Math.round(p.x), y = Math.round(p.y);
    if (x < 0 || y < 0 || x >= g.W || y >= g.H) return false;
    for (let dy = 0; dy <= 6; dy += 3) for (let dx = -6; dx <= 6; dx += 6) {
      const yy = Math.min(g.H - 1, Math.max(0, y + dy)), xx = Math.min(g.W - 1, Math.max(0, x + dx));
      if (g.floorMask[yy * g.W + xx]) return true;
    }
    return false;
  };

  // ---------- 1. anchor ----------
  const byRole = (roles: string[]) => inputs.filter((i) => roles.includes(i.role));
  // Anchor = the main table: a single piece before a set, then the largest footprint (a dining table beats a
  // small coffee-table set even if the set was added first).
  const area = (x: PlanInput) => (x.dims.widthCm ?? 60) * (x.dims.depthCm ?? x.dims.widthCm ?? 60);
  const tablesIn = byRole(ANCHOR).sort((a, b) => Number(a.asset?.classification === "set") - Number(b.asset?.classification === "set") || area(b) - area(a));
  const anchorItem = tablesIn[0] ?? byRole(["seating"])[0] ?? null;
  const aW = anchorItem?.role && ANCHOR.includes(anchorItem.role) ? anchorItem.dims.widthCm ?? 100 : 0;
  const aD = anchorItem?.role && ANCHOR.includes(anchorItem.role) ? anchorItem.dims.depthCm ?? 60 : 0;
  const seats = byRole(["seating"]), sideTables = byRole(["side_table"]);
  const needBehind = seats.length > 2 ? 40 + (seats[0]!.dims.depthCm ?? 50) : 20;
  // Natural staging depth: ~40% into the visible floor, leaving room behind for chairs.
  let Za = g.nearZ + Math.max(aD / 2 + 45, span * 0.4);
  if (Za + aD / 2 + needBehind > g.wallZ - 10) Za = Math.max(g.nearZ + aD / 2 + 25, g.wallZ - 10 - needBehind - aD / 2);
  // Not tiny: the whole group (table + flanking seats + side tables) should span ≥ 35% of the photo width.
  // Bring it closer if needed — never so close that the table's front edge leaves the photo.
  const groupW = (aW || 0) + Math.min(2, seats.length) * (35 + (seats[0]?.dims.widthCm ?? 0)) + Math.min(2, sideTables.length) * (15 + (sideTables[0]?.dims.widthCm ?? 0));
  if (groupW > 0) {
    const zForMinWidth = (groupW * g.focalPx) / (0.35 * g.W);
    if (zForMinWidth < Za) Za = Math.max(g.nearZ + aD / 2 + 20, zForMinWidth);
  }
  const ext = floorExtentAt(g, Za) ?? { Xl: -g.backWallWidthCm / 2, Xr: g.backWallWidthCm / 2 };
  let Xa = (ext.Xl + ext.Xr) / 2;
  // Shift the anchor off existing furniture if needed.
  for (const dx of [0, 40, -40, 80, -80, 120, -120]) {
    const fp = { x0: Xa + dx - aW / 2, x1: Xa + dx + aW / 2, z0: Za - aD / 2, z1: Za + aD / 2 };
    if (!furnitureFootprints.some((f) => overlaps(fp, f))) {
      Xa += dx;
      break;
    }
  }
  const anchor = { X: Xa, Z: Za, role: anchorItem?.role ?? null };

  // ---------- 2. instances ----------
  // The anchor goes first, then the pieces that belong around it (seats, side tables, lamps); a second table
  // (e.g. a coffee-table set beside a dining table) comes after them so it cannot take the chairs' places.
  const order = (x: PlanInput) => {
    const r = x.role;
    if (x.key === anchorItem?.key) return 0;
    return r === "seating" ? 1 : r === "side_table" ? 2 : r === "floor_lamp" ? 3 : ANCHOR.includes(r) ? 3.5 : CEILING.has(r) ? 6 : WALL.has(r) ? 7 : SURFACE.has(r) ? 8 : 4;
  };
  const items: ItemPlan[] = [];
  const pins = (x: PlanInput) => opts.pinned?.get(x.key) ?? [];
  const last = (x: PlanInput) => Number(!!opts.places?.get(x.key)?.nearKey); // "next to the table": the table goes first
  for (const input of [...inputs].sort((a, b) => Number(!!pins(b).length) - Number(!!pins(a).length) || last(a) - last(b) || order(a) - order(b))) {
    const itemWarnings: string[] = [...input.dims.issues.filter((i) => !i.startsWith("no dimensions"))];
    const n = Math.max(1, Math.min(input.quantity, MAX_INSTANCES_RENDERED));
    if (input.quantity > MAX_INSTANCES_RENDERED) itemWarnings.push(`quantity ${input.quantity}: ${MAX_INSTANCES_RENDERED} shown in the picture`);
    const w = input.dims.widthCm ?? 50, d = input.dims.depthCm ?? 45, h = input.dims.heightCm ?? 60;
    const instances: Instance[] = [];
    let fit: ItemPlan["fit"] = "height";
    let conflict: string | null = null;
    for (const p of pins(input).slice(0, n)) {
      const inst = { ...p, index: instances.length };
      instances.push(inst);
      placed.push({ key: input.key, role: input.role, inst, w, d, h });
    }
    for (let i = instances.length; i < n; i++) {
      const cands = candidatesFor(input.role, i, { g, anchor, aW, aD, w, d, h, placed, input, isAnchor: input.key === anchorItem?.key, start });
      const spot = opts.prefer?.get(input.key)?.[i], like = spot && cands.find((c) => c.mount !== "surface");
      if (spot && like) cands.unshift({ ...like, X: spot.X, Z: spot.Z, zone: "same place", pref: 0 });
      const place = opts.places?.get(input.key), wished = place ? wishSpots(place, i, { g, anchor, w, d, h, placed, cands }) : [];
      if (wished.length) { for (const c of cands) c.pref += 18; cands.unshift(...wished); }
      let best: Instance | null = null;
      for (const c of cands) {
        const inst = buildInstance(g, input, c, i);
        if (!inst) continue;
        const s = sizeInstance(input, inst.pxPerCm);
        fit = s.fit;
        conflict = s.conflict;
        let pen = c.pref;
        if (inst.mount === "surface" && c.supportRect) {
          // Stand on the table top as it appears in the support's photo (product photos are usually taken from
          // slightly above, so the top surface occupies the upper part of the table image).
          const r = c.supportRect;
          inst.baseY = Math.min(r.y + r.h * 0.45, Math.max(r.y + r.h * 0.12, inst.baseY));
          if (inst.rect.x < r.x + r.w * 0.08 || inst.rect.x > r.x + r.w * 0.92) pen += 30; // would overhang the table
        }
        finishRect(g, inst, s, input.role);
        if (inst.mount === "floor" && inst.footprint) {
          const fp = { x0: inst.footprint.x0 - FLOOR_CLEARANCE_CM, x1: inst.footprint.x1 + FLOOR_CLEARANCE_CM, z0: inst.footprint.z0 - FLOOR_CLEARANCE_CM, z1: inst.footprint.z1 + FLOOR_CLEARANCE_CM };
          if (placed.some((p) => p.inst.footprint && p.inst.mount === "floor" && overlaps(fp, p.inst.footprint))) pen += 100;
          if (furnitureFootprints.some((f) => overlaps(inst.footprint!, f))) pen += 60;
          // Things that are in the room already stay visible: not stood into, not hidden.
          const hides = takenShare(g, inst.rect);
          if (hides > 0.06) pen += 15 + 110 * hides;
          if ((opts.reserved ?? []).some((f) => overlaps(fp, f))) pen += 100;
          // Hidden behind a nearer piece already placed (e.g. a floor lamp behind a side table): readable
          // groups need every product visible, so heavy occlusion costs like a collision.
          const hidden = placed.filter((p) => p.inst.mount === "floor" && p.inst.Z < inst.Z).reduce((m, p) => Math.max(m, rectOverlap(inst.rect, p.inst.rect)), 0) / Math.max(1, inst.rect.w * inst.rect.h);
          // A seat behind its own low table is normally partly hidden by it; any other product should be readable.
          if (hidden > (input.role === "seating" ? 0.35 : 0.08)) pen += 20 + 60 * hidden;
          // …and the reverse: this piece standing in front of one placed earlier (every selected product must stay visible).
          const covers = placed.filter((p) => p.inst.mount === "floor" && p.inst.Z > inst.Z).reduce((m, p) => Math.max(m, rectOverlap(inst.rect, p.inst.rect) / Math.max(1, p.inst.rect.w * p.inst.rect.h)), 0);
          if (covers > 0.08) pen += 20 + 80 * covers;
          if (doorZones.some((z) => overlaps(inst.footprint!, z))) pen += 40;
          if (!onFloor(inst.X, inst.footprint.z0) || !onFloor(inst.footprint.x0, inst.footprint.z0) || !onFloor(inst.footprint.x1, inst.footprint.z0)) pen += 50;
          if (inst.footprint.z1 > g.wallZ + 2) pen += 50;
        }
        if (inst.mount === "wall") {
          if ([...windows, ...doors].some((o) => rectOverlap(inst.rect, o) > 0.15 * inst.rect.w * inst.rect.h)) pen += 30;
          if (wallBlockers.some((o) => rectOverlap(inst.rect, o) > 0.1 * inst.rect.w * inst.rect.h)) pen += 50;
          if (wallBusyShare(g, inst.rect) > 0.25) pen += 50;
          // Plain wall, not a window, a door or a picture (measured in the photo, so it works without the detector).
          const detail = wallDetailShare(g, grown(inst.rect, 0.05));
          if (detail > 0.04) pen += 10 + 100 * detail;
          if ((g.openings ?? []).some((o) => rectOverlap(inst.rect, o) > 0)) pen += 30;
          // A lamp hanging in front of a mirror hides both.
          pen += 25 * placed.filter((p) => p.inst.mount === "ceiling").reduce((m, p) => { const lamp = grown(p.inst.rect, 0.2); return Math.max(m, rectOverlap(inst.rect, lamp) / Math.max(1, lamp.w * lamp.h)); }, 0);
          // Two lamps right above each other read as one.
          if (input.role === "wall_light" && placed.some((p) => p.inst.mount === "ceiling" && inst.rect.x < p.inst.rect.x + p.inst.rect.w * 1.3 && inst.rect.x + inst.rect.w > p.inst.rect.x - p.inst.rect.w * 0.3)) pen += 12;
          if (placed.some((p) => p.inst.mount === "wall" && rectOverlap(inst.rect, p.inst.rect) > 0)) pen += 60;
          // Nor a floor lamp or a tall planter in front of it.
          pen += 40 * placed.filter((p) => p.inst.mount === "floor").reduce((m, p) => Math.max(m, rectOverlap(inst.rect, p.inst.rect) / Math.max(1, Math.min(inst.rect.w * inst.rect.h, p.inst.rect.w * p.inst.rect.h))), 0);
        }
        // In front of plain wall, ceiling or a window a lamp reads well; in front of a fan, a fixture or a picture it gets lost.
        if (inst.mount === "ceiling" && !(g.windows ?? []).some((o) => { const mid = inst.rect.x + inst.rect.w / 2; return mid > o.x && mid < o.x + o.w; })) pen += 40 * wallDetailShare(g, grown(inst.rect, 0.15));
        // Its cord goes straight up to the ceiling: a ceiling fan or a fixture there would carry the lamp in the picture.
        if (inst.mount === "ceiling") {
          const top = Math.max(0, pointAt(g, inst.X, inst.Z, g.ceilingHeightCm).y), half = Math.max(inst.rect.w * 0.35, g.W * 0.012);
          if (inst.rect.y > top) pen += 60 * wallDetailShare(g, { x: inst.rect.x + inst.rect.w / 2 - half, y: top, w: 2 * half, h: inst.rect.y - top });
        }
        if (inst.mount === "ceiling" && placed.some((p) => p.inst.mount === "ceiling" && rectOverlap(inst.rect, p.inst.rect) > 0)) pen += 40;
        // Out of frame: a selected product must be fully in the picture (a few % of slack for wide pieces).
        if (inst.rect.y < -g.H * 0.02 || inst.rect.x < -inst.rect.w * 0.04 || inst.rect.x + inst.rect.w > g.W + inst.rect.w * 0.04 || inst.rect.y + inst.rect.h > g.H + 2) pen += 120;
        inst.penalty = pen;
        if (!best || pen < best.penalty) best = inst;
        if (pen < 1) break;
      }
      if (!best) {
        itemWarnings.push(`no valid position found for unit ${i + 1}`);
        continue;
      }
      if (place && best.zone !== WISH) warnings.push(`Placement: ${input.name} — ${wished.some((c) => c.zone === WISH) ? `no free place ${placeWords(place, inputs)} — ${place.from?.length ? "it stays where it was" : "it stands in the nearest good spot"}` : `${place.to === "window" || place.to === "door" ? `no ${place.to} was recognised in the photo` : `it cannot go ${placeWords(place, inputs)}`}, so it stands in a normal spot`}.`);
      if (best.penalty >= 40) itemWarnings.push(`unit ${i + 1}: placed in the best available spot but the room is tight there`);
      instances.push(best);
      placed.push({ key: input.key, role: input.role, inst: best, w, d, h });
    }
    if (input.role === "table_lamp" && instances.some((x) => x.mount === "floor")) warnings.push(`Placement: ${input.name} stands on the floor — it is a table lamp and no table in this design has a big enough top for it.`);
    if ((input.role === "sink" || input.role === "bathroom") && instances.some((x) => x.mount === "wall")) warnings.push(`Placement: ${input.name} is a bowl — it needs a counter or a wall bracket, which is not in the catalog and not in the price.`);
    if (g.wallZ - g.nearZ > STAGE_CM * 1.6 && instances.some((x) => x.mount === "wall")) warnings.push(`Placement: ${input.name} hangs on the far wall — in this deep room it looks small. A photo taken closer to the wall shows it better.`);
    const assetConf = input.asset ? input.asset.confidence : 0;
    const dimsConf = input.dims.approximate ? 0.5 : input.dims.source === "variant" ? 1 : 0.85;
    const placeConf = instances.length ? 1 - Math.min(0.6, instances.reduce((s, x) => s + x.penalty, 0) / instances.length / 150) : 0;
    const confidence = Number((assetConf * dimsConf * placeConf * g.confidence).toFixed(2));
    if (conflict) itemWarnings.push(conflict);
    items.push({ key: input.key, productId: input.productId, name: input.name, role: input.role, quantityRequested: input.quantity, quantityPlaced: instances.length, dims: input.dims, fit, sizeConflict: conflict, instances, confidence, warnings: itemWarnings });
  }
  if (g.cameraSource === "assumed") warnings.push("Room scale estimated from a typical camera height (no ceiling line or door visible) — sizes are approximate.");
  return { anchor, items, warnings: [...warnings, ...g.warnings] };
}

type Cand = { mount: Instance["mount"]; X: number; Z: number; elev: number; zone: string; pref: number; orient?: Instance["orientation"]; supportKey?: string; supportRect?: Rect };

const WISH = "client's choice";
const placeWords = (p: Place, inputs: PlanInput[]) => p.to === "near" ? `next to ${inputs.find((i) => i.key === p.nearKey)?.name ?? "that piece"}` : p.to === "window" || p.to === "door" ? `next to the ${p.to}` : p.to === "corner" ? "in a corner" : p.to === "center" ? "in the middle" : p.to === "front" ? "closer to the camera" : p.to === "back" ? "further back" : `further ${p.to}`;

/** Spots that fulfil the client's wish, best first. The same rules as for every other spot decide which one is free. */
function wishSpots(place: Place, i: number, c: { g: RoomGeometry; anchor: { X: number; Z: number }; w: number; d: number; h: number; placed: Placed[]; cands: Cand[] }): Cand[] {
  const { g, w, d } = c, like = c.cands.find((x) => x.mount !== "surface"), out: Cand[] = [];
  const near = place.nearKey ? c.placed.filter((p) => p.key === place.nearKey) : [];
  if (place.to === "near") for (const x of c.cands) if (x.mount === "surface" && near.some((n) => x.supportKey === n.key + n.inst.index)) out.push({ ...x, zone: WISH, pref: 0 });
  if (!like || out.length) return out;
  const floor = like.mount === "floor", backZ = floor ? g.wallZ - d / 2 - 12 : like.mount === "wall" ? like.Z : g.wallZ - w / 2 - 20;
  const add = (X: number, Z: number, pref: number) => out.push({ ...like, X, Z: like.mount === "wall" ? like.Z : Z, zone: WISH, pref: Math.min(17, pref) });
  const at = (Z: number) => floorExtentAt(g, Z) ?? { Xl: -g.backWallWidthCm / 2, Xr: g.backWallWidthCm / 2 };
  const from = place.from?.[i] ?? place.from?.[0], steps = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  switch (place.to) {
    case "window":
    case "door": {
      const found = place.to === "window" ? [...g.obstacles.filter((o) => /window/.test(o.label)), ...(g.windows ?? [])].slice(0, 2) : [...g.obstacles.filter((o) => /door/.test(o.label)), ...(g.openings ?? [])].slice(0, 2);
      found.forEach((o, k) => {
        for (const back of floor ? [0, 30, 60, 100, 140] : [0]) {
          const Z = backZ - back, X = (px: number) => ((px - g.W / 2) * Z) / g.focalPx;
          // Beside it (either side); a low piece may also stand under the window.
          for (const gap of [10, 30, 50]) { const p = k * 4 + back / 20 + gap / 20; add(X(o.x) - w / 2 - gap, Z, p); add(X(o.x + o.w) + w / 2 + gap, Z, p); }
          // Under / in front of the window; a tall piece would cover the view, so beside it is better there.
          if (place.to === "window" && like.mount !== "wall") for (const part of [0.5, 0.25, 0.75, 0, 1]) add(X(o.x + o.w * part), Z, k * 4 + back / 20 + (c.h < 90 ? 1 : 6) + Math.abs(part - 0.5));
        }
      });
      break;
    }
    case "left":
    case "right": {
      const s = place.to === "left" ? -1 : 1, X0 = from?.X ?? c.anchor.X + s * 40, Z0 = from?.Z ?? c.anchor.Z;
      for (const k of [...steps, 9, 10, 11, 12, 14, 16, 18]) for (const dz of floor ? [0, 25, -25, 60] : [0]) add(X0 + s * (70 + k * 25), Z0 + dz, k * 0.9 + Math.abs(dz) / 25);
      break;
    }
    case "corner": {
      const e = at(backZ), spots = [e.Xl + w / 2 + 15, e.Xr - w / 2 - 15].sort((a, b) => Math.abs(a - (from?.X ?? 0)) - Math.abs(b - (from?.X ?? 0)));
      spots.forEach((X, k) => { for (const n of [0, 1, 2, 3]) add(X - Math.sign(X) * n * 15, backZ - n * 15, k * 3 + n * 2); });
      break;
    }
    case "center":
      for (const k of steps) for (const s of k ? [1, -1] : [1]) for (const dz of [0, 40, -40]) add(c.anchor.X + s * k * 20, c.anchor.Z + dz, k * 1.5 + Math.abs(dz) / 20);
      break;
    case "front":
    case "back": {
      const s = place.to === "front" ? -1 : 1, X0 = from?.X ?? c.anchor.X, Z0 = from?.Z ?? c.anchor.Z;
      for (const k of steps) for (const dx of [0, 25, -25]) add(X0 + dx, Math.min(backZ, Z0 + s * (60 + k * 20)), k + Math.abs(dx) / 25);
      break;
    }
    case "near":
      for (const n of near) for (const gap of [15, 30, 50]) for (const s of [1, -1]) for (const dz of floor ? [0, 20, -20] : [0]) {
        if (like.mount !== n.inst.mount) { if (gap === 15 && !dz) add(n.inst.X, n.inst.Z, 0); } // a mirror over the console, a lamp over the table
        else add(n.inst.X + s * ((n.w + w) / 2 + gap), n.inst.Z + dz, gap / 15 - 1 + Math.abs(dz) / 10);
      }
  }
  // No free place there: the piece stays where it was.
  if (from && floor) out.push({ ...like, X: from.X, Z: from.Z, zone: "same place", pref: 17.5 });
  return out;
}

/** Role-specific candidate positions in preference order (pref = small penalty for less ideal spots). */
function candidatesFor(role: string, i: number, c: { g: RoomGeometry; anchor: { X: number; Z: number }; aW: number; aD: number; w: number; d: number; h: number; placed: Placed[]; input: PlanInput; isAnchor: boolean; start: 1 | -1 }): Cand[] {
  const { g, anchor, aW, aD, w, d } = c;
  const out: Cand[] = [];
  const ext = (Z: number) => floorExtentAt(g, Z) ?? { Xl: -g.backWallWidthCm / 2, Xr: g.backWallWidthCm / 2 };
  const backZ = g.wallZ - d / 2 - 12, cornerZ = Math.min(backZ, g.nearZ + span(g) - d / 2 - 12);
  // Balance: the first unit of a piece goes to the visually lighter side of the group (footprint width × height of
  // what already stands there), the next unit mirrors it. Otherwise every product ends up on the left.
  const weight = c.placed.filter((p) => p.key !== c.input.key && p.inst.mount === "floor" && Math.abs(p.inst.X - anchor.X) > 15).reduce((s, p) => s + Math.sign(p.inst.X - anchor.X) * p.w * Math.max(30, p.h), 0);
  const first = weight < 0 ? 1 : weight > 0 ? -1 : c.start;
  const own = c.placed.filter((p) => p.key === c.input.key);
  const side = i === 0 ? first : i % 2 === 1 ? -Math.sign((own[own.length - 1]?.inst.X ?? 0) - anchor.X) || -first : first;
  // Only a seat may be turned to face the group: a mirrored pattern or handle is not the product that is sold.
  const orient: Instance["orientation"] = side > 0 && role === "seating" ? "mirrored" : "front";
  const floor = (X: number, Z: number, zone: string, pref: number, o: Instance["orientation"] = "front") => out.push({ mount: "floor", X, Z, elev: 0, zone, pref, orient: o });
  const nudges = (X: number, Z: number, zone: string, base: number, o: Instance["orientation"]) => {
    for (const [dx, dz, p] of [[0, 0, 0], [0, 25, 2], [0, -25, 3], [30 * -1, 0, 4], [30, 0, 4], [0, 60, 6], [60, 0, 7], [-60, 0, 7], [0, -60, 8]] as const) floor(X + dx, Z + dz, zone, base + p, o);
  };
  const tables = c.placed.filter((p) => ["coffee_table", "dining_table"].includes(p.role));
  const sides = c.placed.filter((p) => p.role === "side_table");
  switch (role) {
    case "coffee_table":
    case "dining_table": {
      if (c.isAnchor) {
        const off = i === 0 ? 0 : Math.ceil(i / 2) * (w + 15) * (i % 2 ? 1 : -1);
        nudges(anchor.X + off, anchor.Z, "centre", 0, "front");
      } else {
        // A second table (e.g. a coffee-table set next to a dining table) gets its own zone beside the group.
        const reach = aW / 2 + 110 + w / 2;
        nudges(anchor.X - reach, anchor.Z, "second group", 0, "front");
        nudges(anchor.X + reach, anchor.Z, "second group", 2, "front");
        nudges(anchor.X, anchor.Z - aD / 2 - 80 - d / 2, "in front of group", 8, "front");
      }
      break;
    }
    case "seating": {
      if (aW) {
        const ring = i < 2 ? 0 : 1;
        if (ring === 0) nudges(anchor.X + side * (aW / 2 + 35 + w / 2), anchor.Z, "beside table", 0, orient);
        // Behind the table, facing the camera; spread along X.
        const behindZ = anchor.Z + aD / 2 + 40 + d / 2;
        const k = i - 2;
        const slot = ring ? (k % 2 === 0 ? -1 : 1) * Math.ceil((k + 1) / 2) * (w + 12) - (k % 2 === 0 ? -1 : 1) * (w + 12) / 2 : 0;
        nudges(anchor.X + slot, behindZ, "behind table", ring ? 0 : 5, "front");
        nudges(anchor.X + side * (aW / 2 + 35 + w / 2 + (w + 15) * Math.floor(i / 2)), anchor.Z, "beside table", 10, orient);
      } else {
        const k = Math.ceil(i / 2) * (i % 2 ? 1 : -1);
        nudges(anchor.X + k * (w + 20), anchor.Z, "seating row", 0, i % 2 ? "mirrored" : "front");
      }
      break;
    }
    case "side_table": {
      const ref = tables[0];
      const refW = ref ? ref.w : aW;
      const seats = c.placed.filter((p) => p.role === "seating");
      const pair = Math.floor(i / 2);
      if (refW) nudges(anchor.X + side * (refW / 2 + 15 + w / 2 + pair * (w + 20)), anchor.Z, "flanking table", 0, orient);
      for (const s of seats.slice(0, 2)) nudges(s.inst.X + side * (s.w / 2 + 10 + w / 2), s.inst.Z, "beside seat", 5, orient);
      const e = ext(backZ);
      nudges(side < 0 ? e.Xl + w / 2 + 25 : e.Xr - w / 2 - 25, backZ, "against wall", 12, orient);
      break;
    }
    case "floor_lamp": {
      const pair = Math.floor(i / 2);
      if (aW) nudges(anchor.X + side * (aW / 2 + 45 + w / 2 + pair * 60), anchor.Z + 30, "framing table", 0, orient);
      for (const s of [...sides].sort((a, b) => side * (a.inst.X - b.inst.X)).slice(0, 1)) nudges(s.inst.X + side * (s.w / 2 + 20 + w / 2), s.inst.Z + 10, "beside side table", 5, orient);
      const e = ext(backZ);
      nudges(side < 0 ? e.Xl + w / 2 + 30 : e.Xr - w / 2 - 30, backZ, "corner", 8, orient);
      break;
    }
    case "planter":
    case "fountain": {
      // Corners first (back), then front corners, then along the side walls, then beside the group.
      const e = ext(cornerZ);
      const spots: [number, number, string][] = [
        [side < 0 ? e.Xl + w / 2 + 20 : e.Xr - w / 2 - 20, cornerZ, "back corner"],
        [side < 0 ? ext(g.nearZ + span(g) * 0.35).Xl + w / 2 + 20 : ext(g.nearZ + span(g) * 0.35).Xr - w / 2 - 20, g.nearZ + span(g) * 0.35, "side wall"],
        [side < 0 ? ext(g.nearZ + span(g) * 0.65).Xl + w / 2 + 20 : ext(g.nearZ + span(g) * 0.65).Xr - w / 2 - 20, g.nearZ + span(g) * 0.65, "side wall"],
        [anchor.X + side * ((aW || 120) / 2 + 110 + w / 2), anchor.Z + 30, "framing group"],
      ];
      const round = Math.floor(i / 2), twin = i % 2 ? own[own.length - 1]?.inst : undefined;
      // The second of a pair stands opposite the first one, wherever that ended up (a door may have moved it).
      if (twin) nudges(2 * anchor.X - twin.X, twin.Z, twin.zone, 0, orient);
      spots.forEach(([X, Z, zone], k) => nudges(X, Z, zone, Math.abs(k - round) * 6 + (twin ? 5 : 0), orient));
      break;
    }
    case "console":
    case "counter":
    case "fireplace": {
      nudges(anchor.X + (i ? side * Math.ceil(i / 2) * (w + 20) : 0), backZ, "against back wall", 0, "front");
      break;
    }
    case "wall_art":
    case "mirror":
    case "wall_light":
    case "sink":
    case "bathroom": {
      const basin = role === "sink" || role === "bathroom";
      if (basin && c.h >= PEDESTAL_CM) {
        for (const shift of Array.from({ length: 31 }, (_, n) => (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 20)) floor(anchor.X + (i ? side * Math.ceil(i / 2) * (w + 20) : 0) + shift, g.wallZ - d / 2 - 2, "against back wall", Math.abs(shift) / 30);
        break;
      }
      const center = role === "wall_light" ? 165 : basin ? 85 : 150;
      const elev = Math.max(0, center - c.h / 2);
      const gap = role === "wall_light" ? Math.max(aW, 120) / 2 + 40 : 15;
      // Wall lights flank the group; art / mirrors hang as a row centred over it.
      const nOnWall = Math.min(c.input.quantity, MAX_INSTANCES_RENDERED);
      const k = role === "wall_light" ? (i % 2 ? 1 : -1) * (gap + Math.floor(i / 2) * 60) : (i - (nOnWall - 1) / 2) * (w + gap);
      for (const shift of Array.from({ length: 45 }, (_, n) => (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 15)) out.push({ mount: "wall", X: anchor.X + k + shift, Z: g.wallZ - 1, elev, zone: "back wall", pref: Math.abs(shift) / 30, orient: "front" });
      break;
    }
    case "pendant_light":
    case "lighting": {
      const spacing = Math.max(w + 25, 60);
      const k = (i - (c.input.quantity - 1) / 2) * spacing;
      // Pendants over a dining table hang ~75 cm above its top; elsewhere their bottom stays at ~185 cm
      // (walking height). Never closer than 20 cm to the ceiling.
      const dining = tables.find((t) => t.role === "dining_table");
      const bottom = Math.min(g.ceilingHeightCm - 20 - c.h, role === "pendant_light" && dining ? Math.max(145, dining.h + 75) : 185);
      // Over the group; a little to the side when a ceiling fan or a fixture is already there.
      for (const dx of [0, 25, -25, 50, -50, 75, -75, 100, -100]) for (const dz of [0, 30, -30]) out.push({ mount: "ceiling", X: anchor.X + k + dx, Z: anchor.Z + dz, elev: bottom, zone: tables.length ? "above table" : "ceiling", pref: Math.abs(dz) / 15 + Math.abs(dx) / 15, orient: "front" });
      break;
    }
    case "decor":
    case "table_lamp": {
      const supports = role === "table_lamp" ? [...sides, ...tables] : [...tables, ...sides];
      supports.forEach((s, k) => {
        // Only on a top it actually fits on (an 80 cm piece never balances on a 40 cm side table).
        // A lamp shade may be as wide as the top: its foot is much smaller.
        if (!fitsOnTop({ w, d }, s, role === "table_lamp" ? 1 : 0.9)) return;
        const onTop = c.placed.filter((p) => p.inst.supportKey === s.key + s.inst.index).length;
        const offX = (onTop % 2 ? 1 : -1) * Math.ceil(onTop / 2) * (w + 6) + (role === "decor" && ["coffee_table", "dining_table"].includes(s.role) ? -s.w * 0.15 : 0);
        out.push({ mount: "surface", X: s.inst.X + offX, Z: s.inst.Z, elev: s.h, zone: `on ${s.role.replace(/_/g, " ")}`, pref: k * 3 + onTop * 2, orient: "front", supportKey: s.key + s.inst.index, supportRect: s.inst.rect });
      });
      nudges(anchor.X + side * ((aW || 100) / 2 + 60), anchor.Z + 40, "floor near group", 20, orient);
      break;
    }
    default:
      nudges(anchor.X + side * ((aW || 100) / 2 + 80 + w / 2), anchor.Z, "near group", 0, orient);
  }
  // Fallback for every floor piece: any free spot on the visible floor (40 cm grid), nearest to the group first.
  // The preferred spots above win whenever they are free; this only stops pieces from piling up in a small room.
  if (out.some((x) => x.mount === "floor")) {
    for (let Z = g.nearZ + d / 2 + 10; Z <= g.wallZ - d / 2 - 10; Z += 40) {
      const e = ext(Z);
      for (let X = e.Xl + w / 2 + 10; X <= e.Xr - w / 2 - 10; X += 40) {
        // Keep the view onto the group clear: spots between the camera and the group cost more, and so does the
        // centre line straight behind it (that is where the eye goes — wall art, the back of the group).
        const blocksView = Z < anchor.Z - aD / 2 && Math.abs(X - anchor.X) < Math.max(aW, 100) / 2 + 80;
        const focalAxis = Z > anchor.Z + aD / 2 && Math.abs(X - anchor.X) < Math.max(aW, 80) / 2 + w / 2;
        out.push({ mount: "floor", X, Z, elev: 0, zone: "free floor", pref: 30 + Math.hypot(X - anchor.X, Z - anchor.Z) / 40 + (blocksView ? 40 : Z < anchor.Z - aD / 2 ? 10 : 0) + (focalAxis ? 12 : 0), orient });
      }
    }
  }
  return out;
}

const span = (g: RoomGeometry) => Math.min(STAGE_CM, g.wallZ - g.nearZ);

function buildInstance(g: RoomGeometry, input: PlanInput, c: Cand, index: number): Instance | null {
  const d = input.dims.depthCm ?? 45, w = input.dims.widthCm ?? 50;
  let Zfront = c.Z;
  if (c.mount === "floor") Zfront = c.Z - d / 2;
  if (Zfront < g.nearZ * 0.85 || c.Z <= 10) return null;
  const pxPerCm = g.focalPx / Zfront;
  const base = pointAt(g, c.X, Zfront, c.elev);
  return {
    index,
    mount: c.mount,
    zone: c.zone,
    X: c.X,
    Z: c.Z,
    elevationCm: c.elev,
    orientation: c.orient ?? "front",
    rect: { x: base.x, y: base.y, w: 0, h: 0 },
    baseY: base.y,
    pxPerCm,
    footprint: c.mount === "floor" ? { x0: c.X - w / 2, x1: c.X + w / 2, z0: c.Z - d / 2, z1: c.Z + d / 2 } : null,
    supportKey: c.supportKey,
    penalty: 0,
  };
}

/** Pixel rectangle from the base point: floor/surface items stand on it, wall items are centred, pendants hang. */
function finishRect(g: RoomGeometry, inst: Instance, s: { w: number; h: number }, role: string) {
  const x = Math.round(inst.rect.x - s.w / 2);
  if (inst.mount === "ceiling") {
    // Hanging: bottom of the lamp at `elevationCm` above the floor.
    const bottom = pointAt(g, inst.X, inst.Z, inst.elevationCm).y;
    inst.rect = { x, y: Math.round(bottom - s.h), w: s.w, h: s.h };
    inst.baseY = bottom;
  } else if (inst.mount === "wall") {
    // elevation = bottom edge height on the wall
    inst.rect = { x, y: Math.round(inst.baseY - s.h), w: s.w, h: s.h };
  } else {
    inst.rect = { x, y: Math.round(inst.baseY - s.h), w: s.w, h: s.h };
  }
  void role;
}

const grown = (r: Rect, f: number): Rect => ({ x: r.x - r.w * f, y: r.y - r.h * f, w: r.w * (1 + 2 * f), h: r.h * (1 + 2 * f) });

function rectOverlap(a: Rect, b: { x: number; y: number; w: number; h: number }) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

export type Validation = { ok: boolean; score: number; checks: { name: string; ok: boolean; detail: string }[]; warnings: string[] };

/** Post-placement checks (shown to the user when something is off). */
export function validatePlan(g: RoomGeometry, plan: PlacementPlan, inputs: PlanInput[]): Validation {
  const checks: Validation["checks"] = [];
  const warnings: string[] = [];
  for (const it of plan.items) {
    const want = Math.min(it.quantityRequested, MAX_INSTANCES_RENDERED);
    const countOk = it.quantityPlaced === want;
    checks.push({ name: `${it.name}: quantity`, ok: countOk, detail: `${it.quantityPlaced}/${it.quantityRequested} placed` });
    if (!countOk) warnings.push(`${it.name}: only ${it.quantityPlaced} of ${it.quantityRequested} could be placed in the visible free space.`);
    for (const inst of it.instances) {
      const hFrac = inst.rect.h / g.H;
      if (hFrac < 0.035 && !["decor", "wall_light"].includes(it.role)) warnings.push(`${it.name}: renders very small (${Math.round(inst.rect.h)} px) — it is ${Math.round(it.dims.heightCm ?? 0)} cm tall and far from the camera.`);
      if (hFrac > 0.92) warnings.push(`${it.name}: very large in the picture — check its catalog size.`);
      if (inst.mount === "floor") {
        const y = Math.min(g.H - 1, Math.round(inst.baseY) + 2), x = Math.min(g.W - 1, Math.max(0, Math.round(inst.rect.x + inst.rect.w / 2)));
        let grounded = false;
        for (let dy = -4; dy <= 8 && !grounded; dy += 2) for (let dx = -8; dx <= 8 && !grounded; dx += 4) {
          const yy = Math.min(g.H - 1, Math.max(0, y + dy)), xx = Math.min(g.W - 1, Math.max(0, x + dx));
          if (g.floorMask[yy * g.W + xx] || yy >= g.floorY) grounded = true;
        }
        checks.push({ name: `${it.name} #${inst.index + 1}: floor contact`, ok: grounded, detail: `base row ${Math.round(inst.baseY)}` });
        if (!grounded) warnings.push(`${it.name}: base may not sit on visible floor.`);
      }
      if (inst.penalty >= 100) warnings.push(`${it.name}: overlaps another piece (room too small for all items).`);
      if (inst.mount === "surface" && inst.supportKey) {
        // Decor about as wide as the table it stands on usually means a catalog size typo (e.g. mm vs cm).
        const support = plan.items.flatMap((x) => x.instances.map((i) => ({ x, i }))).find(({ x, i }) => x.key + i.index === inst.supportKey);
        const sw = support?.x.dims.widthCm, w = it.dims.widthCm;
        if (support && sw && w && w > sw * 0.7) warnings.push(`${it.name}: ${Math.round(w)} cm wide on a ${Math.round(sw)} cm ${support.x.name} — very large for a table piece, check its catalog size.`);
      }
    }
    const input = inputs.find((x) => x.key === it.key);
    if (input?.asset?.status === "ambiguous") warnings.push(`${it.name}: source photo is ambiguous (${input.asset.classification.replace(/_/g, " ")}) — the isolated object may not be exact.`);
    if (it.dims.approximate) warnings.push(`${it.name}: no dimensions in the catalog — typical size used.`);
    warnings.push(...it.warnings.map((w) => `${it.name}: ${w}`));
  }
  const total = plan.items.reduce((s, it) => s + it.confidence, 0) / Math.max(1, plan.items.length);
  return { ok: checks.every((c) => c.ok) && warnings.length === 0, score: Number(total.toFixed(2)), checks, warnings: [...new Set([...plan.warnings, ...warnings])] };
}
