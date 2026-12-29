/**
 * The approved 3-D products and how each model is made. A product is listed only after its photo was compared with its
 * catalog size (photo proportion ÷ catalog proportion within LIMITS.correction) and the finished model was looked at from
 * all sides. Products whose photo contradicts the catalog size were refused, see docs/AR.md.
 */
import type { TurnedSpec } from "./turned";

/** What stays an estimate; shown to the visitor (texts in public/view3d/view3d.js). */
export type Limit = "back" | "inside" | "wall_depth" | "balls" | "tiles" | "shade_light";
export type Placement = "floor" | "table" | "wall" | "ceiling";
export type Item = {
  slug: string; name: string; placement: Placement; limits: Limit[];
  /** variants (external_id of the store) shown by the same photo; default: the only one */ variants?: string[];
} & (
  | { from: "mesh"; /** one uniform material: a clean area of the photo (left, top, width, height as shares) and its real width in metres */ surface?: { crop: [number, number, number, number]; metres: number; roughness: number } }
  | { from: "outline"; /** where the cut-out sits in the full-size photo */ at: { scale: number; left: number; top: number }; spec: TurnedSpec }
);

export const ITEMS: Item[] = [
  { slug: "nero-side-table", name: "Nero Side Table", placement: "floor", variants: ["38858"], from: "mesh", limits: ["back"] },
  { slug: "pilon-coffee-table", name: "Pilon Coffee Table", placement: "floor", from: "mesh", surface: { crop: [0.26, 0.6, 0.48, 0.21], metres: 0.46, roughness: 0.7 }, limits: ["back", "tiles"] },
  { slug: "capri-botanical-pot", name: "Capri Botanical Pot", placement: "floor", from: "mesh", limits: ["back"] },
  { slug: "tiba-side-table", name: "Tiba Side Table", placement: "floor", variants: ["38841"], from: "outline", at: { scale: 0.5794, left: 377.4, top: 186.4 }, limits: ["back"], spec: { tilt: 10.8, parts: [{ from: 0, to: 0.253, end: 0.55 }, { from: 0.253, to: 1, up: 8.5, even: 6 }], top: true, round: [0.5, 1.5], roughness: 0.75 } },
  { slug: "atlas-coffee-table", name: "Atlas Coffee Table", placement: "floor", from: "outline", at: { scale: 0.591, left: 88, top: 557.3 }, limits: ["back", "balls"], spec: { tilt: 11, parts: [{ from: 0, to: 0.51, even: 5 }], top: true, balls: { r: 19, at: 31, photo: [0.243, 0.72, 0.17], slab: 7 }, round: [0.4, 0], keepLight: true, roughness: 0.25 } },
  { slug: "nova-lamp-2", name: "Nova Lamp", placement: "table", from: "outline", at: { scale: 0.7069, left: 273.2, top: 106.3 }, limits: ["back", "shade_light"], spec: { tilt: 2, parts: [{ from: 0, to: 0.412, shade: 0.3, skip: 0.8 }, { from: 0.415, to: 1, up: 4, start: 0.5 }], round: [0, 0.6], roughness: 0.85 } },
  { slug: "terrazo-wall-light", name: "Terrazo Wall Light", placement: "wall", from: "outline", at: { scale: 1.0009, left: 286.1, top: 107.2 }, limits: ["wall_depth"], spec: { tilt: 1, parts: [{ shade: 1 }], wall: { depth: 10 }, roughness: 0.6 } },
  { slug: "fresco-planter-pot", name: "Fresco Planter Pot", placement: "floor", from: "outline", at: { scale: 0.5047, left: 301.2, top: 47.6 }, limits: ["back", "inside"], spec: { tilt: 6, parts: [{ start: 0.55 }], open: { wall: 1.5, depth: 60, hole: 0.72, lip: 1, plain: true }, motif: true, round: [0, 0.8], roughness: 0.6 } },
  { slug: "bolya-planter-pot", name: "Bolya Planter Pot", placement: "floor", variants: ["11505", "11572", "11506"], from: "outline", at: { scale: 0.771, left: 859.5, top: 415 }, limits: ["back", "inside"], spec: { tilt: 5.5, open: { wall: 2.2, depth: 30 }, round: [0, 0.6], roughness: 0.9 } },
  { slug: "ribora-sink", name: "Ribora Sink", placement: "floor", from: "outline", at: { scale: 0.9999, left: 415.6, top: 429.1 }, limits: ["back", "inside"], spec: { tilt: 9, parts: [{ start: 0.7, even: 1.2 }], open: { wall: 8, depth: 14, hole: 0.84, lip: 1.5 }, roughness: 0.85 } },
  { slug: "conno-planter-pot", name: "Conno Planter Pot", placement: "floor", from: "outline", at: { scale: 1.0009, left: 35.1, top: 224.2 }, limits: ["back", "inside"], spec: { tilt: 3.5, open: { wall: 3.5, depth: 45 }, roughness: 0.8 } },
  { slug: "sandtone-trio-pendant", name: "Trio Pendant", placement: "ceiling", from: "outline", at: { scale: 0.9989, left: 310.8, top: 340 }, limits: ["back"], spec: { tilt: 3, parts: [{ from: 0.09, to: 1, shade: 0.4, start: 0.2, even: 2.5 }], roughness: 0.35 } },
];
