/**
 * Zod schemas for every structured AI output. Model output is untrusted:
 * it is always parsed with these before the app uses it.
 */
import { z } from "zod";

/** Normalised furniture/decor roles the planner understands (see catalog-import ROLE_BY_CATEGORY). */
export const DESIGN_ROLES = [
  "seating", "coffee_table", "side_table", "dining_table", "console", "counter",
  "pendant_light", "wall_light", "table_lamp", "floor_lamp", "lighting",
  "planter", "fountain", "sink", "bathroom", "mirror", "wall_art", "decor", "fireplace",
] as const;
export const DesignRole = z.enum(DESIGN_ROLES);
export type DesignRole = z.infer<typeof DesignRole>;

export const ROOM_TYPES = ["living_room", "bedroom", "bathroom", "kitchen", "dining_room", "office", "entrance", "outdoor", "commercial", "hotel", "retail", "other"] as const;
export const RoomType = z.enum(ROOM_TYPES);

// Model output is clipped rather than rejected: a long palette name should not discard a whole valid plan.
const clip = (n: number) => z.coerce.string().transform((s) => s.slice(0, n));
const str = clip(400);
const strList = z.array(clip(60)).default([]).transform((a) => a.slice(0, 20));

export const RoomAnalysisSchema = z.object({
  room_type: RoomType.catch("other"),
  architectural_elements: strList,
  windows: str.default("unknown"),
  doors: str.default("unknown"),
  existing_furniture: strList,
  flooring: str.default("unknown"),
  walls: str.default("unknown"),
  lighting: str.default("unknown"),
  palette: strList,
  layout_notes: str.default(""),
  placement_constraints: strList,
  uncertain_observations: strList,
});
export type RoomAnalysis = z.infer<typeof RoomAnalysisSchema>;

export const DesignBriefSchema = z.object({
  room_type: RoomType.catch("living_room"),
  styles: strList,
  colors: strList,
  materials: strList,
  include_roles: z.array(DesignRole.catch("decor")).default([]).transform((a) => [...new Set(a)].slice(0, 12)),
  exclude_roles: z.array(DesignRole.catch("decor")).default([]).transform((a) => [...new Set(a)].slice(0, 12)),
  /** Pieces per role when the client asked for more than one ("two side tables"). */
  quantities: z.record(z.string(), z.coerce.number().int().min(1).max(20)).catch({}).default({}),
  /** Budget in MAJOR units as the user said it; converted to minor units by the backend. */
  budget_max: z.coerce.number().nonnegative().nullable().catch(null).default(null),
  budget_min: z.coerce.number().nonnegative().nullable().catch(null).default(null),
  preserve_architecture: z.boolean().default(true),
  notes: str.default(""),
  clarification_questions: z.array(str).default([]).transform((a) => a.slice(0, 3)),
});
export type DesignBrief = z.infer<typeof DesignBriefSchema>;

export const PlanSelectionSchema = z.object({
  ref: clip(20), // short alias such as "P3" or "P3V2" given to the model
  quantity: z.coerce.number().int().min(1).max(20).catch(1).default(1),
  placement: str.default(""),
  rationale: str.default(""),
});

export const DesignPlanSchema = z.object({
  concept: clip(800),
  palette: strList,
  selections: z.array(PlanSelectionSchema).transform((a) => a.slice(0, 15)),
  layout_constraints: strList,
  warnings: z.array(str).default([]).transform((a) => a.slice(0, 10)),
  assumptions: z.array(str).default([]).transform((a) => a.slice(0, 10)),
});
export type DesignPlanModelOutput = z.infer<typeof DesignPlanSchema>;

export const EDIT_ACTIONS = [
  "GENERATE_DESIGN", "REPLACE_PRODUCT", "REMOVE_PRODUCT", "ADD_PRODUCT", "CHANGE_VARIANT", "CHANGE_STYLE",
  "MOVE_PRODUCT", "CHANGE_BUDGET", "UPDATE_PREFERENCES", "REQUEST_ALTERNATIVES", "ASK_PRODUCT_QUESTION", "REGENERATE_REGION", "REGENERATE_DESIGN",
] as const;
export const EditAction = z.enum(EDIT_ACTIONS);
export type EditAction = z.infer<typeof EditAction>;

export const IntentSchema = z.object({
  action: EditAction,
  target_role: DesignRole.nullable().catch(null).default(null),
  target_text: clip(120).nullable().catch(null).default(null),
  price_direction: z.enum(["cheaper", "premium", "any"]).catch("any").default("any"),
  budget_max: z.coerce.number().nonnegative().nullable().catch(null).default(null),
  variant_hint: clip(80).nullable().catch(null).default(null),
  style: clip(80).nullable().catch(null).default(null),
  move_to: z.enum(["window", "door", "corner", "left", "right", "center", "front", "back", "near"]).nullable().catch(null).default(null),
  near_role: DesignRole.nullable().catch(null).default(null),
});
export type Intent = z.infer<typeof IntentSchema>;

/** The persisted plan (after ids are validated and mapped back from aliases). */
export type PersistedPlan = {
  concept: string;
  palette: string[];
  layout_constraints: string[];
  assumptions: string[];
  planner: string;
  catalog_limitations: string[];
  /** The client's wishes for where a product stands; `at` tells a new wish from one already drawn. */
  moves?: ProductMove[];
};
export type ProductMove = { product_id: string; to: NonNullable<Intent["move_to"]>; near_product_id?: string | null; at: number };
