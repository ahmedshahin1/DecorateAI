/**
 * Read model for the design workspace (one call, polled while a job runs).
 * The response shape is a public API contract reused by a future mobile app.
 */
import { computeBudget } from "@/lib/currency";
import type { CurrentUser } from "@/server/auth/session";
import { assertRoomAccess } from "@/server/authorization";
import { q, q1 } from "@/server/db";
import { describeAIMode, syncOnlineConsent } from "@/server/ai/registry";
import { listMessages } from "./conversations";
import { getItems } from "./designs";
import { usageSummary } from "./usage";
import { catalogStrict } from "./catalog";

export async function getRoomState(user: CurrentUser, roomId: string, versionId?: string | null) {
  await assertRoomAccess(user, roomId);
  const room = await q1<{ id: string; name: string; room_type: string; budget_minor: number | null; project_id: string; project_name: string; currency: string; preferences: unknown }>(
    `select r.id, r.name, r.room_type, r.budget_minor, r.project_id, p.name as project_name, p.currency, r.preferences
       from rooms r join projects p on p.id = r.project_id where r.id = $1`,
    [roomId],
  );
  const images = await q<{ id: string; width: number; height: number; created_at: string }>("select id, width, height, created_at from room_images where room_id=$1 order by created_at desc", [roomId]);
  const versions = await q<{ id: string; version_number: number; change_summary: string | null; image_status: string; subtotal_minor: number; created_at: string; parent_id: string | null }>(
    "select id, version_number, change_summary, image_status, subtotal_minor, created_at, parent_id from design_versions where room_id=$1 order by version_number desc",
    [roomId],
  );
  const selectedId = versionId && versions.some((v) => v.id === versionId) ? versionId : versions[0]?.id ?? null;
  let current = null;
  if (selectedId) {
    const v = (await q1<Record<string, unknown> & { id: string; budget_minor: number | null; currency: string; image_path: string | null; source_image_id: string | null }>("select * from design_versions where id=$1", [selectedId]))!;
    const items = await getItems(selectedId);
    const productIds = items.map((i) => i.product_id).filter((x): x is string => !!x);
    const variants = productIds.length
      ? await q<{ id: string; product_id: string; label: string; price_minor: number | null; availability: string }>(
          `select v.id, v.product_id, v.label, pp.price_minor, v.availability from product_variants v
             join product_prices pp on pp.variant_id = v.id and pp.currency = $2 ${catalogStrict() ? "and pp.source = 'merchant_price_list_csv'" : ""}
            where v.product_id = any($1::uuid[]) and v.availability <> 'out_of_stock' order by pp.price_minor, v.position`,
          [productIds, v.currency],
        )
      : [];
    const saved = productIds.length ? new Set((await q<{ product_id: string }>("select product_id from saved_products where user_id=$1 and product_id = any($2::uuid[])", [user.id, productIds])).map((r) => r.product_id)) : new Set<string>();
    const merchants = productIds.length ? await q<{ id: string; merchant: string; official_url: string | null }>("select p.id, p.official_url, o.name as merchant from products p join organizations o on o.id=p.merchant_org_id where p.id = any($1::uuid[])", [productIds]) : [];
    current = {
      id: v.id,
      version_number: v.version_number,
      image_status: String(v.image_status),
      image_url: v.image_path ? `/api/files/design/${v.id}?t=${encodeURIComponent(String(v.image_path).slice(-12))}` : null,
      source_image_url: v.source_image_id ? `/api/files/room/${v.source_image_id}` : null,
      image_meta: v.image_meta,
      scene_edits: (v.scene_edits ?? null) as { instances: { productId: string; position: { x: number; y: number; z: number }; rotationY: number; support?: string }[] } | null,
      plan: v.plan,
      brief: v.brief,
      warnings: v.warnings,
      change_summary: v.change_summary,
      currency: v.currency,
      budget: computeBudget(items, v.budget_minor),
      items: items.map((i) => ({
        ...i,
        merchant: merchants.find((m) => m.id === i.product_id)?.merchant ?? null,
        saved: !!i.product_id && saved.has(i.product_id),
        variants: variants.filter((x) => x.product_id === i.product_id).map(({ product_id: _p, ...rest }) => rest),
        official_url: merchants.find((m) => m.id === i.product_id)?.official_url ?? null,
        // The clean photo of the piece alone, the same one the AI picture is made from.
        photo_url: i.product_id ? `/api/products/${i.product_id}/photo${i.variant_id ? `?v=${i.variant_id}` : ""}` : i.image_url_snapshot,
        out_url: i.product_id ? `/api/out/${i.product_id}${i.variant_id ? `?v=${i.variant_id}` : ""}` : null,
      })),
    };
  }
  const jobs = await q<{ id: string; kind: string; status: string; progress: number; progress_message: string | null; error: string | null; design_version_id: string | null; created_at: string }>(
    "select id, kind, status, progress, progress_message, error, design_version_id, created_at from generation_jobs where room_id=$1 order by created_at desc limit 5",
    [roomId],
  );
  const shares = selectedId ? await q<{ id: string; created_at: string }>("select id, created_at from share_links where design_version_id=$1 and revoked_at is null", [selectedId]) : [];
  return {
    room,
    images: images.map((i) => ({ ...i, url: `/api/files/room/${i.id}`, thumb_url: `/api/files/room/${i.id}?thumb=1` })),
    versions,
    current,
    messages: await listMessages(roomId),
    jobs,
    active_job: jobs.find((j) => j.status === "QUEUED" || j.status === "PROCESSING") ?? null,
    shares,
    usage: await usageSummary(user.id),
    ai: (await syncOnlineConsent(user.id), describeAIMode()),
  };
}

export type RoomState = Awaited<ReturnType<typeof getRoomState>>;
