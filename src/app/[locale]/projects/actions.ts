"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { DEFAULT_MARKET } from "@/config/brand";
import { parseMajorToMinor } from "@/lib/currency";
import { isLocale } from "@/lib/i18n";
import { requireUser } from "@/server/auth/session";
import { assertProjectAccess } from "@/server/authorization";
import { q1, tx } from "@/server/db";
import { ROOM_TYPES } from "@/server/ai/schemas";
import { catalogCurrencies } from "@/server/services/catalog";

const NewProject = z.object({
  locale: z.string(),
  name: z.string().trim().min(1).max(120),
  client_name: z.string().trim().max(120).optional(),
  currency: z.string().length(3),
  room_name: z.string().trim().min(1).max(120),
  room_type: z.enum(ROOM_TYPES),
  budget: z.string().trim().max(20).optional(),
});

export async function createProjectAction(form: FormData) {
  const user = await requireUser();
  const d = NewProject.parse(Object.fromEntries(form));
  const allowed = await catalogCurrencies(DEFAULT_MARKET);
  const currency = allowed.includes(d.currency) ? d.currency : allowed[0] ?? "EGP";
  const budget = d.budget ? parseMajorToMinor(d.budget, currency) : null;
  const roomId = await tx(async (c) => {
    const p = await c.query<{ id: string }>(
      "insert into projects(owner_user_id, name, client_name, market_code, currency) values ($1,$2,$3,$4,$5) returning id",
      [user.id, d.name, d.client_name || null, DEFAULT_MARKET, currency],
    );
    const r = await c.query<{ id: string }>("insert into rooms(project_id, name, room_type, budget_minor) values ($1,$2,$3,$4) returning id", [p.rows[0]!.id, d.room_name, d.room_type, budget]);
    return r.rows[0]!.id;
  });
  redirect(`/${isLocale(d.locale) ? d.locale : "en"}/rooms/${roomId}`);
}

export async function addRoomAction(form: FormData) {
  const user = await requireUser();
  const projectId = String(form.get("project_id"));
  await assertProjectAccess(user, projectId);
  const name = z.string().trim().min(1).max(120).parse(form.get("room_name"));
  const type = z.enum(ROOM_TYPES).parse(form.get("room_type"));
  const r = await q1<{ id: string }>("insert into rooms(project_id, name, room_type) values ($1,$2,$3) returning id", [projectId, name, type]);
  const l = String(form.get("locale"));
  redirect(`/${isLocale(l) ? l : "en"}/rooms/${r!.id}`);
}

export async function deleteProjectAction(form: FormData) {
  const user = await requireUser();
  const projectId = String(form.get("project_id"));
  await assertProjectAccess(user, projectId);
  // Only the owner may delete. Files are removed by the storage cleanup below.
  const { q } = await import("@/server/db");
  const { deleteFile } = await import("@/lib/storage");
  const owned = await q1("select 1 from projects where id=$1 and owner_user_id=$2", [projectId, user.id]);
  if (!owned) throw new Error("Only the owner can delete a project");
  const files = await q<{ p: string }>(
    `select storage_path as p from room_images i join rooms r on r.id=i.room_id where r.project_id=$1
     union select thumb_path from room_images i join rooms r on r.id=i.room_id where r.project_id=$1
     union select image_path from design_versions v join rooms r on r.id=v.room_id where r.project_id=$1 and image_path is not null`,
    [projectId],
  );
  await q("delete from projects where id=$1", [projectId]);
  for (const f of files) await deleteFile(f.p).catch(() => {});
  await q("insert into audit_logs(actor_user_id, action, target_type, target_id) values ($1,'project.delete','project',$2)", [user.id, projectId]);
  const l = String(form.get("locale"));
  redirect(`/${isLocale(l) ? l : "en"}/projects`);
}
