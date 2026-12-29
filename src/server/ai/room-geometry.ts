/**
 * ROOM ANALYSIS — geometry of the client's photo in real-world units
 * ==================================================================
 * Camera model (level pinhole camera, the usual case for room photos):
 *   - a floor point at image row y is at distance  Z = f · h / (y − y_h)
 *   - an object of real height Hcm standing there spans  Hcm · (y − y_h) / h  pixels
 *     (h = camera height above the floor, y_h = horizon row, f = focal length in px)
 * So once y_h and h are known, every product's on-image size follows from its catalog size.
 *
 * How they are estimated:
 *   1. Depth Anything V2 gives relative inverse depth. On a flat floor it changes linearly with the row;
 *      on the back wall it is constant down each column → the floor/wall junction row (floorY).
 *      An edge detector refines that row when both agree.
 *   2. The ceiling behaves like the floor (linear, opposite slope). The ratio of the two slopes equals
 *      (ceilingHeight − h)/h, which gives the camera height h; with the floor and ceiling junction rows it
 *      gives the horizon y_h. Ceiling height is assumed to be 270 cm (typical apartment).
 *      Without a visible ceiling, h = 140 cm and y_h are assumed and the result is marked "assumed".
 *   3. Floor mask = pixels that fit the floor depth plane and connect to the bottom of the photo. Side
 *      walls and furniture deviate from the plane and are excluded. Protruding regions = occupied space.
 *   4. Doors, windows and existing furniture are also detected by name (Grounding DINO). A door's bottom edge
 *      confirms the floor line and its height (~205 cm) gives scale when the ceiling is not visible.
 *   5. Sanity checks (back-wall width 1.8–11 m) adjust implausible scales and lower confidence.
 */
import type { RoomSizes } from "@/lib/room-fit";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { env as appEnv } from "@/config/env";
import { detect } from "./detect";
import { denseFeatures, denseFeaturesReady, patchCos } from "./dense-features";
import { depthModel, tf } from "./vision-models";

export type RoomObstacle = { label: string; x: number; y: number; w: number; h: number; source: "detector" | "depth" };

export type RoomGeometry = {
  W: number;
  H: number;
  floorY: number;
  ceilingY: number | null;
  horizonY: number;
  cameraHeightCm: number;
  ceilingHeightCm: number;
  focalPx: number;
  /** confirmed = the client measured a length, device = measured by a phone with AR or a depth sensor, depth_model = estimated from
   *  the photo by the optional depth model, reference = estimated from the wall height or a door, assumed = typical camera height */
  cameraSource: "confirmed" | "device" | "depth_model" | "reference" | "assumed";
  floorMask: Uint8Array; // 1 = visible, unoccupied floor
  floorRows: { y: number; xl: number; xr: number }[]; // free-floor extent per row (floorY..H-1)
  obstacles: RoomObstacle[];
  /** What stands in the room already (chairs, desks, bags …), one byte per 14-px-model patch: 1 = taken. */
  taken?: { cols: number; rows: number; v: Uint8Array };
  /** Wall cells (`wallGrid` px, rows 0..floorY) whose depth is clearly nearer than the wall: something stands there. */
  wallBusy?: Uint8Array;
  wallGrid?: number;
  /** Per 16-px cell above the floor line: how much of it is NOT plain wall (0–100) — windows, doors, frames, pictures. */
  wallDetail?: Uint8Array;
  /** Doors and floor-length glass seen in the photo: the floor in front of them stays free. */
  openings?: { x: number; y: number; w: number; h: number }[];
  /** Windows (or one large picture) seen on the wall, largest first — used for "put it next to the window". */
  windows?: { x: number; y: number; w: number; h: number }[];
  backWallWidthCm: number;
  nearZ: number; // floor distance at the bottom edge (cm)
  wallZ: number; // distance of the back wall (cm)
  confidence: number;
  method: string;
  warnings: string[];
};

const CEILING_CM = 270;
const DEFAULT_CAMERA_CM = 140;
const HFOV_DEG = 65; // typical phone main camera (only used for front–back distances)

// ---------- projection helpers (all pure) ----------
export const ppcAt = (g: Pick<RoomGeometry, "horizonY" | "cameraHeightCm">, y: number) => Math.max(0.05, (y - g.horizonY) / g.cameraHeightCm);
export const floorToImage = (g: RoomGeometry, X: number, Z: number) => ({ x: g.W / 2 + (X * g.focalPx) / Z, y: g.horizonY + (g.focalPx * g.cameraHeightCm) / Z });
export const imageToFloor = (g: RoomGeometry, x: number, y: number) => {
  const dy = Math.max(1, y - g.horizonY);
  return { X: ((x - g.W / 2) * g.cameraHeightCm) / dy, Z: (g.focalPx * g.cameraHeightCm) / dy };
};
/** Image point of something `heightCm` above the floor at floor position (X, Z). */
export const pointAt = (g: RoomGeometry, X: number, Z: number, heightCm: number) => ({ x: g.W / 2 + (X * g.focalPx) / Z, y: g.horizonY + (g.focalPx * (g.cameraHeightCm - heightCm)) / Z });
/** Free floor extent (cm) at depth Z, from the floor mask. */
export function floorExtentAt(g: RoomGeometry, Z: number): { Xl: number; Xr: number } | null {
  const y = Math.round(g.horizonY + (g.focalPx * g.cameraHeightCm) / Z);
  const row = g.floorRows.find((r) => r.y === Math.min(g.H - 1, Math.max(g.floorY, y)));
  if (!row || row.xr <= row.xl) return null;
  return { Xl: imageToFloor(g, row.xl, row.y).X, Xr: imageToFloor(g, row.xr, row.y).X };
}

/**
 * Geometry from known lines (pure; used by tests and as a fallback): floor visible below `floorY` minus the
 * given obstacles, level camera `cameraHeightCm` above the floor with its horizon at `horizonY`.
 */
