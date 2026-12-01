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

const str = z.string().max(400);
const strList = z.array(z.string().max(60)).max(20).default([]);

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
  include_roles: z.array(DesignRole.catch("decor")).max(12).default([]),
  exclude_roles: z.array(DesignRole.catch("decor")).max(12).default([]),
  /** Budget in MAJOR units as the user said it; converted to minor units by the backend. */
  budget_max: z.number().nonnegative().nullable().default(null),
  budget_min: z.number().nonnegative().nullable().default(null),
  preserve_architecture: z.boolean().default(true),
  notes: str.default(""),
  clarification_questions: z.array(str).max(3).default([]),
});
export type DesignBrief = z.infer<typeof DesignBriefSchema>;

export const PlanSelectionSchema = z.object({
  ref: z.string().max(20), // short alias such as "P3" or "P3V2" given to the model
  quantity: z.number().int().min(1).max(20).default(1),
  placement: str.default(""),
  rationale: str.default(""),
});

export const DesignPlanSchema = z.object({
  concept: z.string().max(800),
  palette: strList,
  selections: z.array(PlanSelectionSchema).max(15),
  layout_constraints: strList,
  warnings: z.array(str).max(10).default([]),
  assumptions: z.array(str).max(10).default([]),
});
export type DesignPlanModelOutput = z.infer<typeof DesignPlanSchema>;

export const EDIT_ACTIONS = [
  "GENERATE_DESIGN", "REPLACE_PRODUCT", "REMOVE_PRODUCT", "ADD_PRODUCT", "CHANGE_VARIANT", "CHANGE_STYLE",
  "CHANGE_BUDGET", "UPDATE_PREFERENCES", "REQUEST_ALTERNATIVES", "ASK_PRODUCT_QUESTION", "REGENERATE_REGION", "REGENERATE_DESIGN",
] as const;
export const EditAction = z.enum(EDIT_ACTIONS);
export type EditAction = z.infer<typeof EditAction>;

export const IntentSchema = z.object({
  action: EditAction,
  target_role: DesignRole.nullable().catch(null).default(null),
  target_text: z.string().max(120).nullable().default(null),
  price_direction: z.enum(["cheaper", "premium", "any"]).default("any"),
  budget_max: z.number().nonnegative().nullable().default(null),
  variant_hint: z.string().max(80).nullable().default(null),
  style: z.string().max(80).nullable().default(null),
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
};
