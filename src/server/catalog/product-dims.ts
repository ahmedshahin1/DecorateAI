/**
 * Product dimensions for placement: parse → normalise units → validate → fall back.
 *
 * Sources, in priority order:
 *   1. the chosen size/variant label from the merchant ("Size: W 80cm L 100cm H 45cm", "D 50 x H 66 cm",
 *      "120x60x45", "1.2m", "450 mm")
 *   2. the product's own width/height/depth columns (store import / CSV)
 *   3. a typical size for the product type — ONLY as a clearly labelled approximation
 *
 * Values outside a plausible range for the product type are rejected (recorded as issues), never used.
 * Everything is in centimetres.
 */

export type Dims = {
  widthCm: number | null; // left–right as seen from the front
  depthCm: number | null; // front–back (footprint)
  heightCm: number | null;
  /** where the numbers came from */
  source: "variant" | "product" | "typical" | "mixed";
  /** true when any value is a typical-size guess */
  approximate: boolean;
  /** depth not in the catalog: estimated from the category's typical proportions (never checked as catalog data) */
  depthInferred?: boolean;
  issues: string[];
};

/** Typical sizes per product type (cm): [width, depth, height]. Used only when the catalog has nothing. */
export const TYPICAL_CM: Record<string, [number, number, number]> = {
  coffee_table: [110, 60, 42], side_table: [45, 45, 55], dining_table: [180, 90, 75], console: [120, 35, 80], counter: [160, 60, 95],
  seating: [55, 55, 80], floor_lamp: [40, 40, 160], table_lamp: [30, 30, 55], lighting: [40, 40, 45], pendant_light: [40, 40, 45],
  wall_light: [20, 12, 30], planter: [45, 45, 60], fountain: [90, 90, 120], sink: [60, 45, 45], bathroom: [60, 45, 60],
  mirror: [70, 4, 100], wall_art: [70, 4, 90], decor: [20, 20, 30], fireplace: [120, 40, 110],
};

/** Plausible height range per type (cm). Outside → rejected as a data error. */
const HEIGHT_RANGE: Record<string, [number, number]> = {
  coffee_table: [20, 70], side_table: [25, 90], dining_table: [60, 95], console: [50, 120], counter: [60, 130], seating: [30, 130],
  floor_lamp: [60, 260], table_lamp: [15, 100], pendant_light: [8, 200], lighting: [8, 260], wall_light: [5, 120], planter: [5, 250],
  fountain: [30, 300], sink: [5, 120], bathroom: [5, 220], mirror: [20, 250], wall_art: [10, 300], decor: [3, 150], fireplace: [40, 250],
};
const MAX_SPAN = 600; // no single product wider/deeper than 6 m

/** Number in a unit → cm. */
function toCm(n: number, unit: string | undefined): number {
  const u = (unit ?? "cm").toLowerCase();
  if (u === "mm") return n / 10;
  if (u === "m") return n * 100;
  if (u === "in" || u === '"') return n * 2.54;
  return n;
}

/**
 * Parses a free-text size. Supports letter-tagged values (W/L/D/Dia/H, with or without units, any order),
 * "A x B x C" triplets (read as W × D × H) and pairs ("D 40 x H 60").
 */
export function parseSize(text: string | null | undefined): { w: number | null; d: number | null; h: number | null; dia: number | null } {
  const out = { w: null as number | null, d: null as number | null, h: null as number | null, dia: null as number | null };
  if (!text) return out;
  const t = text.replace(/,(?=\d)/g, ".").replace(/[×*]/g, "x");
  const unitOf = (rest: string) => rest.match(/^\s*(mm|cm|m|in)\b/i)?.[1];
  const wl: number[] = []; // W and L values: the longer is the visible width, the shorter the depth
  const tagged = [...t.matchAll(/\b(Width|W|Length|L|D[12](?!\d)|Diameter|Dia|Depth|D|Ø|Height|H)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|in)?/gi)];
  for (const m of tagged) {
    const tag = m[1]!.toLowerCase();
    const v = toCm(Number(m[2]), m[3] ?? unitOf(t.slice((m.index ?? 0) + m[0].length)));
    if (tag.startsWith("h")) out.h = Math.max(out.h ?? 0, v);
    else if (tag === "w" || tag === "width") wl.push(v);
    else if (tag === "l" || tag === "length") wl.push(v); // length = long side seen from the front
    else if (tag === "dia" || tag === "diameter" || tag === "ø" || tag === "d1" || tag === "d2") out.dia = Math.max(out.dia ?? 0, v);
    else out.d = Math.max(out.d ?? 0, v); // "D" in this catalog is depth or diameter; handled below
  }
  if (wl.length) {
    out.w = Math.max(...wl);
    // W and L both given: the shorter is the depth (equal values = a square plan, as deep as it is wide)
    if (wl.length > 1 && out.d === null) out.d = Math.min(...wl);
  }
  if (!tagged.length) {
    const tri = t.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?:\s*x\s*(\d+(?:\.\d+)?))?\s*(mm|cm|m)?/i);
    if (tri) {
      const u = tri[4];
      out.w = toCm(Number(tri[1]), u);
      if (tri[3]) {
        out.d = toCm(Number(tri[2]), u);
        out.h = toCm(Number(tri[3]), u);
      } else out.h = toCm(Number(tri[2]), u);
    }
  }
  return out;
}

