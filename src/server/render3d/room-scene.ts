/**
 * 3-D room scene: the merchant's catalog products as textured meshes, placed in a real 3-D space reconstructed from
 * the room photo and rendered with the photo's own camera, light and shadows.
 *
 *   planner (cm, floor plane)  ──►  scene instances (metres; x right, y up, z = −distance from the camera)
 *   room geometry (focal length, horizon, camera height)  ──►  pinhole camera identical to the photo's
 *   photo  ──►  key-light direction (brightest window region), sky/bounce colours, image-based light
 *   Three.js (WebGL, headless)  ──►  shadows cast by the real geometry onto floor/wall shadow catchers
 *
 * Only catalog products are ever instantiated (one mesh per product/variant, reused for every instance: quantity N =
 * N instances of the same mesh). Nothing is generated around them.
 */
import sharp from "sharp";
import type { Instance, PlacementPlan } from "@/server/ai/placement";
import type { RoomGeometry } from "@/server/ai/room-geometry";
import { render3d, type LightSpec, type RenderInstance, type Vec3 } from "./engine";

export type SceneMesh = { glb: Buffer; meshRef: string; sizeCm: { w: number; h: number; d: number }; confidence: number; variantId?: string | null; roughness?: number; metalness?: number };

/** One physical object in the scene (spec §13). */
export type SceneInstance = {
  instanceId: string;
  productId: string;
  variantId: string | null;
  itemKey: string;
  name: string;
  role: string;
  meshReference: string;
  position: { x: number; y: number; z: number }; // metres
  rotation: { x: number; y: number; z: number }; // degrees
  dimsCm: { w: number; h: number; d: number };
  bbox: { min: Vec3; max: Vec3 }; // world AABB (metres)
  supportSurface: "floor" | "wall" | "ceiling" | string; // "surface:<itemKey>" for pieces standing on another piece
  confidence: number;
  visiblePx?: number;
  screen?: { x: number; y: number; w: number; h: number };
};

export type RoomLight = LightSpec & { estimatedFrom: string };

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** Key light, sky and bounce colours estimated from the photo (the brightest region = window / main source). */
export async function estimateLight(room: Buffer): Promise<RoomLight> {
  const W = 64, H = 48;
  const { data } = await sharp(room).rotate().resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lum = (i: number) => 0.2126 * data[i * 3]! + 0.7152 * data[i * 3 + 1]! + 0.0722 * data[i * 3 + 2]!;
  const all = Array.from({ length: W * H }, (_, i) => lum(i)).sort((a, b) => a - b);
  const thr = all[Math.floor(all.length * 0.97)]!;
  let sx = 0, sy = 0, n = 0;
  for (let i = 0; i < W * H; i++) if (lum(i) >= thr) { sx += i % W; sy += Math.floor(i / W); n++; }
  const cx = sx / n / W, cy = sy / n / H; // 0..1
  const mean = (y0: number, y1: number) => {
    const c = [0, 0, 0];
    let k = 0;
    for (let y = Math.floor(y0 * H); y < Math.floor(y1 * H); y++) for (let x = 0; x < W; x++, k++) for (let j = 0; j < 3; j++) c[j]! += data[(y * W + x) * 3 + j]!;
    return c.map((v) => Math.round(v / Math.max(1, k)));
  };
  const hex = (c: number[]) => "#" + c.map((v) => Math.min(255, v).toString(16).padStart(2, "0")).join("");
  const sky = mean(0, 0.35), ground = mean(0.75, 1);
  const avg = all.reduce((s, v) => s + v, 0) / all.length / 255;
  // Bright region near a side edge = side window (light across the room); otherwise a window/source in the back
  // wall (light comes towards the camera, shadows fall forward). Upper = higher sun.
  const side = Math.abs(cx - 0.5) > 0.32;
  const keyDir: Vec3 = side ? [Math.sign(cx - 0.5) * 1, 0.55 + (0.5 - cy) * 0.4, -0.25] : [(cx - 0.5) * 1.6, 0.75 + (0.5 - cy) * 0.5, -0.65];
  return {
    keyDir, keyIntensity: 0.9 + avg * 1.4, keyColor: hex(mean(Math.max(0, cy - 0.1), Math.min(1, cy + 0.1)).map((v) => Math.max(v, 200))),
    sky: hex(sky.map((v) => Math.max(v, 150))), ground: hex(ground), hemiIntensity: 0.55 + avg * 0.9, topIntensity: 0.45, envIntensity: 0.45,
    estimatedFrom: `brightest region at ${Math.round(cx * 100)}% / ${Math.round(cy * 100)}% of the photo (${side ? "side" : "back"} light), mean luminance ${avg.toFixed(2)}`,
  };
}

