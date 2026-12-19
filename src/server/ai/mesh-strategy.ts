/**
 * RECONSTRUCTION STRATEGY SELECTOR (pure; unit-tested)
 * ===================================================
 * One reconstruction method does not fit every product. The shape class comes from catalog facts first (role, name,
 * the variant size notation — "D 30cm" is a diameter, "W 50 L 50" a square plan) and is confirmed by the photo's
 * silhouette (symmetry, visible top ellipse, legs, rectangular outline):
 *
 *   round           lamps, columns, round pots/tables   → surface of revolution (occlusion-aware), TripoSR as fallback
 *   box             rectangular planters, blocks        → front-silhouette prism at the catalog W×H×D, TripoSR fallback
 *   table_slab      slab-and-leg tables (¾ photos)      → top + 4 legs at the catalog size, TripoSR fallback
 *   wall_flat       tableaux, mirrors                   → rectified artwork on a thin panel of the catalog face size
 *   wall_halfround  half-round wall sconces             → 180° revolution with a flat back, panel fallback
 *   organic         everything else                     → TripoSR image-to-3D + mesh repair (+ revolution if symmetric)
 *
 * Symmetry is never assumed for a product the photo shows as asymmetric: revolution needs agreeing half-profiles
 * (or one clean half when the other is visibly occluded).
 */
import type { Dims } from "@/server/catalog/product-dims";

export type ShapeClass = "round" | "box" | "table_slab" | "wall_flat" | "wall_halfround" | "organic";
export type Strategy = "revolve" | "hull" | "panel" | "slab_table" | "round_table" | "triposr";
export type Probe = {
  W: number; H: number; aspect: number; fill: number; gap: number; legs: number; split_row: number; widest_row: number;
  quad_fill: number; vertical_edges: number; top_ellipse_px: number; top_ellipse_ratio: number;
  symmetry: { centred_rows: number; solid_rows: number; mirror_iou: number; half_profiles_agree: number };
};
export type Candidate = { strategy: Strategy; params: Record<string, unknown>; approximate: boolean; why: string };
export type Tolerance = { w: number; h: number; d: number; iou: number };

const TABLES = new Set(["coffee_table", "side_table", "dining_table", "console", "counter", "bench"]);
const LAMPS = new Set(["floor_lamp", "table_lamp", "pendant_light"]);
const LONG_PLAN = new Set(["console", "counter"]);
const CONTAINERS = /planter|pot\b|pots\b|vase|bowl|urn|basin|jar|sink/i;
const ROUND_NAME = /round|globe|sphere|cone|conic|column|cylind|drum|dome|ball|torch|vase|circular|barrel|disc|disk|orb|pillar/i;
const BOX_NAME = /square|rect|cube|box|geometr|block|slab|panel|frame|shelf|cabinet|trough/i;

/** A size label written with a diameter-style "D" and no W/L ("D 30cm H 55cm", "H 50cm D 50cm"). */
export const diameterLabel = (label: string | null | undefined) => !!label && /\b(D|Dia|Ø)\s*\d/i.test(label) && !/\b(W|L)\s*\d/i.test(label);
/** A size label giving both W and L (a rectangular / square plan). */
export const planLabel = (label: string | null | undefined) => !!label && /\bW\s*\d/i.test(label) && /\bL\s*\d/i.test(label);

