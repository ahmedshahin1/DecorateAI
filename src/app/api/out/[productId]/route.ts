/**
 * Outbound click to the merchant's official product page. Logs an
 * analytics event, then redirects ONLY to the URL stored for that product
 * (never to a URL supplied by the request — no open redirect).
 */
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/session";
import { assertUuid } from "@/server/authorization";
import { q, q1 } from "@/server/db";

export async function GET(req: Request, ctx: { params: Promise<{ productId: string }> }) {
  const { productId } = await ctx.params;
  try {
    assertUuid(productId);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const variantId = new URL(req.url).searchParams.get("v");
  const row = await q1<{ official_url: string | null; merchant_org_id: string; purchase_url: string | null }>(
    `select p.official_url, p.merchant_org_id, (select purchase_url from product_variants v where v.id::text = $2 and v.product_id = p.id) as purchase_url
       from products p where p.id = $1 and p.moderation_status = 'approved'`,
    [productId, variantId ?? ""],
  );
  const target = row?.purchase_url ?? row?.official_url;
  if (!row || !target || !/^https:\/\//.test(target)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const user = await getCurrentUser();
  await q("insert into analytics_events(event, product_id, merchant_org_id, user_id) values ('product_outbound_click',$1,$2,$3)", [productId, row.merchant_org_id, user?.id ?? null]);
  return NextResponse.redirect(target, 302);
}