/** Yaw (degrees) that turns the mesh's front (+Z) towards a target point on the floor plane (metres). */
export const yawTowards = (from: { x: number; z: number }, to: { x: number; z: number }) => (Math.atan2(to.x - from.x, to.z - from.z) * 180) / Math.PI;

/** World AABB of a box w×d (cm) rotated by yaw, standing at y0. */
export function aabb(p: { x: number; y: number; z: number }, dims: { w: number; h: number; d: number }, yawDeg: number): { min: Vec3; max: Vec3 } {
  const a = (yawDeg * Math.PI) / 180;
  const hw = (Math.abs(Math.cos(a)) * dims.w + Math.abs(Math.sin(a)) * dims.d) / 200;
  const hd = (Math.abs(Math.sin(a)) * dims.w + Math.abs(Math.cos(a)) * dims.d) / 200;
  return { min: [p.x - hw, p.y, p.z - hd], max: [p.x + hw, p.y + dims.h / 100, p.z + hd] };
}

/** Planner instance (cm on the floor plane) → 3-D position (metres) for a mesh of the given size. */
export function toWorld(g: RoomGeometry, inst: Instance, sizeCm: { w: number; h: number; d: number }): { x: number; y: number; z: number } {
  const X = inst.footprint ? (inst.footprint.x0 + inst.footprint.x1) / 2 : inst.X;
  let Z = inst.footprint ? (inst.footprint.z0 + inst.footprint.z1) / 2 : inst.Z;
  if (inst.mount === "wall") Z = g.wallZ - sizeCm.d / 2 - 1; // back against the wall
  return { x: X / 100, y: inst.mount === "floor" ? 0 : inst.elevationCm / 100, z: -Z / 100 };
}

/**
 * Scene from a placement plan. Rotation: wall pieces face the room; seating and side pieces turn towards the
 * group's anchor; other floor pieces face the camera with a small deterministic variation (no straight rows).
 * `rotationOverride` (instanceId → yaw degrees) lets a caller turn a piece (e.g. to show its side).
 */
export function buildScene(g: RoomGeometry, plan: PlacementPlan, meshes: Map<string, SceneMesh>, opts: { rotationOverride?: Record<string, number>; variationDeg?: number; seed?: number } = {}): SceneInstance[] {
  const out: SceneInstance[] = [];
  const anchor = { x: plan.anchor.X / 100, z: -plan.anchor.Z / 100 };
  const cam = { x: 0, z: 0 };
  const vary = opts.variationDeg ?? 10;
  for (const it of plan.items) {
    const m = meshes.get(it.key);
    if (!m) continue; // no validated mesh: not drawn (the caller reports it)
    for (const inst of it.instances) {
      const id = `${it.key}#${inst.index}`;
      const p = toWorld(g, inst, m.sizeCm);
      // A piece on another piece stands on that piece's real (mesh) top, not on the planner's catalog height.
      // (supportKey = the support item's key + its instance index)
      const sk = inst.mount === "surface" ? inst.supportKey : undefined;
      const support = sk ? [...meshes.entries()].find(([k]) => sk.startsWith(k) && /^\d+$/.test(sk.slice(k.length)))?.[1] : undefined;
      if (support) p.y = support.sizeCm.h / 100;
      let yaw = 0;
      if (inst.mount === "floor") {
        const faceAnchor = ["seating", "side_table", "bench"].includes(it.role) && plan.anchor.role && Math.hypot(p.x - anchor.x, p.z - anchor.z) > 0.3;
        yaw = yawTowards(p, faceAnchor ? anchor : cam);
        const r = ((hash(id + (opts.seed ?? 0)) % 1000) / 1000 - 0.5) * 2 * vary;
        yaw += r;
      }
      if (opts.rotationOverride?.[id] !== undefined) yaw = opts.rotationOverride[id]!;
      out.push({
        instanceId: id, productId: it.productId, variantId: m.variantId ?? null, itemKey: it.key, name: it.name, role: it.role, meshReference: m.meshRef,
        position: { x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3) }, rotation: { x: 0, y: +yaw.toFixed(1), z: 0 },
        dimsCm: m.sizeCm, bbox: aabb(p, m.sizeCm, yaw),
        supportSurface: inst.mount === "surface" ? `surface:${inst.supportKey ?? "unknown"}` : inst.mount,
        confidence: +(it.confidence * m.confidence).toFixed(2),
      });
    }
  }
  return out;
}