export function geometryFromLines(p: { W: number; H: number; floorY: number; horizonY: number; cameraHeightCm?: number; obstacles?: RoomObstacle[] }): RoomGeometry {
  const { W, H, floorY, horizonY } = p;
  const floorMask = new Uint8Array(W * H);
  for (let y = floorY; y < H; y++) for (let x = 0; x < W; x++) floorMask[y * W + x] = 1;
  for (const o of p.obstacles ?? []) if (!/door|window/.test(o.label)) {
    for (let y = Math.max(floorY, Math.round(o.y)); y < Math.min(H, Math.round(o.y + o.h)); y++) for (let x = Math.max(0, Math.round(o.x)); x < Math.min(W, Math.round(o.x + o.w)); x++) floorMask[y * W + x] = 0;
  }
  const floorRows: RoomGeometry["floorRows"] = [];
  for (let y = floorY; y < H; y++) {
    let xl = -1, xr = -1;
    for (let x = 0; x < W; x++) if (floorMask[y * W + x]) {
      if (xl < 0) xl = x;
      xr = x;
    }
    floorRows.push({ y, xl: Math.max(0, xl), xr: Math.max(0, xr) });
  }
  const g: RoomGeometry = {
    W, H, floorY, ceilingY: null, horizonY, cameraHeightCm: p.cameraHeightCm ?? DEFAULT_CAMERA_CM, ceilingHeightCm: CEILING_CM,
    focalPx: W / 2 / Math.tan((HFOV_DEG / 2) * (Math.PI / 180)), cameraSource: "reference", floorMask, floorRows, obstacles: p.obstacles ?? [],
    backWallWidthCm: 0, nearZ: 0, wallZ: 0, confidence: 0.75, method: "given lines", warnings: [],
  };
  g.backWallWidthCm = Math.round((W * g.cameraHeightCm) / Math.max(1, floorY - horizonY));
  g.nearZ = imageToFloor(g, W / 2, H - 1).Z;
  g.wallZ = imageToFloor(g, W / 2, floorY).Z;
  return g;
}

// ---------- small numeric helpers ----------
function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)]!;
}
function fitLine(ys: number[], vs: number[]): { a: number; b: number; resid: number } {
  const n = ys.length;
  if (n < 3) return { a: 0, b: vs[0] ?? 0, resid: 1 };
  const my = ys.reduce((s, v) => s + v, 0) / n, mv = vs.reduce((s, v) => s + v, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (ys[i]! - my) * (vs[i]! - mv);
    den += (ys[i]! - my) ** 2;
  }
  const a = den ? num / den : 0, b = mv - a * my;
  const resid = Math.sqrt(ys.reduce((s, y, i) => s + (vs[i]! - (a * y + b)) ** 2, 0) / n);
  return { a, b, resid };
}

/** Strongest long horizontal edge between rows [y0, y1) in the central columns; returns row + strength. */
async function horizontalEdge(img: Buffer, W: number, H: number, y0: number, y1: number): Promise<{ y: number; strength: number; coverage: number }> {
  const g = await sharp(img).greyscale().resize(W, H).raw().toBuffer();
  let best = Math.round((y0 + y1) / 2), bestScore = 0, bestCov = 0;
  for (let y = Math.max(1, y0); y < Math.min(H - 1, y1); y++) {
    let score = 0, cov = 0;
    for (let x = Math.round(W * 0.2); x < Math.round(W * 0.8); x++) {
      const d = Math.abs(g[(y + 1) * W + x]! - g[(y - 1) * W + x]!);
      score += d;
      if (d > 6) cov++;
    }
    if (score > bestScore) {
      bestScore = score;
      best = y;
      bestCov = cov;
    }
  }
  // coverage = share of the central columns crossed by the edge (a wall/ceiling line spans them all,
  // a window frame or a picture only a part).
  return { y: best, strength: bestScore / (W * 0.6), coverage: bestCov / (W * 0.6) };
}

/** True when the band just below row y0 has the same colour as the floor below row y1 (one continuous surface). */
async function sameSurface(img: Buffer, W: number, H: number, y0: number, y1: number): Promise<boolean> {
  const px = await sharp(img).removeAlpha().resize(W, H).raw().toBuffer();
  const mean = (a: number, b: number) => {
    const s: [number, number, number] = [0, 0, 0];
    let n = 0;
    for (let y = Math.max(0, a); y < Math.min(H, b); y += 2) for (let x = Math.round(W * 0.2); x < Math.round(W * 0.8); x += 4) {
      const i = (y * W + x) * 3;
      s[0] += px[i]!; s[1] += px[i + 1]!; s[2] += px[i + 2]!;
      n++;
    }
    return s.map((v) => v / Math.max(1, n));
  };
  const above = mean(y0 + 3, Math.min(y1 - 2, y0 + 3 + Math.round(H * 0.04)));
  const below = mean(y1 + 2, y1 + 2 + Math.round(H * 0.04));
  return Math.hypot(above[0]! - below[0]!, above[1]! - below[1]!, above[2]! - below[2]!) < 22;
}

/** Relative inverse depth (0..1, larger = closer) at the photo's size. */
export async function depthMap(room: Buffer, W: number, H: number): Promise<Float32Array | null> {
  try {
    const t = await tf();
    const pipe = await depthModel();
    const raw = await t.RawImage.fromBlob(new Blob([new Uint8Array(room)]));
    const out = await pipe(raw);
    const pd = out.predicted_depth;
    const [ph, pw] = pd.dims as number[];
    const src = pd.data as Float32Array;
    let lo = Infinity, hi = -Infinity;
    for (const v of src) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const d = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const sy = Math.min(ph! - 1, Math.floor((y * ph!) / H)), sx = Math.min(pw! - 1, Math.floor((x * pw!) / W));
      d[y * W + x] = (src[sy * pw! + sx]! - lo) / Math.max(1e-6, hi - lo);
    }
    return d;
  } catch {
    return null;
  }
}

/**
 * What stands in the room already. The depth map misses thin and low things (chair legs, a bin, a bag), so every patch
 * of the picture is compared with patches that are certainly floor and certainly plain wall (DINOv2 features): below
 * the floor line, what looks like neither is an object, and what continues upwards from it belongs to it. Side walls and
 * objects are taken out of `floorMask`; sun and glare on the floor stay floor (flat, and nothing rises from them).
 */
