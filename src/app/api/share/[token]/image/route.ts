/** Public image for a valid, unrevoked share link. */
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { q1 } from "@/server/db";
import { getFile, mimeFor } from "@/lib/storage";

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const row = await q1<{ image_path: string | null }>(
    `select v.image_path from share_links s join design_versions v on v.id = s.design_version_id
      where s.token_hash = $1 and s.revoked_at is null and (s.expires_at is null or s.expires_at > now())`,
    [createHash("sha256").update(token).digest("hex")],
  );
  if (!row?.image_path) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new Response(new Uint8Array(await getFile(row.image_path)), { headers: { "content-type": mimeFor(row.image_path), "cache-control": "private, max-age=300" } });
}
