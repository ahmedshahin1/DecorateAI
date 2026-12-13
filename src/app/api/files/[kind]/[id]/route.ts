/**
 * Authorised private file delivery (room photos, renders, and the 3-D product models used in a render).
 * Equivalent of short-lived signed URLs: every request re-checks access.
 */
import { HttpError } from "@/server/auth/session";
import { assertRoomAccess, assertUuid, assertVersionAccess } from "@/server/authorization";
import { q1 } from "@/server/db";
import { deleteFile, getFile, mimeFor } from "@/lib/storage";
import { q } from "@/server/db";
import { api } from "@/server/page-helpers";

export const GET = api<{ params: Promise<{ kind: string; id: string }> }>(async (req, user, ctx) => {
  const { kind, id } = await ctx.params;
  assertUuid(id, "File");
  let path: string | null = null;
  if (kind === "room") {
    const img = await q1<{ room_id: string; storage_path: string; thumb_path: string }>("select room_id, storage_path, thumb_path from room_images where id=$1", [id]);
    if (!img) throw new HttpError(404, "Not found");
    await assertRoomAccess(user, img.room_id);
    path = new URL(req.url).searchParams.get("thumb") ? img.thumb_path : img.storage_path;
  } else if (kind === "design") {
    await assertVersionAccess(user, id);
    const v = await q1<{ image_path: string | null; image_meta: { placement?: { debug_path?: string | null } } | null }>("select image_path, image_meta from design_versions where id=$1", [id]);
    // ?variant=debug → the placement debug overlay (floor, horizon, footprints, scale) for the same version.
    path = new URL(req.url).searchParams.get("variant") === "debug" ? v?.image_meta?.placement?.debug_path ?? null : v?.image_path ?? null;
  } else if (kind === "mesh") {
    // ?item=<design item id> → the reconstructed catalog mesh (GLB) used for that item in this version's 3-D render.
    await assertVersionAccess(user, id);
    const item = new URL(req.url).searchParams.get("item") ?? "";
    assertUuid(item, "Item");
    const v = await q1<{ image_meta: { placement?: { render3d?: { meshes?: Record<string, { path?: string }> } } } | null }>("select image_meta from design_versions where id=$1", [id]);
    const p = v?.image_meta?.placement?.render3d?.meshes?.[item]?.path ?? null;
    path = p && /^product-meshes\/[0-9a-f-]+\/[0-9a-z_-]+\.glb$/i.test(p) ? p : null;
  } else if (kind === "asset") {
    // ?path=<storage path> of a catalog product's 3-D asset (model, views, isolated / completed reference). Only paths
    // recorded for that product are served — catalog data, not private to a user.
    const want = new URL(req.url).searchParams.get("path") ?? "";
    const hit = await q1<{ ok: boolean }>(
      `select true as ok from product_meshes where product_id=$1 and $2 in (mesh_path, views_path, input_path, texture_path)
       union all select true from product_assets where product_id=$1 and $2 in (cutout_path, completed_path) limit 1`,
      [id, want],
    );
    path = hit ? want : null;
  }
  if (!path) throw new HttpError(404, "Not found");
  const bytes = await getFile(path);
  return new Response(new Uint8Array(bytes), { headers: { "content-type": mimeFor(path), "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" } });
});

/** Deletes one of the user's room photos (privacy: photos can be removed at any time). */
export const DELETE = api<{ params: Promise<{ kind: string; id: string }> }>(async (_req, user, ctx) => {
  const { kind, id } = await ctx.params;
  assertUuid(id, "File");
  if (kind !== "room") throw new HttpError(404, "Not found");
  const img = await q1<{ room_id: string; storage_path: string; thumb_path: string }>("select room_id, storage_path, thumb_path from room_images where id=$1", [id]);
  if (!img) throw new HttpError(404, "Not found");
  await assertRoomAccess(user, img.room_id);
  await q("delete from room_images where id=$1", [id]);
  await deleteFile(img.storage_path).catch(() => {});
  await deleteFile(img.thumb_path).catch(() => {});
  await q("insert into audit_logs(actor_user_id, action, target_type, target_id) values ($1,'room_image.delete','room_image',$2)", [user.id, id]);
  return { deleted: true };
});