async function measureTaken(room: Buffer, depth: Float32Array | null, W: number, H: number, fy: number, pxPerCm: number, floorMask: Uint8Array): Promise<RoomGeometry["taken"]> {
  if (!denseFeaturesReady() || !depth) return undefined;
  const f = await denseFeatures(room, W >= H ? 5 : Math.max(2, Math.round((5 * W) / H)), W >= H ? Math.max(2, Math.round((5 * H) / W)) : 5);
  const { cols, rows } = f, n = cols * rows, pw = W / cols, ph = H / rows, first = Math.ceil(fy / ph);
  const px = (i: number) => Math.min(W - 1, Math.round(((i % cols) + 0.5) * pw)), py = (i: number) => Math.min(H - 1, Math.round((Math.floor(i / cols) + 0.5) * ph));
  const detail = await measureWallDetail(room, W, H, fy), dcols = Math.ceil(W / DETAIL_CELL);
  const thin = (a: number[], max: number) => { const k = Math.max(1, a.length / max); return Array.from({ length: Math.min(a.length, max) }, (_, i) => a[Math.floor(i * k)]!); };
  const near: number[] = [], walls: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = px(i), y = py(i), q = i % cols;
    if (y > fy + (H - fy) * 0.45 && q > cols * 0.12 && q < cols * 0.88 && floorMask[y * W + x]) near.push(i);
    if (y < fy - 10 && y > fy * 0.25 && (detail[Math.floor(y / DETAIL_CELL) * dcols + Math.floor(x / DETAIL_CELL)] ?? 100) < 8) walls.push(i);
  }
  if (near.length < 30) return undefined;
  // The most typical 60 % of the near floor: a rug's edge or a foot in front must not count as floor.
  const some = thin(near, 220);
  const floors = some.map((i) => { const s = some.map((j) => patchCos(f, i, f, j)).sort((a, b) => b - a); return { i, t: s[s.length >> 1]! }; }).sort((a, b) => b.t - a.t).slice(0, Math.ceil(some.length * 0.6)).map((x) => x.i);
  const like = (i: number, set: number[]) => { const s = set.map((j) => patchCos(f, i, f, j)).sort((a, b) => b - a); return s.length > 9 ? (s[1]! + s[3]! + s[5]!) / 3 : 0; };
  const wallSet = thin(walls, 160);
  const FLOOR = 1, WALL = 2, OBJECT = 3;
  const cls = new Uint8Array(n);
  for (let i = 0; i < n; i++) cls[i] = i < first * cols ? (like(i, wallSet) < 0.45 ? OBJECT : WALL) : like(i, floors) >= 0.45 ? FLOOR : like(i, wallSet) > 0.5 ? WALL : OBJECT;
  // Depth of the floor in every row, to tell an object from a patch of sun.
  const rowDepth = Array.from({ length: rows }, (_, r) => { const v: number[] = []; for (let q = 0; q < cols; q++) if (r >= first && cls[r * cols + q] === FLOOR) v.push(depth[py(r * cols + q) * W + px(r * cols + q)]!); return v.length > 4 ? v.sort((a, b) => a - b)[v.length >> 1]! : NaN; });
  const flood = (from: number[], kind: number, ok: (i: number) => boolean, seen: Uint8Array) => {
    const part: number[] = [], st = from.filter((i) => !seen[i]);
    for (const i of st) seen[i] = 1;
    while (st.length) {
      const i = st.pop()!, q = i % cols;
      part.push(i);
      for (const j of [q > 0 ? i - 1 : -1, q < cols - 1 ? i + 1 : -1, i - cols, i + cols]) if (j >= 0 && j < n && !seen[j] && cls[j] === kind && ok(j)) { seen[j] = 1; st.push(j); }
    }
    return part;
  };
  const v = new Uint8Array(n), seen = new Uint8Array(n), up = new Uint8Array(n), notFloor: number[] = [];
  const below = (i: number) => i >= first * cols;
  for (let i = first * cols; i < n; i++) {
    if (seen[i] || cls[i] === FLOOR) continue;
    const part = flood([i], cls[i]!, below, seen);
    const joins = part.filter((j) => j < (first + 1) * cols).map((j) => j - cols);
    if (cls[i] === WALL) { if (part.length >= 6 && (joins.some((j) => cls[j] === WALL) || part.some((j) => j % cols === 0 || j % cols === cols - 1))) notFloor.push(...part); continue; }
    if (part.length < 6) continue;
    const dev = part.map((j) => depth[py(j) * W + px(j)]! - rowDepth[Math.floor(j / cols)]!).filter((d) => !Number.isNaN(d)).sort((a, b) => a - b), rises = dev.length ? dev[dev.length >> 1]! : 0;
    const above = flood(joins.filter((j) => cls[j] === OBJECT), OBJECT, (j) => !below(j), up);
    if (rises < 0.03 && above.length < 4) { for (const j of part) v[j] = LYING; continue; }
    notFloor.push(...part);
    // Doors and glass reach far above eye height, a chest of drawers or a desk does not.
    const rowsUp = above.map((j) => Math.floor(j / cols)).sort((x, y) => x - y), cm = (row: number | undefined) => (row === undefined ? 0 : (fy - row * ph) / pxPerCm);
    const body = cm(rowsUp[Math.floor(rowsUp.length * 0.15)]); // without a plant or a lamp that stands on top of it
    const kind = rowsUp.length && body < SKIRTING_CM ? LYING : body < FURNITURE_CM && cm(rowsUp[0]) < FURNITURE_CM + 40 ? SOLID : TAKEN;
    for (const j of part) v[j] = kind;
    for (const j of above) v[j] = kind;
  }
  for (const i of notFloor) {
    const x0 = Math.floor((i % cols) * pw), y0 = Math.max(fy, Math.floor(Math.floor(i / cols) * ph));
    for (let y = y0; y < Math.min(H, Math.ceil((Math.floor(i / cols) + 1) * ph)); y++) for (let x = x0; x < Math.min(W, Math.ceil(x0 + pw)); x++) floorMask[y * W + x] = 0;
  }
  return { cols, rows, v };
}

/** Kinds of `taken` patches: something in or on the wall (glass, a door) or not sure; furniture; something flat on the floor (toys, a mat, sun). */
const TAKEN = 1, SOLID = 2, LYING = 3, FURNITURE_CM = 160, SKIRTING_CM = 15;

