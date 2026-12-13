/**
 * Project backup: one self-contained JSON file (project, rooms, room photos, every design version with its items,
 * picture and 3-D layout, and the chat). Import recreates it as a NEW project owned by the importing user (new ids);
 * duplicate = export + import. Catalog products are referenced by id (the shared 3-D models stay in the catalog).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { getFile, putFile } from "@/lib/storage";
import type { CurrentUser } from "@/server/auth/session";
import { assertProjectAccess } from "@/server/authorization";
import { q, q1, tx } from "@/server/db";
import { HttpError } from "@/server/http-error";

const FORMAT = "decorate-ai-project";
const b64 = async (path: string | null) => (path ? (await getFile(path).catch(() => null))?.toString("base64") ?? null : null);
const ext = (path: string | null, fallback: string) => (path?.split(".").pop() ?? fallback).replace(/[^a-z0-9]/gi, "").slice(0, 5) || fallback;

export async function exportProject(user: CurrentUser, projectId: string) {
  await assertProjectAccess(user, projectId);
  const p = (await q1<Record<string, unknown>>("select name, client_name, market_code, currency, created_at from projects where id=$1", [projectId]))!;
  const rooms = await q<Record<string, unknown> & { id: string }>("select id, name, room_type, width_cm, length_cm, height_cm, budget_minor, preferences, room_analysis, room_analysis_image_id, created_at from rooms where project_id=$1 order by created_at", [projectId]);
  const outRooms = [];
  for (const r of rooms) {
    const images = await q<{ id: string; storage_path: string; thumb_path: string; mime: string; width: number; height: number; bytes: number; sha256: string }>("select * from room_images where room_id=$1 order by created_at", [r.id]);
    const versions = await q<Record<string, unknown> & { id: string; image_path: string | null }>("select * from design_versions where room_id=$1 order by version_number", [r.id]);
    const items = await q<Record<string, unknown> & { design_version_id: string }>("select * from design_items where design_version_id = any($1::uuid[]) order by position", [versions.map((v) => v.id)]);
    const messages = await q<Record<string, unknown>>("select m.role, m.content, m.intent, m.payload, m.design_version_id, m.created_at from messages m join conversations c on c.id=m.conversation_id where c.room_id=$1 order by m.created_at", [r.id]);
    outRooms.push({
      ...r,
      images: await Promise.all(images.map(async (i) => ({ id: i.id, mime: i.mime, width: i.width, height: i.height, sha256: i.sha256, ext: ext(i.storage_path, "jpg"), data: await b64(i.storage_path), thumb: await b64(i.thumb_path) }))),
      versions: await Promise.all(versions.map(async ({ room_id: _r, created_by: _c, ...v }) => ({ ...v, image_ext: ext(v.image_path, "jpg"), image: await b64(v.image_path), image_path: undefined, items: items.filter((i) => i.design_version_id === v.id).map(({ id: _i, design_version_id: _d, ...i }) => i) }))),
      messages,
    });
  }
  return { format: FORMAT, formatVersion: 1, exportedAt: new Date().toISOString(), app: "Decorate AI", project: p, rooms: outRooms };
}

const Backup = z.object({
  format: z.literal(FORMAT),
  formatVersion: z.literal(1),
  project: z.object({ name: z.string().min(1).max(120), client_name: z.string().max(120).nullable().optional(), market_code: z.string().max(8), currency: z.string().length(3) }).passthrough(),
  rooms: z.array(z.object({
    id: z.string().uuid(), name: z.string().min(1).max(120), room_type: z.string().max(40), budget_minor: z.union([z.number(), z.string()]).nullable().optional(),
    width_cm: z.unknown().optional(), length_cm: z.unknown().optional(), height_cm: z.unknown().optional(), preferences: z.unknown().optional(), room_analysis: z.unknown().optional(), room_analysis_image_id: z.string().nullable().optional(),
    images: z.array(z.object({ id: z.string().uuid(), mime: z.string().max(40), width: z.number().nullable().optional(), height: z.number().nullable().optional(), sha256: z.string().max(80).nullable().optional(), ext: z.string().max(5), data: z.string().nullable(), thumb: z.string().nullable() })).max(50),
    versions: z.array(z.object({ id: z.string().uuid(), parent_id: z.string().uuid().nullable(), version_number: z.number().int(), items: z.array(z.record(z.unknown())).max(200) }).passthrough()).max(500),
    messages: z.array(z.object({ role: z.string().max(20), content: z.string().max(20000), intent: z.string().max(60).nullable().optional(), payload: z.unknown().optional(), design_version_id: z.string().uuid().nullable().optional() })).max(5000),
  })).max(50),
});

const imageExt = (e: string) => (["jpg", "jpeg", "png", "webp"].includes(e.toLowerCase()) ? e.toLowerCase() : "jpg");

export async function importProject(user: CurrentUser, raw: unknown, opts: { rename?: string } = {}): Promise<{ projectId: string; firstRoomId: string | null }> {
  const b = Backup.parse(raw);
  // Write the files first (content-addressed checks), then the rows in one transaction.
  const imgPath = new Map<string, { storage: string; thumb: string; bytes: number; sha: string }>();
  for (const r of b.rooms)
    for (const i of r.images) {
      if (!i.data) continue;
      const buf = Buffer.from(i.data, "base64");
      if (buf.length > 25e6) throw new HttpError(413, "A room photo in the backup is too large");
      const sha = createHash("sha256").update(buf).digest("hex");
      imgPath.set(i.id, { storage: await putFile("rooms", buf, imageExt(i.ext)), thumb: i.thumb ? await putFile("rooms", Buffer.from(i.thumb, "base64"), "jpg") : await putFile("rooms", buf, imageExt(i.ext)), bytes: buf.length, sha });
    }
  const renderPath = new Map<string, string>();
  for (const r of b.rooms)
    for (const v of r.versions) {
      const img = (v as { image?: string | null }).image;
      if (img) renderPath.set(v.id, await putFile("renders", Buffer.from(img, "base64"), imageExt(String((v as { image_ext?: string }).image_ext ?? "jpg"))));
    }
  return tx(async (c) => {
    const p = await c.query<{ id: string }>("insert into projects(owner_user_id, name, client_name, market_code, currency) values ($1,$2,$3,$4,$5) returning id", [
      user.id, (opts.rename ?? b.project.name).slice(0, 120), b.project.client_name ?? null, b.project.market_code, b.project.currency,
    ]);
    const projectId = p.rows[0]!.id;
    let firstRoomId: string | null = null;
    for (const r of b.rooms) {
      const room = await c.query<{ id: string }>(
        "insert into rooms(project_id, name, room_type, width_cm, length_cm, height_cm, budget_minor, preferences, room_analysis) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id",
        [projectId, r.name, r.room_type, r.width_cm ?? null, r.length_cm ?? null, r.height_cm ?? null, r.budget_minor ?? null, JSON.stringify(r.preferences ?? {}), JSON.stringify(r.room_analysis ?? null)],
      );
      const roomId = room.rows[0]!.id;
      firstRoomId ??= roomId;
      const imgId = new Map<string, string>();
      for (const i of r.images) {
        const f = imgPath.get(i.id);
        if (!f) continue;
        const row = await c.query<{ id: string }>("insert into room_images(room_id, storage_path, thumb_path, mime, width, height, bytes, sha256) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id", [roomId, f.storage, f.thumb, i.mime, i.width ?? null, i.height ?? null, f.bytes, f.sha]);
        imgId.set(i.id, row.rows[0]!.id);
      }
      const verId = new Map<string, string>();
      for (const v of [...r.versions].sort((a, b) => a.version_number - b.version_number)) {
        const x = v as Record<string, unknown>;
        const meta = x.image_meta as { placement?: { debug_path?: unknown } } | null;
        if (meta?.placement) meta.placement.debug_path = null; // debug overlays are not part of a backup
        const row = await c.query<{ id: string }>(
          `insert into design_versions(room_id, parent_id, version_number, status, image_status, change_summary, prompt, brief, plan, source_image_id, image_path, image_meta, validation, warnings, subtotal_minor, currency, budget_minor, created_by, scene_edits)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) returning id`,
          [
            roomId, v.parent_id ? verId.get(v.parent_id) ?? null : null, v.version_number, String(x.status ?? "ready"),
            renderPath.has(v.id) ? (x.image_status === "stale" ? "stale" : "current") : x.image_status === "failed" ? "failed" : "none",
            x.change_summary ?? null, x.prompt ?? null, JSON.stringify(x.brief ?? null), JSON.stringify(x.plan ?? null),
            x.source_image_id ? imgId.get(String(x.source_image_id)) ?? null : null, renderPath.get(v.id) ?? null, JSON.stringify(meta ?? null), JSON.stringify(x.validation ?? null),
            JSON.stringify(x.warnings ?? []), x.subtotal_minor ?? null, x.currency ?? b.project.currency, x.budget_minor ?? null, user.id, JSON.stringify(x.scene_edits ?? null),
          ],
        );
        verId.set(v.id, row.rows[0]!.id);
        let pos = 0;
        for (const it of v.items) {
          // Catalog references survive only if the product still exists in this catalog; the snapshot (name, price) is kept either way.
          const pid = typeof it.product_id === "string" && (await c.query("select 1 from products where id=$1", [it.product_id])).rowCount ? it.product_id : null;
          const vid = pid && typeof it.variant_id === "string" && (await c.query("select 1 from product_variants where id=$1", [it.variant_id])).rowCount ? it.variant_id : null;
          await c.query(
            `insert into design_items(design_version_id, product_id, variant_id, quantity, unit_price_minor, currency, name_snapshot, variant_label_snapshot, image_url_snapshot, product_url_snapshot, design_role, placement, rationale, position)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [row.rows[0]!.id, pid, vid, Number(it.quantity ?? 1), it.unit_price_minor ?? null, it.currency ?? b.project.currency, String(it.name_snapshot ?? "Product"), it.variant_label_snapshot ?? null, it.image_url_snapshot ?? null, it.product_url_snapshot ?? null, it.design_role ?? null, it.placement ?? null, it.rationale ?? null, pos++],
          );
        }
      }
      if (r.messages.length) {
        const conv = await c.query<{ id: string }>("insert into conversations(room_id) values ($1) returning id", [roomId]);
        for (const m of r.messages)
          await c.query("insert into messages(conversation_id, role, content, intent, payload, design_version_id) values ($1,$2,$3,$4,$5,$6)", [
            conv.rows[0]!.id, m.role, m.content, m.intent ?? null, JSON.stringify(m.payload ?? null), m.design_version_id ? verId.get(m.design_version_id) ?? null : null,
          ]);
      }
    }
    await c.query("insert into audit_logs(actor_user_id, action, target_type, target_id) values ($1,'project.import','project',$2)", [user.id, projectId]);
    return { projectId, firstRoomId };
  });
}

export async function renameProject(user: CurrentUser, projectId: string, name: string) {
  await assertProjectAccess(user, projectId);
  const n = z.string().trim().min(1).max(120).parse(name);
  await q("update projects set name=$2, updated_at=now() where id=$1", [projectId, n]);
}

export async function duplicateProject(user: CurrentUser, projectId: string) {
  const data = await exportProject(user, projectId);
  return importProject(user, data, { rename: `${data.project.name as string} (copy)` });
}
