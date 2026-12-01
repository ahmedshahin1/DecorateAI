import { api } from "@/server/page-helpers";
import { getRoomState } from "@/server/services/room-state";

export const GET = api<{ params: Promise<{ roomId: string }> }>(async (req, user, ctx) => {
  const { roomId } = await ctx.params;
  return getRoomState(user, roomId, new URL(req.url).searchParams.get("v"));
});