/** Share of a rectangle that would hide things standing in the room (windows and doors have their own rules). */
export function takenShare(g: Pick<RoomGeometry, "W" | "H" | "taken" | "windows" | "openings">, r: { x: number; y: number; w: number; h: number }): number {
  const t = g.taken;
  if (!t || r.w <= 0 || r.h <= 0) return 0;
  const pw = g.W / t.cols, ph = g.H / t.rows, open = g.openings ?? [], clear = [...(g.windows ?? []), ...open];
  const under = (list: Box[], x: number, y: number) => list.some((o) => x > o.x - o.w * 0.1 && x < o.x + o.w * 1.1 && y > o.y);
  let hit = 0, all = 0;
  for (let gy = Math.max(0, Math.floor(r.y / ph)); gy < Math.min(t.rows, Math.ceil((r.y + r.h) / ph)); gy++) for (let gx = Math.max(0, Math.floor(r.x / pw)); gx < Math.min(t.cols, Math.ceil((r.x + r.w) / pw)); gx++) {
    const x = (gx + 0.5) * pw, y = (gy + 0.5) * ph;
    all++;
    const kind = t.v[gy * t.cols + gx]!;
    if (!kind || under(open, x, y)) continue; // seen through a door or glass
    if (kind === LYING) hit += 0.25; // walked over rather than walked around, but a clean spot is better
    else if (kind === SOLID || !under(clear, x, y)) hit++;
  }
  return all ? hit / all : 0;
}

/** Bump when the analysis changes: cached results from an older analysis are then recomputed. */
const GEOMETRY_VERSION = 11;

/**
 * Room analysis, cached per room photo + render size (storage/room-analysis). The same photo always gives the same
 * result, so a re-render or a second design for the same room skips the depth model and the detector.
 */
export async function analyzeRoom(roomJpeg: Buffer, size: { width: number; height: number }, opts: { detectObjects?: boolean } = {}): Promise<RoomGeometry> {
  const g = await analyzeRoomCached(roomJpeg, size, opts);
  const wallDetail = await measureWallDetail(roomJpeg, g.W, g.H, g.floorY);
  const openings = findOpenings({ ...g, wallDetail });
  // An opening was measured deeper than the wall, so nothing stands there; a "window" may be the front of a chest of drawers.
  const inside = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)) > a.w * a.h * 0.5;
  const windows = findWindows({ ...g, wallDetail, openings }).filter((w) => openings.some((o) => inside(w, o)) || solidShare(g, w) < 0.35);
  return { ...g, wallDetail, openings, windows };
}

type Box = { x: number; y: number; w: number; h: number };

/** Share of a wall area in front of which furniture stands (a chest of drawers is no window). */
export function solidShare(g: Pick<RoomGeometry, "W" | "H" | "taken">, r: Box): number {
  const t = g.taken;
  if (!t) return 0;
  const pw = g.W / t.cols, ph = g.H / t.rows;
  let hit = 0, all = 0;
  for (let gy = Math.max(0, Math.floor(r.y / ph)); gy < Math.min(t.rows, Math.ceil((r.y + r.h) / ph)); gy++) for (let gx = Math.max(0, Math.floor(r.x / pw)); gx < Math.min(t.cols, Math.ceil((r.x + r.w) / pw)); gx++) { all++; if (t.v[gy * t.cols + gx] === SOLID) hit++; }
  return all ? hit / all : 0;
}

/**
 * Doors and floor-length glass, from the plain-wall map: something that is not wall from the floor up to about door
 * height, either wide enough to walk through or as two door posts with a top edge between them.
 */
export function findOpenings(g: Pick<RoomGeometry, "W" | "floorY" | "horizonY" | "cameraHeightCm" | "wallDetail">): { x: number; y: number; w: number; h: number }[] {
  const d = g.wallDetail, C = DETAIL_CELL, ppc = ppcAt(g, g.floorY);
  if (!d) return [];
  const cols = Math.ceil(g.W / C), rows = Math.floor(d.length / cols), busy = (gx: number, gy: number) => d[gy * cols + gx]! >= 25;
  const bottom = rows - 1 - Math.ceil((12 * ppc) / C), top = Math.max(0, Math.round((g.floorY - 165 * ppc) / C));
  if (bottom - top < 3) return [];
  const posts: { a: number; b: number }[] = [];
  for (let gx = 0; gx < cols; gx++) {
    let n = 0;
    for (let gy = top; gy <= bottom; gy++) if (busy(gx, gy)) n++;
    if (n / (bottom - top + 1) < 0.8) continue;
    const last = posts[posts.length - 1];
    if (last && gx - last.b <= 1) last.b = gx; else posts.push({ a: gx, b: gx });
  }
  const cm = (a: number, b: number) => ((b - a + 1) * C) / ppc;
  const box = (a: number, b: number) => ({ x: a * C, y: top * C, w: (b - a + 1) * C, h: g.floorY - top * C });
  const out = posts.filter((p) => cm(p.a, p.b) >= 60).map((p) => box(p.a, p.b));
  for (let i = 1; i < posts.length; i++) {
    const l = posts[i - 1]!, r = posts[i]!, wide = cm(l.a, r.b);
    if (wide < 65 || wide > 150) continue;
    // A top edge somewhere between 165 and 290 cm joins the two posts (the scale is an estimate).
    let joined = false;
    for (let gy = Math.max(0, Math.round((g.floorY - 290 * ppc) / C)); gy <= top && !joined; gy++) {
      let n = 0;
      for (let gx = l.a; gx <= r.b; gx++) if (busy(gx, gy)) n++;
      joined = n / (r.b - l.a + 1) >= 0.75;
    }
    if (joined) out.push(box(l.a, r.b));
  }
  return out;
}

/**
 * The client measured the room: the whole scene is rescaled to the real size (one photo fixes the shape of the room, a
 * single known length fixes its size). The wall width wins; the ceiling height alone also gives the scale.
 */
export function applyMeasurements(g: RoomGeometry, m: { wall_width_cm?: number | null; ceiling_height_cm?: number | null; source?: "confirmed" | "device" } | null | undefined): RoomGeometry {
  if (!m?.wall_width_cm && !m?.ceiling_height_cm) return g;
  const seenHeight = g.ceilingY === null ? null : (g.floorY - g.ceilingY) / ppcAt(g, g.floorY);
  const k = m.wall_width_cm ? m.wall_width_cm / g.backWallWidthCm : seenHeight ? m.ceiling_height_cm! / seenHeight : 1;
  if (!(k > 0.4 && k < 2.5)) return { ...g, warnings: [...g.warnings, "Placement: the room size you entered does not fit this photo, so the estimate was kept — please check the numbers."] };
  return { ...g, cameraHeightCm: g.cameraHeightCm * k, nearZ: g.nearZ * k, wallZ: g.wallZ * k, backWallWidthCm: Math.round(g.backWallWidthCm * k), ceilingHeightCm: m.ceiling_height_cm ?? g.ceilingHeightCm * (seenHeight ? k : 1),
    cameraSource: m.source ?? "confirmed", confidence: Math.max(g.confidence, 0.95), method: `${g.method}; ${m.source === "device" ? "measured by the client's device" : "the client's measurements"}`, warnings: g.warnings.filter((w) => !/scale|implausible/i.test(w)) };
}

