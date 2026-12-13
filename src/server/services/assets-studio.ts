/**
 * 3-D Assets studio: the catalog's products with their 3-D preparation state, one product's full asset record
 * (photos → isolated / completed reference → reconstruction attempts → validated model + views), the preparation
 * queue (prepare_mesh jobs: pause / resume / cancel / retry / move to front) and the user's review of approximate models.
 */
import { getSetting } from "@/server/services/app-settings";
import { HttpError } from "@/server/http-error";
import type { CurrentUser } from "@/server/auth/session";
import { q, q1 } from "@/server/db";
import { MESH_PIPELINE_VERSION } from "@/server/ai/mesh-assets";
import { enqueueJob } from "@/server/jobs/queue";
import { catalogStrict, priceView } from "./catalog";

/** Catalog managers: platform admins (on the desktop app: the computer's owner account) and merchant catalog editors. */
export async function assertCatalogManager(user: CurrentUser) {
  if (user.is_platform_admin) return;
  const m = await q1("select 1 from organization_members m join organizations o on o.id=m.organization_id where m.user_id=$1 and o.kind='merchant' and (m.role in ('owner','admin') or 'catalog:write' = any(m.permissions))", [user.id]);
  if (!m) throw new HttpError(403, "Only the catalog owner can change 3-D assets");
}

export type AssetFilter = { q?: string; role?: string; status?: string; material?: string; color?: string; minPrice?: number | null; maxPrice?: number | null; page?: number };
export type AssetRow = {
  id: string; name: string; role: string | null; image: string | null; currency: string | null; min_price_minor: number | null; max_price_minor: number | null; variants: number;
  materials: string[]; colors: string[]; mesh_status: string | null; meshes: number; review: string | null; job_status: string | null; job_progress: number | null; job_message: string | null;
  in_csv: boolean;
};

const MESH_STATUS_SQL = `(select m.status from product_meshes m where m.product_id=p.id and m.pipeline_version=${MESH_PIPELINE_VERSION}
   order by case m.status when 'ready' then 0 when 'approximate' then 1 when 'needs_review' then 2 when 'failed' then 3 else 4 end limit 1)`;

export async function listAssets(f: AssetFilter): Promise<{ rows: AssetRow[]; total: number; facets: { roles: { role: string; n: number }[]; materials: string[]; colors: string[]; statuses: Record<string, number> }; strict: boolean; currency: string | null; catalogImport: { state: string; error: string | null } | null }> {
  const strict = catalogStrict();
  const cur = (await q1<{ currency: string }>(`select currency from ${priceView()} group by 1 order by count(*) desc limit 1`))?.currency ?? null;
  const args: unknown[] = [cur];
  const add = (v: unknown) => (args.push(v), `$${args.length}`);
  const where = ["p.moderation_status='approved'", "p.is_demo=false"];
  if (strict) where.push("pr.product_id is not null");
  if (f.q) where.push(`(p.name_en ilike ${add(`%${f.q.replace(/[%_]/g, "").slice(0, 80)}%`)} or p.sku ilike $${args.length})`);
  if (f.role) where.push(`p.design_role = ${add(f.role)}`);
  if (f.material) where.push(`${add(f.material)} = any(p.materials)`);
  if (f.color) where.push(`${add(f.color)} = any(p.colors)`);
  if (f.minPrice != null) where.push(`pr.max_price_minor >= ${add(f.minPrice)}`);
  if (f.maxPrice != null) where.push(`pr.min_price_minor <= ${add(f.maxPrice)}`);
  if (f.status === "none") where.push(`${MESH_STATUS_SQL} is null`);
  else if (f.status === "queued") where.push(`exists (select 1 from generation_jobs j where j.kind='prepare_mesh' and j.payload->>'productId' = p.id::text and j.status in ('QUEUED','PROCESSING'))`);
  else if (f.status) where.push(`${MESH_STATUS_SQL} = ${add(f.status)}`);
  const page = Math.max(1, f.page ?? 1);
  const rows = await q<AssetRow & { total: number }>(
    `select p.id, p.name_en as name, p.design_role as role, p.materials, p.colors, pr.currency, pr.min_price_minor, pr.max_price_minor,
            (select url from product_images i where i.product_id=p.id order by position limit 1) as image,
            (select count(*)::int from product_variants v where v.product_id=p.id) as variants,
            ${MESH_STATUS_SQL} as mesh_status,
            (select count(*)::int from product_meshes m where m.product_id=p.id and m.pipeline_version=${MESH_PIPELINE_VERSION}) as meshes,
            (select m.review_decision from product_meshes m where m.product_id=p.id and m.pipeline_version=${MESH_PIPELINE_VERSION} and m.review_decision is not null order by m.reviewed_at desc limit 1) as review,
            j.status as job_status, j.progress as job_progress, j.progress_message as job_message,
            exists (select 1 from product_prices x where x.product_id=p.id and x.source='merchant_price_list_csv') as in_csv,
            count(*) over() as total
       from products p
       left join ${priceView()} pr on pr.product_id=p.id and pr.currency=$1
       left join lateral (select status, progress, progress_message from generation_jobs j where j.kind='prepare_mesh' and j.payload->>'productId' = p.id::text order by created_at desc limit 1) j on true
      where ${where.join(" and ")}
      order by p.name_en limit 48 offset ${(page - 1) * 48}`,
    args,
  );
  const base = `from products p ${strict ? `join ${priceView()} pr on pr.product_id=p.id` : ""} where p.moderation_status='approved' and p.is_demo=false`;
  const roles = await q<{ role: string; n: number }>(`select p.design_role as role, count(distinct p.id)::int as n ${base} and p.design_role is not null group by 1 order by 2 desc`);
  const materials = (await q<{ m: string }>(`select distinct unnest(p.materials) as m ${base} order by 1`)).map((r) => r.m);
  const colors = (await q<{ c: string }>(`select distinct unnest(p.colors) as c ${base} order by 1`)).map((r) => r.c);
  const st = await q<{ s: string | null; n: number }>(`select ${MESH_STATUS_SQL} as s, count(distinct p.id)::int as n ${base} group by 1`);
  const statuses: Record<string, number> = {};
  for (const r of st) statuses[r.s ?? "none"] = (statuses[r.s ?? "none"] ?? 0) + r.n;
  const catalogImport = await getSetting<{ state: string; error: string | null } | null>("catalog_import", null);
  return { rows: rows.map(({ total: _t, ...r }) => r), total: Number(rows[0]?.total ?? 0), facets: { roles, materials, colors, statuses }, strict, currency: cur, catalogImport };
}