/** Overlaps between floor pieces' rotated footprints (cm², > 25 cm² reported). */
export function collisions(instances: SceneInstance[]): { a: string; b: string; overlapCm2: number }[] {
  const floor = instances.filter((i) => i.supportSurface === "floor");
  const res: { a: string; b: string; overlapCm2: number }[] = [];
  for (let i = 0; i < floor.length; i++) for (let j = i + 1; j < floor.length; j++) {
    const A = floor[i]!.bbox, B = floor[j]!.bbox;
    const ox = Math.min(A.max[0], B.max[0]) - Math.max(A.min[0], B.min[0]);
    const oz = Math.min(A.max[2], B.max[2]) - Math.max(A.min[2], B.min[2]);
    if (ox > 0 && oz > 0 && ox * oz * 1e4 > 25) res.push({ a: floor[i]!.instanceId, b: floor[j]!.instanceId, overlapCm2: Math.round(ox * oz * 1e4) });
  }
  return res;
}

export type RoomRender = { image: Buffer; instances: SceneInstance[]; light: RoomLight; collisions: ReturnType<typeof collisions>; ms: number };

/** Renders the scene into the room photo with the photo's camera. */
export async function renderRoom3d(room: Buffer, g: RoomGeometry, instances: SceneInstance[], meshes: Map<string, SceneMesh>, opts: { light?: RoomLight; shadowMap?: number } = {}): Promise<RoomRender> {
  const bg = await sharp(room).rotate().resize(g.W, g.H, { fit: "cover" }).jpeg({ quality: 94 }).toBuffer();
  const light = opts.light ?? (await estimateLight(bg));
  const meshBy: Record<string, Buffer> = {};
  const rin: RenderInstance[] = instances.map((s) => {
    const m = meshes.get(s.itemKey)!;
    meshBy[s.itemKey] = m.glb;
    return { id: s.instanceId, mesh: s.itemKey, position: [s.position.x, s.position.y, s.position.z], rotationY: s.rotation.y, roughness: m.roughness, metalness: m.metalness };
  });
  const r = await render3d({
    width: g.W, height: g.H, background: bg,
    camera: { kind: "room", focalPx: g.focalPx, horizonY: g.horizonY, heightCm: g.cameraHeightCm },
    lights: light,
    receivers: [{ kind: "floor", y: 0, opacity: 0.5 }, { kind: "wall", z: -g.wallZ / 100, opacity: 0.25 }],
    instances: rin, meshes: meshBy, idPass: true, shadowMap: opts.shadowMap,
  });
  const withVis = instances.map((s) => ({ ...s, visiblePx: r.ids?.[s.instanceId] ?? 0, screen: r.screen[s.instanceId] }));
  const image = await sharp(r.image).flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
  return { image, instances: withVis, light, collisions: collisions(instances), ms: r.ms };
}