/** Shape class from catalog facts, confirmed (or vetoed) by the silhouette probe. */
export function shapeClass(input: { role: string; name: string; variantLabel?: string | null; siblingLabels?: string[]; probe?: Probe | null }): { cls: ShapeClass; why: string[] } {
  const why: string[] = [];
  const labels = [input.variantLabel ?? "", ...(input.siblingLabels ?? [])];
  const p = input.probe;
  if (input.role === "wall_art" || input.role === "mirror") return { cls: "wall_flat", why: [`${input.role.replace("_", " ")}: a flat wall piece`] };
  if (input.role === "wall_light") return { cls: "wall_halfround", why: ["wall light: half-round shell against the wall"] };
  const symmetric = !!p && p.symmetry.half_profiles_agree >= 0.8 && p.symmetry.mirror_iou >= 0.85;
  const boxName = BOX_NAME.test(input.name);
  const roundEvidence: string[] = [];
  if (!boxName && ROUND_NAME.test(input.name)) roundEvidence.push("name describes a round form");
  if (labels.some(diameterLabel)) roundEvidence.push("catalog size given as a diameter (D)");
  if (LAMPS.has(input.role)) roundEvidence.push("lamp body");
  if (p && p.top_ellipse_ratio > 0.08 && symmetric) roundEvidence.push("photo shows an elliptical top and a symmetric silhouette");
  const boxEvidence: string[] = [];
  if (boxName) boxEvidence.push("name describes a rectangular form");
  if (labels.some(planLabel)) boxEvidence.push("catalog size given as W × L (rectangular plan)");
  // A console or counter stands against a wall with a long, shallow plan: it is never a body of revolution, however
  // symmetric its front looks (two pillar legs read as one drum).
  if (LONG_PLAN.has(input.role)) {
    boxEvidence.push(`${input.role}: a long, shallow plan against the wall`);
    roundEvidence.length = 0;
  }
  if (roundEvidence.length && !boxEvidence.length) {
    // A round claim needs a photo that does not contradict it: strongly asymmetric silhouettes go to image-to-3D
    // unless the asymmetry is one-sided (occlusion), which revolution handles from the clean half.
    if (p && p.symmetry.mirror_iou < 0.6 && p.symmetry.half_profiles_agree < 0.3) {
      why.push(...roundEvidence, `but the photo silhouette is not rotationally symmetric (mirror ${Math.round(p.symmetry.mirror_iou * 100)}%)`);
      return { cls: "organic", why };
    }
    return { cls: "round", why: roundEvidence };
  }
  if (boxEvidence.length) {
    if (TABLES.has(input.role) && (!p || p.legs >= 0.25)) return { cls: "table_slab", why: [...boxEvidence, "table with legs"] };
    return { cls: "box", why: boxEvidence };
  }
  if (TABLES.has(input.role) && p && p.legs >= 0.4 && !symmetric) return { cls: "table_slab", why: ["table with separate legs in the photo"] };
  if (symmetric && p && p.top_ellipse_ratio > 0.05) return { cls: "round", why: ["symmetric silhouette with a visible round top"] };
  return { cls: "organic", why: ["no reliable shape prior — learned image-to-3D"] };
}

/** Category tolerances for verified catalog dimensions (fraction) and the silhouette identity check. */
export const TOLERANCE: Record<ShapeClass, Tolerance> = {
  round: { w: 0.12, h: 0.03, d: 0.12, iou: 0.82 },
  box: { w: 0.05, h: 0.05, d: 0.05, iou: 0.82 },
  table_slab: { w: 0.05, h: 0.05, d: 0.05, iou: 0.6 },
  wall_flat: { w: 0.05, h: 0.05, d: 1, iou: 0.82 },
  wall_halfround: { w: 0.12, h: 0.05, d: 1, iou: 0.75 },
  organic: { w: 0.15, h: 0.05, d: 0.25, iou: 0.75 },
};

/**
 * Ordered, bounded candidate list for one reference photo. `photoAspect` vs the catalog H/W exposes a hidden end
 * (the photo shows a shorter piece than the catalog proportions): then the diameter, not the height, sets the scale.
 */