/** The room's size for people: where it comes from is always part of it. */
export function roomSizes(g: RoomGeometry): RoomSizes {
  return { source: g.cameraSource === "confirmed" || g.cameraSource === "device" ? g.cameraSource : "estimated", wall_width_cm: Math.round(g.backWallWidthCm), depth_cm: Math.round(g.wallZ - Math.min(g.nearZ, g.wallZ * 0.5)), ceiling_height_cm: Math.round(g.ceilingHeightCm) };
}

/** Windows: floor-length glass, or a large part of the wall between sill and lintel height that is not plain wall and not a door. */
export function findWindows(g: Pick<RoomGeometry, "W" | "floorY" | "horizonY" | "cameraHeightCm" | "wallDetail" | "openings">): { x: number; y: number; w: number; h: number }[] {
  const d = g.wallDetail, C = DETAIL_CELL, ppc = ppcAt(g, g.floorY), openings = g.openings ?? [];
  if (!d) return [];
  const cols = Math.ceil(g.W / C), rows = Math.floor(d.length / cols);
  const rowAt = (cm: number) => Math.min(rows, Math.max(0, Math.round((g.floorY - cm * ppc) / C))), top = rowAt(225), bottom = rowAt(45);
  const doorAt = (gx: number) => openings.some((o) => gx * C + C > o.x && gx * C < o.x + o.w);
  const out = openings.filter((o) => o.w / ppc >= 130).map((o) => ({ ...o }));
  let run: { a: number; b: number } | null = null;
  for (let gx = 0; gx <= cols; gx++) {
    let n = 0;
    if (gx < cols && !doorAt(gx)) for (let gy = top; gy < bottom; gy++) if (d[gy * cols + gx]! >= 25) n++;
    if (n >= (bottom - top) * 0.45) { run = run ? { a: run.a, b: gx } : { a: gx, b: gx }; continue; }
    if (run && (run.b - run.a + 1) * C >= 60 * ppc) out.push({ x: run.a * C, y: top * C, w: (run.b - run.a + 1) * C, h: (bottom - top) * C });
    run = null;
  }
  return out.sort((a, b) => b.w - a.w);
}

export const DETAIL_CELL = 16;
/**
 * Where the wall is plain, read from the photo itself (no model): a cell is plain when it has the wall's colour and no
 * edges. The wall colour is taken per side of the picture, because side walls are lit differently from the back wall.
 */
export async function measureWallDetail(roomJpeg: Buffer, W: number, H: number, floorY: number): Promise<Uint8Array> {
  const px = await sharp(roomJpeg).rotate().resize(W, H, { fit: "cover" }).blur(0.8).removeAlpha().raw().toBuffer();
  const C = DETAIL_CELL, cols = Math.ceil(W / C), rows = Math.max(1, Math.ceil(floorY / C));
  const lum = (i: number) => px[i * 3]! * 0.299 + px[i * 3 + 1]! * 0.587 + px[i * 3 + 2]! * 0.114;
  type Cell = { edge: number; l: number; r: number; b: number };
  const cells: Cell[] = [];
  for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < cols; gx++) {
    let edge = 0, n = 0, l = 0, r = 0, b = 0;
    for (let y = gy * C; y < Math.min(H - 1, gy * C + C); y++) for (let x = gx * C; x < Math.min(W - 1, gx * C + C); x++) {
      const i = y * W + x, v = lum(i);
      if (Math.abs(lum(i + 1) - v) + Math.abs(lum(i + W) - v) > 9) edge++;
      n++; l += v; r += px[i * 3]! - px[i * 3 + 1]!; b += px[i * 3 + 2]! - px[i * 3 + 1]!;
    }
    n = Math.max(1, n);
    cells.push({ edge: edge / n, l: l / n, r: r / n, b: b / n });
  }
  const mid = (a: number[]) => { a.sort((x, y) => x - y); return a.length ? a[a.length >> 1]! : 0; };
  const third = (gx: number) => Math.min(2, Math.floor((gx * 3) / cols));
  const wall = [0, 1, 2].map((t) => {
    const smooth = (own: boolean) => cells.filter((c, i) => c.edge < 0.03 && i >= cols * Math.floor(rows * 0.2) && (!own || third(i % cols) === t));
    const a = smooth(true).length >= 12 ? smooth(true) : smooth(false);
    return { l: mid(a.map((c) => c.l)), r: mid(a.map((c) => c.r)), b: mid(a.map((c) => c.b)) };
  });
  return Uint8Array.from(cells, (c, i) => {
    const w = wall[third(i % cols)]!, tint = Math.hypot(c.r - w.r, c.b - w.b), dark = Math.abs(c.l - w.l);
    return Math.round(100 * Math.min(1, Math.max(c.edge * 5, (tint - 8) / 12, (dark - 30) / 30, 0)));
  });
}

async function analyzeRoomCached(roomJpeg: Buffer, size: { width: number; height: number }, opts: { detectObjects?: boolean } = {}): Promise<RoomGeometry> {
  const dir = resolve(appEnv().STORAGE_DIR, "room-analysis");
  const key = createHash("sha1").update(roomJpeg).update(`${size.width}x${size.height}|${opts.detectObjects !== false}|v${GEOMETRY_VERSION}`).digest("hex");
  const file = join(dir, `${key}.json`);
  if (existsSync(file)) {
    try {
      const j = JSON.parse(await readFile(file, "utf8")) as Omit<RoomGeometry, "taken"> & { floorMask: string; wallBusy?: string; taken?: { cols: number; rows: number; v: string } };
      return { ...j, floorMask: new Uint8Array(Buffer.from(j.floorMask, "base64")), wallBusy: j.wallBusy ? new Uint8Array(Buffer.from(j.wallBusy, "base64")) : undefined, taken: j.taken ? { ...j.taken, v: new Uint8Array(Buffer.from(j.taken.v, "base64")) } : undefined };
    } catch {
      /* unreadable cache entry: recompute */
    }
  }
  const g = await analyzeRoomUncached(roomJpeg, size, opts);
  // Results that relied on a missing model are not cached, so they are recomputed once the model is available.
  if (!g.warnings.some((w) => /unavailable/.test(w))) {
    mkdirSync(dir, { recursive: true });
    await writeFile(file, JSON.stringify({ ...g, floorMask: Buffer.from(g.floorMask).toString("base64"), wallBusy: g.wallBusy ? Buffer.from(g.wallBusy).toString("base64") : undefined, taken: g.taken ? { ...g.taken, v: Buffer.from(g.taken.v).toString("base64") } : undefined }));
  }
  return g;
}

