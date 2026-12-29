/**
 * Design versions & items. Versions are immutable once written: every
 * edit creates a NEW version whose parent_id points at the previous one.
 * Item prices are snapshots, so later catalog price changes never rewrite
 * a saved design.
 */
import type pg from "pg";
import { computeBudget } from "@/lib/currency";
import { q, q1, tx } from "@/server/db";
import type { Selection } from "@/server/ai/orchestration/planner";
import { unitPrice } from "@/server/ai/orchestration/planner";

export type ItemRow = {
  id?: string;
  product_id: string | null;
  variant_id: string | null;
  quantity: number;
  unit_price_minor: number | null;
  currency: string;
  name_snapshot: string;
  variant_label_snapshot: string | null;
  image_url_snapshot: string | null;
  product_url_snapshot: string | null;
  design_role: string | null;
  placement: string | null;
  rationale: string | null;
};

export type VersionRow = {
  id: string;
  room_id: string;
  parent_id: string | null;
  version_number: number;
  status: string;
  image_status: "none" | "generating" | "current" | "stale" | "failed";
  change_summary: string | null;
  prompt: string | null;
  brief: Record<string, unknown> | null;
  plan: Record<string, unknown> | null;
  source_image_id: string | null;
  image_path: string | null;
  image_meta: Record<string, unknown> | null;
  validation: Record<string, unknown> | null;
  warnings: string[];
  subtotal_minor: number;
  currency: string;
  budget_minor: number | null;
  created_at: string;
};

export function selectionToItem(s: Selection, currency: string): ItemRow {
  return {
    product_id: s.product.id,
    variant_id: s.variant?.id ?? null,
    quantity: s.quantity,
    unit_price_minor: unitPrice(s),
    currency,
    name_snapshot: s.product.name,
    variant_label_snapshot: s.variant?.label ?? null,
    image_url_snapshot: s.variant?.image_url ?? s.product.image_url,
    product_url_snapshot: s.variant?.purchase_url ?? s.product.official_url,
    design_role: s.product.role,
    placement: s.placement || null,
    rationale: s.rationale || null,
  };
}

async function insertItems(c: pg.PoolClient, versionId: string, items: ItemRow[]) {
  let pos = 0;
  for (const it of items) {
    await c.query(
      `insert into design_items(design_version_id, product_id, variant_id, quantity, unit_price_minor, currency, name_snapshot, variant_label_snapshot,
         image_url_snapshot, product_url_snapshot, design_role, placement, rationale, position)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [versionId, it.product_id, it.variant_id, it.quantity, it.unit_price_minor, it.currency, it.name_snapshot, it.variant_label_snapshot, it.image_url_snapshot, it.product_url_snapshot, it.design_role, it.placement, it.rationale, pos++],
    );
  }
}

export async function createVersion(input: {
  roomId: string;
  parentId: string | null;
  userId: string;
  currency: string;
  budgetMinor: number | null;
  items: ItemRow[];
  prompt: string | null;
  brief: unknown;
  plan: unknown;
  warnings: string[];
  changeSummary: string;
  sourceImageId: string | null;
  imagePath: string | null;
  imageMeta: unknown;
  imageStatus: VersionRow["image_status"];
  sceneEdits?: unknown;
}): Promise<VersionRow> {
  const budget = computeBudget(input.items, input.budgetMinor);
  const validation = { budget, item_count: input.items.length, validated_at: new Date().toISOString() };
  return tx(async (c) => {
    // Serialise version numbering per room.
    await c.query("select id from rooms where id=$1 for update", [input.roomId]);
    const n = (await c.query<{ n: number }>("select coalesce(max(version_number),0)+1 as n from design_versions where room_id=$1", [input.roomId])).rows[0]!.n;
    const v = await c.query<VersionRow>(
      `insert into design_versions(room_id, parent_id, version_number, status, image_status, change_summary, prompt, brief, plan, source_image_id,
          image_path, image_meta, validation, warnings, subtotal_minor, currency, budget_minor, created_by)
       values ($1,$2,$3,'ready',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning *`,
      [
        input.roomId, input.parentId, n, input.imageStatus, input.changeSummary.slice(0, 300), input.prompt, JSON.stringify(input.brief ?? null), JSON.stringify(input.plan ?? null),
        input.sourceImageId, input.imagePath, input.imageMeta == null ? null : JSON.stringify(input.imageMeta), JSON.stringify(validation), JSON.stringify(input.warnings.slice(0, 20)),
        budget.subtotal_minor, input.currency, input.budgetMinor, input.userId,
      ],
    );
    await insertItems(c, v.rows[0]!.id, input.items);
    if (input.sceneEdits) await c.query("update design_versions set scene_edits=$2 where id=$1", [v.rows[0]!.id, JSON.stringify(input.sceneEdits)]);
    return v.rows[0]!;
  });
}

export async function getVersion(versionId: string): Promise<VersionRow | null> {
  return q1<VersionRow>("select * from design_versions where id=$1", [versionId]);
}

export async function getItems(versionId: string): Promise<(ItemRow & { id: string; position: number })[]> {
  return q("select * from design_items where design_version_id=$1 order by position", [versionId]);
}

/** Creates a child version with modified items. The image is carried over but marked stale. */
export async function deriveVersion(parent: VersionRow, userId: string, items: ItemRow[], summary: string, extraWarnings: string[] = [], budgetMinor?: number | null, sceneEdits?: unknown, plan: VersionRow["plan"] = parent.plan): Promise<VersionRow> {
  return createVersion({
    roomId: parent.room_id,
    parentId: parent.id,
    userId,
    currency: parent.currency,
    budgetMinor: budgetMinor === undefined ? parent.budget_minor : budgetMinor,
    items,
    prompt: parent.prompt,
    brief: parent.brief,
    plan,
    warnings: extraWarnings,
    changeSummary: summary,
    sourceImageId: parent.source_image_id,
    imagePath: parent.image_path,
    imageMeta: parent.image_meta,
    imageStatus: parent.image_path ? "stale" : "none",
    // The 3-D editor layout carries over (pieces of a replaced product go back to the automatic layout).
    sceneEdits: sceneEdits ?? (parent as VersionRow & { scene_edits?: unknown }).scene_edits ?? null,
  });
}

export async function latestVersion(roomId: string): Promise<VersionRow | null> {
  return q1<VersionRow>("select * from design_versions where room_id=$1 order by version_number desc limit 1", [roomId]);
}