export function planStrategies(cls: ShapeClass, ctx: { role: string; name: string; dims: Dims; probe?: Probe | null; hiddenBottom?: boolean }): Candidate[] {
  const { dims, probe } = ctx;
  const container = ctx.role === "planter" || CONTAINERS.test(ctx.name);
  // a wash basin's bowl is shallow even on a tall pedestal: inner depth capped at 15 cm (assumed, reported)
  const vessel = { hollow: container, ...(container && (ctx.role === "sink" || /\bsink\b/i.test(ctx.name)) ? { inner_depth_cm: 15 } : {}) };
  const out: Candidate[] = [];
  const triposr: Candidate = { strategy: "triposr", params: {}, approximate: false, why: "learned image-to-3D (unseen sides inferred), repaired and validated" };
  if (cls === "round") {
    let truncated = !!ctx.hiddenBottom;
    if (probe && dims.heightCm && dims.widthCm && !dims.approximate) {
      const expected = dims.heightCm / dims.widthCm;
      // the visible top ellipse adds height in the photo; compare without it
      const seen = (probe.H - probe.top_ellipse_px) / probe.W;
      if (seen < expected * 0.9) truncated = true;
    }
    if (truncated && dims.widthCm && dims.heightCm)
      out.push({ strategy: "revolve", params: { ...vessel, scale_by: "diameter", bottom_hidden: !!ctx.hiddenBottom }, approximate: true, why: "round; one end hidden in the photo → catalog diameter as scale, hidden end extended" });
    out.push({ strategy: "revolve", params: { ...vessel, scale_by: "height" }, approximate: false, why: "round: surface of revolution from the silhouette at the catalog height" });
    out.push(triposr);
    // A round TABLE is a top on legs or a pedestal: a solid of revolution of its photo outline fills the space under
    // the top, and a photo from above turns the top surface into "height". Built first, at the catalog D × H.
    // Legs behind the top's overhang are hidden in the photo: the legs it shows, or as many again behind them.
    if (TABLES.has(ctx.role) && dims.widthCm && dims.heightCm && !dims.approximate)
      out.unshift(
        { strategy: "round_table", params: { legs: "visible" }, approximate: true, why: "round table: disc top + the legs (or pedestal) the photo shows, at the catalog diameter × height" },
        { strategy: "round_table", params: { legs: "double" }, approximate: true, why: "round table: as above, with as many legs again hidden behind the top" },
      );
  } else if (cls === "box") {
    const w = dims.widthCm ?? 0, d = dims.depthCm ?? null;
    const square = !!d && Math.abs(d - w) / Math.max(1, w) < 0.05;
    out.push({ strategy: "hull", params: { depth_cm: d ?? w * 0.6, fourfold: square, opening: container }, approximate: true, why: `front-silhouette prism at the catalog ${w}×${dims.heightCm}×${d ?? "?"} cm` });
    out.push(triposr);
  } else if (cls === "table_slab") {
    out.push({ strategy: "slab_table", params: {}, approximate: true, why: "slab-and-leg table at the catalog size, proportions measured from the photo" });
    out.push(triposr);
  } else if (cls === "wall_flat") {
    const t = dims.depthCm && dims.depthCm <= 10 ? dims.depthCm : 3;
    const panel: Candidate = { strategy: "panel", params: { thickness_cm: t }, approximate: false, why: `rectified artwork on a ${t} cm panel` };
    // A shaped piece (wavy mirror frame, round or organic wall art) does not fill its corner quadrilateral: rectifying
    // it to a rectangle crops it. Its own outline is extruded to the same thickness instead (rectangle as fallback).
    const shaped: Candidate = { strategy: "hull", params: { depth_cm: t, fourfold: false, opening: false, fill_holes: true }, approximate: false, why: `shaped panel: the photo's own outline extruded to ${t} cm` };
    out.push(...(probe && probe.quad_fill < 0.9 ? [shaped, panel] : [panel, shaped]));
  } else if (cls === "wall_halfround") {
    out.push({ strategy: "revolve", params: { sweep: 180, scale_by: "height" }, approximate: false, why: "half-round wall shell (180° revolution, flat back)" });
    out.push({ strategy: "panel", params: { thickness_cm: Math.min(12, (dims.widthCm ?? 20) / 2) }, approximate: true, why: "flat panel fallback" });
  } else {
    // A visible rim ellipse means a round plan even when a neighbour in front breaks the mirror symmetry (revolution
    // rebuilds from the unoccluded half): tried first. A symmetric outline alone: revolution after image-to-3D.
    if (probe && probe.top_ellipse_ratio > 0.05) out.push({ strategy: "revolve", params: { ...vessel }, approximate: false, why: "round rim visible in the photo: revolution from the unoccluded half" });
    out.push(triposr);
    if (probe && probe.top_ellipse_ratio <= 0.05 && probe.symmetry.half_profiles_agree >= 0.85) out.push({ strategy: "revolve", params: { ...vessel }, approximate: false, why: "symmetric silhouette: revolution as alternative" });
  }
  return out;
}

/** Per-axis check of a built mesh against the verified catalog size. Only verified (non-typical) values count. */
export function checkDims(
  size: { w: number; h: number; d: number }, dims: Dims, tol: Tolerance, opts: { depthVerified: boolean; faceAnyOrientation?: boolean },
): { ok: boolean; errors: Record<string, { catalog: number; mesh: number; errorPct: number; tolerancePct: number; ok: boolean }> } {
  const errors: Record<string, { catalog: number; mesh: number; errorPct: number; tolerancePct: number; ok: boolean }> = {};
  if (dims.approximate) return { ok: true, errors };
  let [cw, ch] = [dims.widthCm, dims.heightCm];
  // A wall piece sized "L 100 W 70" does not say which side is up: the photo decides, the face size must match.
  if (opts.faceAnyOrientation && cw && ch && Math.abs(size.w - ch) + Math.abs(size.h - cw) < Math.abs(size.w - cw) + Math.abs(size.h - ch)) [cw, ch] = [ch, cw];
  const axes: [keyof typeof size, number | null][] = [["w", cw], ["h", ch], ["d", opts.depthVerified ? dims.depthCm : null]];
  let ok = true;
  for (const [k, cat] of axes) {
    if (!cat) continue;
    const e = (size[k] - cat) / cat;
    const pass = Math.abs(e) <= tol[k] + 1e-9;
    ok &&= pass;
    errors[k] = { catalog: cat, mesh: size[k], errorPct: Number((e * 100).toFixed(1)), tolerancePct: Math.round(tol[k] * 100), ok: pass };
  }
  return { ok, errors };
}
