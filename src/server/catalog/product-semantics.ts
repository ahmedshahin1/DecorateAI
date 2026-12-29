/**
 * Product understanding: what a catalog product IS, how it is mounted and where it belongs — from the merchant's
 * category, the product name, the chosen variant and the description together (never from shape alone).
 *
 * The merchant category (design_role from the catalog import) is authoritative. Text signals can only:
 *   - override it when the chosen VARIANT names a different object (e.g. "Oliva Limestone Set — 1 Wall Sconce"
 *     sold under Wall Art is a wall light), recorded as a conflict;
 *   - flag a conflict (name says "sink", category says fountain) — the category is kept and the item is marked
 *     for review instead of guessing.
 * The renderer then refuses contexts that contradict the function (a bathroom sink in a living room, a wall light
 * on the floor, a pendant without a ceiling).
 */

export type Mount = "floor" | "wall" | "ceiling" | "surface";

export type ProductSemantics = {
  role: string; // effective placement role
  categoryRole: string | null;
  function: string; // plain-language function
  mount: Mount;
  roomTypes: string[] | "any";
  outdoor: boolean;
  isSet: boolean;
  /** Products sold as a whole set or piece by piece ("Mirror Only", "Sink Only", "all set"): what this option is; null = an ordinary product. */
  piece: string | null;
  /** How many of that piece one unit holds ("2 Wall Sconce" = 2). */
  pieces: number;
  placeable: boolean; // false for material samples / test listings — never rendered into a room
  conflicts: string[];
  confidence: number; // 0..1, lowered by conflicts
};

type Profile = { function: string; mount: Mount; rooms: string[] | "any" };

const INDOOR_LIVING = ["living_room", "bedroom", "dining_room", "office", "entrance", "hotel", "commercial", "retail", "other"];
const PROFILES: Record<string, Profile> = {
  seating: { function: "seat (chair, stool or bench)", mount: "floor", rooms: "any" },
  coffee_table: { function: "low table in front of seating", mount: "floor", rooms: [...INDOOR_LIVING, "outdoor"] },
  side_table: { function: "small table beside seating or a bed", mount: "floor", rooms: "any" },
  dining_table: { function: "dining table", mount: "floor", rooms: ["dining_room", "kitchen", "living_room", "hotel", "commercial", "outdoor", "other"] },
  console: { function: "console against a wall", mount: "floor", rooms: [...INDOOR_LIVING] },
  counter: { function: "reception / bar counter", mount: "floor", rooms: ["kitchen", "commercial", "retail", "hotel", "entrance", "other"] },
  fireplace: { function: "decorative fireplace", mount: "floor", rooms: ["living_room", "bedroom", "hotel", "commercial", "other"] },
  pendant_light: { function: "ceiling pendant light", mount: "ceiling", rooms: "any" },
  lighting: { function: "ceiling light", mount: "ceiling", rooms: "any" },
  wall_light: { function: "wall-mounted light (sconce)", mount: "wall", rooms: "any" },
  floor_lamp: { function: "floor-standing lamp", mount: "floor", rooms: [...INDOOR_LIVING] },
  table_lamp: { function: "lamp that stands on a table", mount: "surface", rooms: [...INDOOR_LIVING] },
  planter: { function: "plant pot / planter", mount: "floor", rooms: "any" },
  fountain: { function: "water fountain", mount: "floor", rooms: ["outdoor", "entrance", "hotel", "commercial", "retail", "other"] },
  sink: { function: "bathroom sink / washbasin", mount: "surface", rooms: ["bathroom"] },
  bathroom: { function: "bathroom fixture", mount: "floor", rooms: ["bathroom"] },
  mirror: { function: "wall mirror", mount: "wall", rooms: "any" },
  wall_art: { function: "decorative wall object", mount: "wall", rooms: "any" },
  decor: { function: "decorative object (vase, bowl, ashtray)", mount: "surface", rooms: "any" },
};

