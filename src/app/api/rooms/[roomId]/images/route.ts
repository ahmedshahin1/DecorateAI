import { HttpError } from "@/server/auth/session";
import { assertRoomAccess } from "@/server/authorization";
import { api } from "@/server/page-helpers";
import { rateLimit } from "@/lib/rate-limit";
import { processRoomUpload } from "@/server/services/uploads";

export const POST = api<{ params: Promise<{ roomId: string }> }>(async (req, user, ctx) => {
  const { roomId } = await ctx.params;
  rateLimit(`upload:${user.id}`, 10, 60_000);
  await assertRoomAccess(user, roomId);
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(422, "No file uploaded");
  const img = await processRoomUpload(roomId, file);
  return { id: img!.id };
});
