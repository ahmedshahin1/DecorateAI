import { z } from "zod";
import { assertRoomAccess } from "@/server/authorization";
import { q } from "@/server/db";
import { api } from "@/server/page-helpers";

/** The client's own measurements of the room in the photo (cm). Empty = unknown: the app estimates. */
const Body = z.object({ wall_width_cm: z.number().min(100).max(3000).nullable(), ceiling_height_cm: z.number().min(180).max(1000).nullable() });

export const PUT = api<{ params: Promise<{ roomId: string }> }>(async (req, user, ctx) => {
  const { roomId } = await ctx.params;
  await assertRoomAccess(user, roomId);
  const size = Body.parse(await req.json());
  await q("update rooms set preferences = preferences || jsonb_build_object('measurements', $2::jsonb) where id = $1", [roomId, JSON.stringify(size)]);
  return { ok: true, measurements: size };
});