export async function assetDetail(productId: string) {
  const p = await q1<{ id: string; name_en: string; sku: string | null; design_role: string | null; materials: string[]; colors: string[]; width_cm: number | null; height_cm: number | null; depth_cm: number | null; official_url: string | null; source: string }>(
    "select id, name_en, sku, design_role, materials, colors, width_cm::float, height_cm::float, depth_cm::float, official_url, source from products where id=$1",
    [productId],
  );
  if (!p) throw new HttpError(404, "Product not found");
  const variants = await q<{ id: string; label: string; size: string | null; width_cm: number | null; height_cm: number | null; depth_cm: number | null; price_minor: number | null; currency: string | null; source: string | null }>(
    `select v.id, v.label, v.size, v.width_cm::float, v.height_cm::float, v.depth_cm::float, pp.price_minor, pp.currency, pp.source
       from product_variants v left join product_prices pp on pp.variant_id=v.id ${catalogStrict() ? "and pp.source='merchant_price_list_csv'" : ""}
      where v.product_id=$1 order by v.position, v.label`,
    [productId],
  );
  const photos = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [productId])).map((r) => r.url);
  const assets = await q<{ id: string; source_url: string; status: string; classification: string; quality_status: string | null; confidence: number; cutout_path: string | null; completed_path: string | null; notes: string[]; method: string | null; variant_key: string | null; hidden: boolean | null }>(
    "select id, source_url, status, classification, quality_status, confidence, cutout_path, completed_path, notes, method, variant_key, hidden from product_assets where product_id=$1 order by confidence desc",
    [productId],
  );
  const meshes = await q<Record<string, unknown>>(
    `select variant_key, variant_label, status, mesh_path, views_path, input_path, texture_path, method, strategy, shape_class, confidence, stats, quality, attempts, dims_cm,
            stage_message, processed_at, review_decision, review_note, reviewed_at, build_seconds, source_url
       from product_meshes where product_id=$1 and pipeline_version=$2 order by variant_key`,
    [productId, MESH_PIPELINE_VERSION],
  );
  const jobs = await q<{ id: string; status: string; progress: number; progress_message: string | null; error: string | null; created_at: string; finished_at: string | null; cost_meta: Record<string, unknown> | null; payload: Record<string, unknown> }>(
    "select id, status, progress, progress_message, error, created_at, finished_at, cost_meta, payload from generation_jobs where kind='prepare_mesh' and payload->>'productId'=$1 order by created_at desc limit 10",
    [productId],
  );
  return { product: p, variants, photos, assets, meshes, jobs };
}

