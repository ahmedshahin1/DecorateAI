/**
 * Authorised private file delivery (room photos and renders).
 * Equivalent of short-lived signed URLs: every request re-checks access.
 */
import { HttpError } from "@/server/auth/session";
import { assertRoomAccess, assertUuid, assertVersionAccess } from "@/server/authorization";
import { q1 } from "@/server/db";
import { getFile, mimeFor } from "@/lib/storage";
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
    path = (await q1<{ image_path: string | null }>("select image_path from design_versions where id=$1", [id]))?.image_path ?? null;
  }
  if (!path) throw new HttpError(404, "Not found");
  const bytes = await getFile(path);
  return new Response(new Uint8Array(bytes), { headers: { "content-type": mimeFor(path), "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" } });
});
