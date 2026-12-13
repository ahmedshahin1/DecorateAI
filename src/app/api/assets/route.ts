/** 3-D Assets studio: catalog list with 3-D status, preparation queue, queue controls and model review. */
import { z } from "zod";
import { api } from "@/server/page-helpers";
import { rateLimit } from "@/lib/rate-limit";
import { enqueuePrep, listAssets, queueAction, queueState, reviewMesh } from "@/server/services/assets-studio";

const uuid = z.string().uuid();
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), items: z.array(z.object({ productId: uuid, variantId: uuid.nullable().default(null) })).min(1).max(500), force: z.boolean().default(false), front: z.boolean().default(false) }),
  z.object({ action: z.enum(["pause", "resume", "cancel_all"]) }),
  z.object({ action: z.enum(["cancel", "retry", "front"]), jobId: uuid }),
  z.object({ action: z.literal("review"), productId: uuid, variantKey: z.string().max(300), decision: z.enum(["approved", "rejected"]).nullable(), note: z.string().max(500).nullable().default(null) }),
]);
const num = (s: string | null) => (s && /^\d+(\.\d+)?$/.test(s) ? Math.round(Number(s) * 100) : null);

export const GET = api(async (req) => {
  const u = new URL(req.url).searchParams;
  if (u.get("queue")) return queueState();
  return listAssets({
    q: (u.get("q") ?? "").trim() || undefined, role: (u.get("role") ?? "").replace(/[^a-z_]/g, "") || undefined, status: (u.get("status") ?? "").replace(/[^a-z_]/g, "") || undefined,
    material: (u.get("material") ?? "").slice(0, 40) || undefined, color: (u.get("color") ?? "").slice(0, 40) || undefined, minPrice: num(u.get("min")), maxPrice: num(u.get("max")), page: Number(u.get("page")) || 1,
  });
});

export const POST = api(async (req, user) => {
  rateLimit(`assets:${user.id}`, 120, 60_000);
  const a = Action.parse(await req.json());
  if (a.action === "prepare") return enqueuePrep(user, a.items, { force: a.force, front: a.front });
  if (a.action === "review") return reviewMesh(user, a.productId, a.variantKey, a.decision, a.note);
  return queueAction(user, a.action, "jobId" in a ? a.jobId : undefined);
});