export async function queueState() {
  const paused = !!(await q1<{ value: { paused?: boolean } }>("select value from app_settings where key='prep_queue'"))?.value?.paused;
  const jobs = await q<{ id: string; status: string; priority: number; progress: number; progress_message: string | null; error: string | null; created_at: string; started_at: string | null; finished_at: string | null; product_id: string; name: string | null; cost_meta: Record<string, unknown> | null }>(
    `select j.id, j.status, j.priority, j.progress, j.progress_message, j.error, j.created_at, j.started_at, j.finished_at, j.payload->>'productId' as product_id, p.name_en as name, j.cost_meta
       from generation_jobs j left join products p on p.id::text = j.payload->>'productId'
      where j.kind='prepare_mesh' and (j.status in ('QUEUED','PROCESSING') or j.finished_at > now() - interval '1 day')
      order by case j.status when 'PROCESSING' then 0 when 'QUEUED' then 1 else 2 end, j.priority desc, j.created_at limit 200`,
  );
  const counts: Record<string, number> = {};
  for (const j of jobs) counts[j.status] = (counts[j.status] ?? 0) + 1;
  return { paused, jobs, counts };
}

export async function enqueuePrep(user: CurrentUser, items: { productId: string; variantId?: string | null }[], opts: { force?: boolean; front?: boolean }) {
  await assertCatalogManager(user);
  let queued = 0;
  let skipped = 0;
  for (const it of items.slice(0, 500)) {
    const active = await q1("select 1 from generation_jobs where kind='prepare_mesh' and status in ('QUEUED','PROCESSING') and payload->>'productId'=$1 and coalesce(payload->>'variantId','')=$2", [it.productId, it.variantId ?? ""]);
    if (active) {
      skipped++;
      continue;
    }
    await enqueueJob({
      kind: "prepare_mesh", userId: user.id, roomId: null, payload: { productId: it.productId, variantId: it.variantId ?? null, force: !!opts.force },
      idempotencyKey: `prep:${it.productId}:${it.variantId ?? ""}:${Date.now()}:${queued}`, priority: opts.front ? 50 : 0,
    });
    queued++;
  }
  return { queued, skipped };
}

export async function queueAction(user: CurrentUser, action: "pause" | "resume" | "cancel" | "retry" | "front" | "cancel_all", jobId?: string) {
  await assertCatalogManager(user);
  if (action === "pause" || action === "resume") {
    await q("insert into app_settings(key, value) values ('prep_queue', $1) on conflict (key) do update set value=excluded.value, updated_at=now()", [JSON.stringify({ paused: action === "pause" })]);
    return { ok: true };
  }
  if (action === "cancel_all") {
    const r = await q("update generation_jobs set status='CANCELLED', finished_at=now() where kind='prepare_mesh' and status='QUEUED' returning id");
    return { ok: true, cancelled: r.length };
  }
  const j = jobId ? await q1<{ id: string; status: string; payload: { productId: string; variantId?: string | null } }>("select id, status, payload from generation_jobs where id=$1 and kind='prepare_mesh'", [jobId]) : null;
  if (!j) throw new HttpError(404, "Job not found");
  if (action === "cancel") {
    // A build that is already running finishes its current reconstruction; only waiting items can be cancelled.
    if (j.status !== "QUEUED") throw new HttpError(409, j.status === "PROCESSING" ? "This product is being built right now; it cannot be stopped mid-build. Pause the queue to stop after it." : "Already finished");
    await q("update generation_jobs set status='CANCELLED', finished_at=now() where id=$1 and status='QUEUED'", [j.id]);
    return { ok: true };
  }
  if (action === "front") {
    await q("update generation_jobs set priority=50 where id=$1 and status='QUEUED'", [j.id]);
    return { ok: true };
  }
  if (!["FAILED", "CANCELLED", "COMPLETED"].includes(j.status)) throw new HttpError(409, "Still in the queue");
  return enqueuePrep(user, [{ productId: j.payload.productId, variantId: j.payload.variantId ?? null }], { force: true, front: true });
}

export async function reviewMesh(user: CurrentUser, productId: string, variantKey: string, decision: "approved" | "rejected" | null, note?: string | null) {
  await assertCatalogManager(user);
  const r = await q1<{ status: string }>(
    `update product_meshes set review_decision=$4, review_note=$5, reviewed_at=case when $4::text is null then null else now() end
      where product_id=$1 and variant_key=$2 and pipeline_version=$3 and status in ('ready','approximate') returning status`,
    [productId, variantKey, MESH_PIPELINE_VERSION, decision, note?.slice(0, 500) ?? null],
  );
  if (!r) throw new HttpError(404, "No finished 3-D model to review for this size");
  return { ok: true };
}
