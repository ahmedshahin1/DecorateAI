/**
 * Does it fit? Simple, checkable advice from the room's size and the products' catalog sizes.
 *
 * Every number about the room says where it comes from, and the advice says so too:
 *   estimated – read from one photo with typical heights (a ceiling of 2.70 m, a door of 2.05 m, a camera held at 1.40 m).
 *               One photo cannot give a guaranteed size: treat it as ± 25 % and measure before ordering.
 *   confirmed – the client typed in a length they measured; the whole scene is scaled to it.
 *   device    – measured by a phone or tablet with a depth sensor or AR (nothing sends this yet; see docs/AR.md).
 */
export type SizeSource = "estimated" | "confirmed" | "device";
export type RoomSizes = { source: SizeSource; wall_width_cm: number; depth_cm: number; ceiling_height_cm: number };
export type FitItem = { name: string; role: string; quantity: number; w: number | null; d: number | null; h: number | null };
export type FitAdvice = { kind: "too_wide" | "too_high" | "narrow_passage" | "crowded"; /** product, when it is about one */ name?: string; /** the numbers behind it, cm (or % for "crowded") */ size: number; room: number };

/** How far off an estimate from one photo can be. Used to word the advice, never to hide it. */
export const ESTIMATE_ERROR = 0.25;
/** Room to walk past furniture, cm. */
export const PASSAGE_CM = 75;
const ON_FLOOR = /^(coffee_table|side_table|dining_table|seating|console|counter|planter|floor_lamp|fountain|fireplace)$/, STANDS_OR_HANGS_ON_WALL = /^(console|fireplace|mirror|wall_art|counter|sink|bathroom)$/;

export function fitAdvice(room: RoomSizes, items: FitItem[]): FitAdvice[] {
  const out: FitAdvice[] = [];
  let floor = 0;
  for (const i of items) {
    if (i.w && STANDS_OR_HANGS_ON_WALL.test(i.role) && i.w > room.wall_width_cm) out.push({ kind: "too_wide", name: i.name, size: i.w, room: room.wall_width_cm });
    else if (i.w && i.d && ON_FLOOR.test(i.role) && Math.min(room.wall_width_cm - i.w, room.wall_width_cm) < PASSAGE_CM) out.push({ kind: "narrow_passage", name: i.name, size: i.w, room: room.wall_width_cm });
    if (i.h && !/pendant|lighting/.test(i.role) && i.h > room.ceiling_height_cm - 5) out.push({ kind: "too_high", name: i.name, size: i.h, room: room.ceiling_height_cm });
    if (i.w && ON_FLOOR.test(i.role)) floor += (i.w * (i.d ?? i.w) * i.quantity) / (room.wall_width_cm * room.depth_cm);
  }
  // Designers keep well over half of the floor free to walk.
  if (floor > 0.4) out.push({ kind: "crowded", size: Math.round(floor * 100), room: 40 });
  return out;
}