async function analyzeRoomUncached(roomJpeg: Buffer, size: { width: number; height: number }, opts: { detectObjects?: boolean } = {}): Promise<RoomGeometry> {
  const W = size.width, H = size.height;
  const room = await sharp(roomJpeg).rotate().resize(W, H, { fit: "cover" }).jpeg({ quality: 92 }).toBuffer();
  const warnings: string[] = [];
  const methods: string[] = [];
  const depth = await depthMap(room, W, H);
  const edgeFloor = await horizontalEdge(room, W, H, Math.round(H * 0.42), Math.round(H * 0.85));
  // Doors, windows, furniture by name. A door stands on the floor and is ~205 cm tall: its bottom edge is
  // an independent floor-line cue and its height an independent scale cue.
  let named: RoomObstacle[] = [];
  if (opts.detectObjects !== false) {
    try {
      const dets = await detect(room, ["door", "window", "sofa", "armchair", "table", "cabinet", "bed", "television", "rug", "toilet", "sink", "bathtub", "desk", "chair", "shelf"], 0.3);
      named = dets.filter((d) => !/rug/.test(d.label)).map((d) => ({ label: d.label, x: d.box.xmin, y: d.box.ymin, w: d.box.xmax - d.box.xmin, h: d.box.ymax - d.box.ymin, source: "detector" as const }));
    } catch {
      warnings.push("object detector unavailable — doors/windows not detected");
    }
  }
  const door = pickDoor(named, W, H);

  // --- 1. Floor plane & floor/wall junction from depth ---
  const cols: number[] = [];
  for (let x = Math.round(W * 0.3); x < Math.round(W * 0.7); x += 2) cols.push(x);
  const rowMed = (y: number) => median(cols.map((x) => depth![y * W + x]!));
  let fy = edgeFloor.strength > 6 ? edgeFloor.y : Math.round(H * 0.62);
  let floorFit = { a: 0, b: 0, resid: 1 };
  let depthOk = false;
  if (depth) {
    const ys: number[] = [], vs: number[] = [];
    for (let y = Math.round(H * 0.86); y < H; y += 2) {
      ys.push(y);
      vs.push(rowMed(y));
    }
    floorFit = fitLine(ys, vs);
    if (floorFit.a > 0 && floorFit.resid < 0.03) {
      const tol = Math.max(0.02, floorFit.resid * 4);
      let miss = 0, yWall = Math.round(H * 0.3);
      for (let y = H - 1; y > H * 0.25; y--) {
        const pred = floorFit.a * y + floorFit.b;
        const fit = cols.filter((x) => Math.abs(depth[y * W + x]! - pred) < tol).length / cols.length;
        miss = fit < 0.5 ? miss + 1 : 0;
        if (miss >= 4) {
          yWall = y + 4;
          break;
        }
      }
      // Refit the floor on its clean lower part, then decide the junction row.
      const ys2: number[] = [], vs2: number[] = [];
      for (let y = Math.round(yWall + (H - yWall) * 0.15); y < H; y += 2) {
        ys2.push(y);
        vs2.push(rowMed(y));
      }
      const refit = fitLine(ys2, vs2);
      if (refit.a > 0) floorFit = refit;
      depthOk = true;
      const doorBottom = door ? door.y + door.h : null;
      if (Math.abs(edgeFloor.y - yWall) < H * 0.05 && edgeFloor.strength > 4) {
        fy = edgeFloor.y;
        methods.push("floor line: depth+edge");
      } else if (edgeFloor.y < yWall && edgeFloor.coverage > 0.9 && edgeFloor.strength > 8 && (await sameSurface(room, W, H, edgeFloor.y, yWall))) {
        // Plain floors give the depth model little texture, so its junction can sit too low. A sharp edge across
        // the whole frame with the same floor colour all the way down to the depth junction is the real junction.
        fy = edgeFloor.y;
        methods.push("floor line: edge (uniform floor)");
      } else if (doorBottom && Math.abs(edgeFloor.y - doorBottom) < H * 0.03 && edgeFloor.strength > 4) {
        // Depth disagrees but the strongest edge runs exactly along the bottom of a door → that is the floor line.
        fy = edgeFloor.y;
        methods.push("floor line: door+edge");
      } else {
        fy = yWall;
        methods.push("floor line: depth");
      }
    } else {
      warnings.push("depth did not show a clear floor plane (furniture close to the camera or steep angle)");
      if (door && Math.abs(edgeFloor.y - (door.y + door.h)) < H * 0.03) fy = edgeFloor.y;
      methods.push("floor line: edges");
    }
  } else {
    warnings.push("depth model unavailable — room geometry from edges only");
    methods.push("floor line: edges");
  }
  fy = Math.min(Math.round(H * 0.9), Math.max(Math.round(H * 0.35), fy));

  // --- 2. Ceiling, camera height, horizon ---
  let cy: number | null = null;
  let cameraH = DEFAULT_CAMERA_CM;
  let yh = Math.min(Math.round(H * 0.45), fy - Math.round(H * 0.08));
  let cameraSource: RoomGeometry["cameraSource"] = "assumed";
  const ceilEdge = await horizontalEdge(room, W, H, Math.round(H * 0.03), Math.round(fy * 0.45));
  if (depth && depthOk && ceilEdge.strength > 5 && ceilEdge.coverage > 0.6 && ceilEdge.y > H * 0.04) {
    const ys: number[] = [], vs: number[] = [];
    for (let y = 0; y < ceilEdge.y - 2; y++) {
      ys.push(y);
      vs.push(rowMed(y));
    }
    const ceil = fitLine(ys, vs);
    if (ceil.a < 0 && ceil.resid < 0.04 && ys.length >= 6) {
      const R = floorFit.a / Math.abs(ceil.a);
      let h = CEILING_CM / (1 + R);
      if (h > 60 && h < 240) {
        // Monocular depth slopes are noisy: people photograph rooms from ~110–170 cm. Outside that band the
        // estimate is blended with the typical 140 cm instead of trusted blindly.
        if (h < 110 || h > 170) {
          warnings.push(`camera height from depth (${Math.round(h)} cm) is unusual — blended with a typical 140 cm`);
          h = Math.min(170, Math.max(110, (h + DEFAULT_CAMERA_CM) / 2));
        }
        cy = ceilEdge.y;
        cameraH = h;
        // The wall spans ceiling→floor = 270 cm, so the horizon sits h cm above the floor line on the wall.
        yh = (fy * (CEILING_CM - h) + cy * h) / CEILING_CM;
        cameraSource = "depth_model";
        methods.push("camera: depth slopes + ceiling");
      }
    }
  }
  if (cameraSource === "assumed") {
    const doorOnWall = door && Math.abs(door.y + door.h - fy) < H * 0.04 ? door : null;
    if (ceilEdge.strength > 5 && ceilEdge.coverage > 0.6 && ceilEdge.y > H * 0.04 && ceilEdge.y < fy - H * 0.2) {
      // Ceiling line visible but no depth slopes: wall spans ceiling→floor = 270 cm at the wall.
      cy = ceilEdge.y;
      const ppcWall = (fy - cy) / CEILING_CM;
      yh = fy - DEFAULT_CAMERA_CM * ppcWall;
      cameraSource = "reference";
      methods.push("camera: wall height (ceiling line) + assumed 140 cm camera");
    } else if (doorOnWall) {
      // A door standing on the back wall: ~205 cm tall → pixels per cm at the wall.
      const ppcWall = doorOnWall.h / 205;
      yh = fy - DEFAULT_CAMERA_CM * ppcWall;
      cameraSource = "reference";
      methods.push("camera: door height (205 cm) + assumed 140 cm camera");
    } else {
      warnings.push("ceiling not visible — camera height assumed (140 cm); sizes are approximate");
      methods.push("camera: assumed");
    }
  }
  yh = Math.min(fy - H * 0.06, Math.max(-H * 0.5, yh));
  const focalPx = W / 2 / Math.tan((HFOV_DEG / 2) * (Math.PI / 180));

  // --- 3. Floor mask (depth plane + connectivity), free extents, occupied space ---
  const floorMask = new Uint8Array(W * H);
  const protrude = new Uint8Array(W * H);
  if (depth && depthOk) {
    const tol = Math.max(0.025, floorFit.resid * 5);
    for (let y = fy; y < H; y++) {
      const pred = floorFit.a * y + floorFit.b;
      for (let x = 0; x < W; x++) {
        const d = depth[y * W + x]!;
        if (Math.abs(d - pred) < tol) floorMask[y * W + x] = 1;
        else if (d > pred + tol * 1.5) protrude[y * W + x] = 1;
      }
    }
  } else {
    for (let y = fy; y < H; y++) for (let x = 0; x < W; x++) floorMask[y * W + x] = 1;
  }
  // Keep only floor connected to the bottom-centre region (flood fill on a 4-px grid).
  const G = 4, gw = Math.ceil(W / G), gh = Math.ceil(H / G);
  const grid = new Uint8Array(gw * gh), seen = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const x = Math.min(W - 1, gx * G + 1), y = Math.min(H - 1, gy * G + 1);
    grid[gy * gw + gx] = floorMask[y * W + x]!;
  }
  const stack: number[] = [];
  for (let gx = Math.round(gw * 0.2); gx < Math.round(gw * 0.8); gx++) for (let gy = gh - 3; gy < gh; gy++) if (grid[gy * gw + gx]) stack.push(gy * gw + gx);
  while (stack.length) {
    const i = stack.pop()!;
    if (seen[i]) continue;
    seen[i] = 1;
    const gx = i % gw, gy = (i / gw) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = gx + dx, ny = gy + dy;
      if (nx >= 0 && ny >= 0 && nx < gw && ny < gh && grid[ny * gw + nx] && !seen[ny * gw + nx]) stack.push(ny * gw + nx);
    }
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (floorMask[y * W + x] && !seen[Math.floor(y / G) * gw + Math.floor(x / G)]) floorMask[y * W + x] = 0;

  // Obstacles from depth: connected protruding regions that touch the floor.
  const obstacles: RoomObstacle[] = [];
  const pg = new Uint8Array(gw * gh), lab = new Int32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    let c = 0;
    for (let yy = gy * G; yy < Math.min(H, gy * G + G); yy++) for (let xx = gx * G; xx < Math.min(W, gx * G + G); xx++) c += protrude[yy * W + xx]!;
    pg[gy * gw + gx] = c > (G * G) / 2 ? 1 : 0;
  }
  let nextId = 1;
  for (let i = 0; i < gw * gh; i++) {
    if (!pg[i] || lab[i]) continue;
    const st = [i];
    lab[i] = nextId;
    let x0 = gw, y0 = gh, x1 = -1, y1 = -1, n = 0;
    while (st.length) {
      const j = st.pop()!;
      n++;
      const gx = j % gw, gy = (j / gw) | 0;
      x0 = Math.min(x0, gx); x1 = Math.max(x1, gx); y0 = Math.min(y0, gy); y1 = Math.max(y1, gy);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = gx + dx, ny = gy + dy;
        if (nx >= 0 && ny >= 0 && nx < gw && ny < gh && pg[ny * gw + nx] && !lab[ny * gw + nx]) {
          lab[ny * gw + nx] = nextId;
          st.push(ny * gw + nx);
        }
      }
    }
    nextId++;
    // Ignore slivers and regions hugging the image sides (usually side walls).
    if (n * G * G > W * H * 0.004 && x0 > 1 && x1 < gw - 2) obstacles.push({ label: "existing object", x: x0 * G, y: y0 * G, w: (x1 - x0 + 1) * G, h: (y1 - y0 + 1) * G, source: "depth" });
  }
  obstacles.push(...named);
  // Remove detected furniture footprints from the free floor.
  for (const o of obstacles) if (!/door|window/.test(o.label) && o.y + o.h > fy) {
    for (let y = Math.max(fy, Math.round(o.y)); y < Math.min(H, Math.round(o.y + o.h)); y++) for (let x = Math.max(0, Math.round(o.x)); x < Math.min(W, Math.round(o.x + o.w)); x++) floorMask[y * W + x] = 0;
  }
  const taken = await measureTaken(room, depth, W, H, fy, (fy - yh) / cameraH, floorMask).catch(() => undefined);
  const floorRows: RoomGeometry["floorRows"] = [];
  for (let y = fy; y < H; y++) {
    let xl = -1, xr = -1;
    for (let x = 0; x < W; x++) if (floorMask[y * W + x]) {
      if (xl < 0) xl = x;
      xr = x;
    }
    floorRows.push({ y, xl: Math.max(0, xl), xr: Math.max(0, xr) });
  }

  // Wall occupancy: a toilet cistern, shelves or a monitor in front of the wall are nearer than the wall plane. Per
  // 32-px cell the median depth is compared with the row's median over the central 80 % (the wall itself, which
  // also absorbs the model's vertical gradient); cells clearly nearer are taken.
  let wallBusy: Uint8Array | undefined;
  const WG = 32;
  if (depth && fy > WG) {
    const wcols = Math.ceil(W / WG), wrows = Math.ceil(fy / WG);
    wallBusy = new Uint8Array(wcols * wrows);
    for (let gy = 0; gy < wrows; gy++) {
      const row: number[] = [];
      for (let gx = 0; gx < wcols; gx++) {
        const v: number[] = [];
        for (let y = gy * WG; y < Math.min(fy, gy * WG + WG); y += 2) for (let x = gx * WG; x < Math.min(W, gx * WG + WG); x += 2) v.push(depth[y * W + x]!);
        v.sort((a, b) => a - b);
        row.push(v[v.length >> 1]!);
      }
      const mid = row.slice(Math.round(wcols * 0.1), Math.round(wcols * 0.9)).sort((a, b) => a - b);
      const ref = mid[mid.length >> 1]!;
      row.forEach((v, gx) => { if (v - ref > 0.06) wallBusy![gy * wcols + gx] = 1; });
    }
  }

  // --- 4. Sanity: back-wall width must be a plausible room width ---
  const geom: RoomGeometry = {
    W, H, floorY: fy, ceilingY: cy, horizonY: yh, cameraHeightCm: cameraH, ceilingHeightCm: CEILING_CM, focalPx, cameraSource,
    floorMask, floorRows, obstacles, taken, wallBusy, wallGrid: wallBusy ? WG : undefined, backWallWidthCm: 0, nearZ: 0, wallZ: 0, confidence: 0, method: methods.join("; "), warnings,
  };
  const wallRow = floorRows.find((r) => r.y >= fy + 2 && r.xr > r.xl) ?? { xl: 0, xr: W - 1, y: fy };
  const sane = backWallWidth({ rowPx: wallRow.xr - wallRow.xl, W, cameraHeightCm: geom.cameraHeightCm, floorY: fy, horizonY: yh });
  geom.cameraHeightCm = sane.cameraHeightCm;
  warnings.push(...sane.warnings);
  geom.backWallWidthCm = Math.round(sane.widthCm);
  geom.nearZ = imageToFloor(geom, W / 2, H - 1).Z;
  geom.wallZ = imageToFloor(geom, W / 2, fy).Z;
  geom.confidence = Number(((cameraSource === "depth_model" ? 0.85 : cameraSource === "reference" ? 0.75 : 0.55) * (depthOk ? 1 : 0.7) * (warnings.some((w) => w.includes("implausible")) ? 0.7 : 1) * (warnings.some((w) => w.includes("unusual")) ? 0.85 : 1)).toFixed(2));
  return geom;
}

