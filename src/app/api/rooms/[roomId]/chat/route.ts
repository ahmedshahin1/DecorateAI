import { z } from "zod";
import { api } from "@/server/page-helpers";
import { rateLimit } from "@/lib/rate-limit";
import { handleChat } from "@/server/services/editing";

const Body = z.object({ text: z.string().min(1).max(2000), idempotencyKey: z.string().min(8).max(80) });

export const POST = api<{ params: Promise<{ roomId: string }> }>(async (req, user, ctx) => {
  const { roomId } = await ctx.params;
  rateLimit(`chat:${user.id}`, 20, 60_000);
  const body = Body.parse(await req.json());
  return handleChat(user, roomId, body.text, body.idempotencyKey);
});