/** Strong text signals (name / variant). Order matters: most specific first. */
const SIGNALS: [RegExp, string][] = [
  [/\bwall\s*sconces?\b|\bsconces?\b|\bwall\s*(?:light|lamp)s?\b/i, "wall_light"],
  [/\bpendants?\b|\bchandeliers?\b/i, "pendant_light"],
  [/\b(?:floor|stand(?:ing)?)\s*lamps?\b/i, "floor_lamp"],
  [/\btable\s*lamps?\b|\bdesk\s*lamps?\b/i, "table_lamp"],
  [/\bwash\s*basins?\b|\bsinks?\b|\bvanity\b/i, "sink"],
  [/\bmirrors?\b/i, "mirror"],
  [/\bfountains?\b/i, "fountain"],
  [/\bcoffee\s*tables?\b|\bcoffe\s*table\b/i, "coffee_table"],
  [/\bside\s*tables?\b|\bend\s*tables?\b/i, "side_table"],
  [/\bdin{1,2}ing\s*tables?\b/i, "dining_table"],
  [/\bconsoles?\b/i, "console"],
  [/\bcounters?\b/i, "counter"],
  [/\bfireplaces?\b/i, "fireplace"],
  [/\bchairs?\b|\bstools?\b|\bbench(?:es)?\b|\bsofas?\b|\bseats?\b/i, "seating"],
  [/\bplanters?\b|\bplant\s*pots?\b|\bpots?\b/i, "planter"],
  [/\bvases?\b|\bashtrays?\b|\bbowls?\b|\bbaskets?\b/i, "decor"],
  [/\bwall\s*art\b|\bwall\s*panels?\b/i, "wall_art"],
];

/** Roles that are interchangeable for this check (same function family). */
const FAMILY: Record<string, string> = { pendant_light: "ceiling_light", lighting: "ceiling_light", sink: "sink", bathroom: "sink", coffee_table: "table", side_table: "table", dining_table: "table" };
const family = (r: string) => FAMILY[r] ?? r;

/**
 * Options of a product that is sold as a set and in pieces. The set's photo shows everything together, so a single piece needs its own
 * photo: a customer who orders the basin must not see the mirror.
 */
const PIECES: [RegExp, string][] = [[/\ball\s*set\b|\bfull\s*set\b|\bcomplete\s*set\b/i, "set"], [/\bmirror\s*(?:only\b|:)/i, "mirror"], [/\bshelf\s*(?:only\b|:)/i, "shelf"], [/\b(?:sink|basin)\s*(?:only\b|:)/i, "sink"], [/\bconsole\s*(?:only\b|:)/i, "console"], [/\babagora\s*(?:only\b|:)/i, "floor_lamp"], [/\btableau\b/i, "wall_art"], [/\b\d+\s*wall\s*sconces?\b/i, "wall_light"]];
export const pieceOf = (label: string | null | undefined): string | null => PIECES.find(([re]) => label && re.test(label))?.[1] ?? null;

function signal(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const [re, role] of SIGNALS) if (re.test(text)) return role;
  return null;
}