/**
 * The door used as a scale / floor-line cue. Grounding DINO sometimes labels a whole wall, a window or a
 * wardrobe "door", so only door-shaped boxes count: taller than wide (h/w 1.4–4.5), narrower than 45 % of the
 * frame, at least 20 % of the frame tall, with the bottom edge in the lower part of the picture.
 */
export function pickDoor(named: RoomObstacle[], W: number, H: number): RoomObstacle | undefined {
  return named
    .filter((o) => {
      const ratio = o.h / Math.max(1, o.w);
      return o.label.includes("door") && o.y + o.h > H * 0.35 && o.y + o.h < H * 0.92 && o.h > H * 0.2 && o.w < W * 0.45 && ratio > 1.4 && ratio < 4.5;
    })
    .sort((a, b) => b.h - a.h)[0];
}

/**
 * Back-wall width sanity check. The width is read from the floor row at the wall line; when furniture or a bad
 * floor mask hides most of that row, the visible frame width is used instead of rescaling the whole room from a
 * fragment. A still-implausible width (< 1.8 m or > 11 m) rescales the camera height, which is then kept within
 * 90–220 cm so one bad cue cannot shrink or blow up every product.
 */
export function backWallWidth(p: { rowPx: number; W: number; cameraHeightCm: number; floorY: number; horizonY: number }): { widthCm: number; cameraHeightCm: number; warnings: string[] } {
  const warnings: string[] = [];
  const perPx = p.cameraHeightCm / Math.max(1, p.floorY - p.horizonY);
  let width = p.rowPx * perPx;
  let cameraHeightCm = p.cameraHeightCm;
  if (width < 180 && p.rowPx < p.W * 0.5 && p.W * perPx >= 180) {
    width = Math.min(900, p.W * perPx);
    warnings.push("floor edge along the back wall is mostly hidden — wall width taken from the visible frame");
  }
  if (width > 1100 || width < 180) {
    const target = Math.min(900, Math.max(250, width));
    const wanted = (cameraHeightCm * target) / width;
    cameraHeightCm = Math.min(220, Math.max(90, wanted));
    warnings.push(`measured back-wall width ${Math.round(width)} cm was implausible — scale adjusted${cameraHeightCm !== wanted ? " (camera height capped, sizes approximate)" : ""}`);
    width = (width * cameraHeightCm) / p.cameraHeightCm;
  }
  return { widthCm: width, cameraHeightCm, warnings };
}
