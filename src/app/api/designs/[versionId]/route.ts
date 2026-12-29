/**
 * Direct design edits from the product panel. Each mutating action
 * returns the NEW version id (previous versions are never modified).
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { assertVersionAccess } from "@/server/authorization";
import { q, q1 } from "@/server/db";
import { api } from "@/server/page-helpers";
import { rateLimit } from "@/lib/rate-limit";
import { addProduct, alternativesFor, applyBudgetOption, budgetOptions, changeQuantity, changeVariant, removeItem, replaceItem, requestRender, saveSceneEdits } from "@/server/services/editing";

const uuid = z.string().uuid();
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("replace"), itemId: uuid, productId: uuid, variantId: uuid.nullable().default(null) }),
  z.object({ action: z.literal("remove"), itemId: uuid }),
  z.object({ action: z.literal("add"), productId: uuid, variantId: uuid.nullable().default(null) }),
  z.object({ action: z.literal("variant"), itemId: uuid, variantId: uuid }),
  z.object({ action: z.literal("quantity"), itemId: uuid, quantity: z.number().int() }),
  z.object({ action: z.literal("render"), idempotencyKey: z.string().min(8).max(80), style: z.enum(["products"]).default("products"), mode: z.enum(["ai_photo", "3d", "2d_preview"]).default("ai_photo") }),
  z.object({ action: z.literal("option"), kind: z.enum(["value", "premium"]) }),
  z.object({ action: z.literal("share") }),
  z.object({
    action: z.literal("scene"),
    pieces: z.array(z.object({
      productId: uuid,
      position: z.object({ x: z.number().min(-30).max(30), y: z.number().min(-1).max(6), z: z.number().min(-60).max(5) }),
      rotationY: z.number().min(-720).max(720),
      support: z.string().max(80).optional(),
    })).max(200),
  }),
  z.object({ action: z.literal("revoke_share"), shareId: uuid }),
]);

type Ctx = { params: Promise<{ versionId: string }> };

export const GET = api<Ctx>(async (req, user, ctx) => {
  const { versionId } = await ctx.params;
  const url = new URL(req.url);
  if (url.searchParams.has("options")) return { options: (await budgetOptions(user, versionId)).map(({ kind, total_minor, picks }) => ({ kind, total_minor, names: picks.map((p) => p.product.name) })) };
  const itemId = uuid.parse(url.searchParams.get("itemId"));
  const dir = z.enum(["cheaper", "premium", "any"]).catch("any").parse(url.searchParams.get("direction"));
  return { alternatives: await alternativesFor(user, versionId, itemId, dir) };
});

export const POST = api<Ctx>(async (req, user, ctx) => {
  const { versionId } = await ctx.params;
  rateLimit(`edit:${user.id}`, 60, 60_000);
  const a = Action.parse(await req.json());
  switch (a.action) {
    case "replace":
      return { versionId: (await replaceItem(user, versionId, a.itemId, a.productId, a.variantId)).id };
    case "remove":
      return { versionId: (await removeItem(user, versionId, a.itemId)).id };
    case "add":
      return { versionId: (await addProduct(user, versionId, a.productId, a.variantId)).id };
    case "variant":
      return { versionId: (await changeVariant(user, versionId, a.itemId, a.variantId)).id };
    case "quantity":
      return { versionId: (await changeQuantity(user, versionId, a.itemId, a.quantity)).id };
    case "option":
      return { versionId: (await applyBudgetOption(user, versionId, a.kind)).id };
    case "scene":
      return { versionId: (await saveSceneEdits(user, versionId, a.pieces)).id };
    case "render":
      return { jobId: (await requestRender(user, versionId, a.idempotencyKey, a.style, a.mode)).id, versionId };
    case "share": {
      await assertVersionAccess(user, versionId);
      const token = randomBytes(24).toString("base64url");
      await q("insert into share_links(token_hash, design_version_id, created_by, expires_at) values ($1,$2,$3, now() + interval '90 days')", [createHash("sha256").update(token).digest("hex"), versionId, user.id]);
      return { token };
    }
    case "revoke_share": {
      await assertVersionAccess(user, versionId);
      const r = await q1("update share_links set revoked_at=now() where id=$1 and design_version_id=$2 returning id", [a.shareId, versionId]);
      return { revoked: !!r };
    }
  }
});