export function productSemantics(p: { name: string; categoryRole: string | null; variantLabel?: string | null; description?: string | null; categorySlug?: string | null }): ProductSemantics {
  const conflicts: string[] = [];
  if (!p.categoryRole && /\bsamples?\b|\btest(?:ing)?\b/i.test(p.name)) {
    return { role: "decor", categoryRole: null, function: "material sample / test listing", mount: "surface", roomTypes: [], outdoor: false, isSet: false, piece: null, pieces: 1, placeable: false, conflicts: ["not a furniture or decor product — never placed in a room"], confidence: 1 };
  }
  const nameRole = signal(p.name);
  const variantRole = signal(p.variantLabel);
  let role = p.categoryRole ?? nameRole ?? variantRole ?? signal(p.description?.slice(0, 400)) ?? "decor";
  if (!p.categoryRole && !nameRole && !variantRole) conflicts.push("no category and no clear product type in the name — function inferred from the description");

  // A variant that names a different object wins (it is what the customer buys), e.g. "1 Wall Sconce".
  if (variantRole && family(variantRole) !== family(role)) {
    conflicts.push(`variant "${p.variantLabel}" is a ${PROFILES[variantRole]!.function}, catalog category says ${PROFILES[role]?.function ?? role} — variant used`);
    role = variantRole;
  } else if (nameRole && family(nameRole) !== family(role)) {
    // "Basin" inside the fountain category is a fountain basin; a "planter" named "Pot" is a planter, etc.
    // Category kept; the disagreement is reported instead of guessed.
    const benign = (role === "fountain" && /basin|orbs?|pillar|stone/i.test(p.name)) || (role === "coffee_table" && nameRole === "side_table");
    if (!benign) conflicts.push(`name suggests ${PROFILES[nameRole]!.function}, catalog category says ${PROFILES[role]?.function ?? role} — category kept, check the product`);
  }
  const piece = pieceOf(p.variantLabel);
  if (piece && PROFILES[piece]) role = piece;
  const prof = PROFILES[role] ?? PROFILES.decor!;
  const text = `${p.name} ${p.variantLabel ?? ""} ${p.categorySlug ?? ""}`;
  const outdoor = /\boutdoor\b|\bgarden\b/i.test(text);
  // A variant naming ONE piece ("1 Wall Sconce", "Mirror Only") of a set is a single object.
  const singleVariant = !!p.variantLabel && (/\b(?:1|one)\s+(?!x\b)[a-z]|\bonly\b|\bsingle\b/i.test(p.variantLabel) || (!!variantRole && role === variantRole && !/\bset\b|\bpair\b/i.test(p.variantLabel)));
  const isSet = !singleVariant && /\bset\b|\bpair\b|\(\s*\d+\s*pieces?\s*\)/i.test(`${p.name} ${p.variantLabel ?? ""}`) && !/\(1 piece\)/i.test(p.name);
  return {
    role,
    categoryRole: p.categoryRole,
    function: prof.function,
    mount: prof.mount,
    roomTypes: prof.rooms,
    outdoor,
    isSet: piece ? piece === "set" : isSet,
    piece,
    pieces: piece === "wall_light" ? Math.min(6, Number(p.variantLabel!.match(/(\d+)\s*wall\s*sconce/i)?.[1] ?? 1)) : 1,
    placeable: true,
    conflicts,
    confidence: conflicts.length ? 0.6 : 1,
  };
}

/** Is this product allowed in this room type? Returns the reason when not. */
export function fitsRoom(s: ProductSemantics, roomType: string | null | undefined): { ok: boolean; reason?: string } {
  const rt = roomType || "other";
  if (!s.placeable) return { ok: false, reason: s.function };
  if (s.roomTypes !== "any" && !s.roomTypes.includes(rt)) return { ok: false, reason: `${s.function} — not used in a ${rt.replace(/_/g, " ")}` };
  if (s.outdoor && !["outdoor", "hotel", "commercial", "other"].includes(rt)) return { ok: true, reason: "outdoor product shown indoors" };
  return { ok: true };
}

/**
 * Asset cache key for a design item: a variant that is ONE piece of a set ("1 Wall Sconce", "Mirror Only") gets its
 * own reference with one piece cut out; every other variant shares the product's default reference.
 */
export function assetVariant(sem: ProductSemantics, name: string): { variantKey: string; isSet: boolean } {
  if (sem.piece) return sem.piece === "set" ? { variantKey: "set", isSet: true } : { variantKey: `single:${sem.piece}`, isSet: false };
  const nameIsSet = /\bset\b|\bpair\b/i.test(name);
  if (nameIsSet && !sem.isSet) return { variantKey: `single:${sem.role}`, isSet: false };
  return { variantKey: "", isSet: sem.isSet };
}