/** "Set of 3" / "3 pcs" / "pair" → pieces sold together as one unit. */
export function piecesPerUnit(name: string, label?: string | null): number {
  const t = `${name} ${label ?? ""}`.toLowerCase();
  const m = t.match(/set of (\d+)|(\d+)\s*(?:pcs|pieces|piece set)/);
  if (m) return Math.min(12, Number(m[1] ?? m[2]));
  if (/\bpair\b/.test(t)) return 2;
  return 1;
}

export function normalizeDims(input: {
  role: string;
  variantLabel?: string | null;
  product?: { widthCm?: number | null; heightCm?: number | null; depthCm?: number | null } | null;
}): Dims {
  const issues: string[] = [];
  const v = parseSize(input.variantLabel);
  const roleTypical = TYPICAL_CM[input.role] ?? [50, 50, 60];
  // "D" alone (no W) on a round product is its diameter → it is also its width.
  const vw = v.w ?? v.dia ?? (v.d !== null && v.w === null ? v.d : null);
  const vd = v.d ?? v.dia ?? null;
  let width: number | null = vw, depth: number | null = vd, height: number | null = v.h;
  // Wall pieces (tableaux, mirrors) list their FACE as "L × W" with no height: the two values are the face's sides,
  // not a footprint. Width = the longer side and height = the shorter as a neutral default; the 3-D builder sets
  // portrait/landscape from the photo.
  if ((input.role === "wall_art" || input.role === "mirror") && height === null && v.w !== null && v.d !== null && v.dia === null) {
    height = v.d;
    depth = null;
    issues.push(`face size ${v.w} × ${v.d} cm (orientation from the photo)`);
  }
  let source: Dims["source"] = width || height ? "variant" : "product";
  const p = input.product ?? {};
  if (width === null && p.widthCm) width = p.widthCm;
  if (depth === null && p.depthCm) depth = p.depthCm;
  if (height === null && p.heightCm) height = p.heightCm;
  if (source === "variant" && (vw === null || v.h === null) && (p.widthCm || p.heightCm)) source = "mixed";
  if (source === "product" && !(p.widthCm || p.heightCm)) source = "typical";

  // Validation: reject impossible values rather than distorting the picture.
  // Merchant data wins over our category guess: a height outside the usual range for the category is kept
  // (the product may simply be categorised loosely, e.g. a low "dining" table) and reported; only values that
  // cannot be right for the category at all (typos such as 1 cm or 900 cm) are rejected.
  const [hMin, hMax] = HEIGHT_RANGE[input.role] ?? [3, 300];
  if (height !== null && (height < hMin * 0.4 || height > hMax * 2)) {
    issues.push(`height ${height} cm is implausible for a ${input.role.replace(/_/g, " ")} (expected ${hMin}–${hMax} cm) — ignored`);
    height = null;
  } else if (height !== null && (height < hMin || height > hMax)) {
    issues.push(`height ${height} cm is unusual for a ${input.role.replace(/_/g, " ")} (usually ${hMin}–${hMax} cm) — catalog value used`);
  }
  for (const [k, val] of [["width", width], ["depth", depth]] as const) {
    if (val !== null && (val < 2 || val > MAX_SPAN)) {
      issues.push(`${k} ${val} cm is implausible — ignored`);
      if (k === "width") width = null;
      else depth = null;
    }
  }
  let approximate = false;
  if (width === null && height === null) {
    [width, depth, height] = roleTypical;
    approximate = true;
    source = "typical";
    issues.push("no dimensions in the catalog — typical size used (approximate)");
  }
  // An unknown depth is estimated from the category's typical proportions — flagged, never validated as catalog data.
  const depthInferred = depth === null && width !== null;
  if (depthInferred) depth = Math.round(width! * (roleTypical[1] / roleTypical[0]));
  return { widthCm: width, depthCm: depth, heightCm: height, source, approximate, issues, ...(depthInferred ? { depthInferred } : {}) };
}
