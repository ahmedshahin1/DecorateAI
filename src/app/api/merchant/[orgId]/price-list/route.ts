/**
 * Merchant price-list CSV import.
 *   GET  → CSV template
 *   POST multipart {file, currency, mode: "preview" | "apply"} → plan summary / applied result
 * Staff need the explicit "catalog:write" permission. New products from a merchant upload stay
 * "pending" until a platform admin approves them (admins' uploads are approved directly).
 */
import { z } from "zod";
import { HttpError } from "@/server/http-error";
import { assertMerchantAccess, assertUuid } from "@/server/authorization";
import { q, q1 } from "@/server/db";
import { api } from "@/server/page-helpers";
import { PRICE_LIST_TEMPLATE, analyzePriceList, applyPriceList } from "@/server/services/price-list-import";

type Ctx = { params: Promise<{ orgId: string }> };

export const GET = api<Ctx>(async () => new Response(PRICE_LIST_TEMPLATE, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="price-list-template.csv"' } }));

export const POST = api<Ctx>(async (req, user, ctx) => {
  const { orgId } = await ctx.params;
  assertUuid(orgId, "Organization");
  await assertMerchantAccess(user, orgId, "catalog:write");
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(422, "No file uploaded");
  if (file.size > 5 * 1024 * 1024) throw new HttpError(413, "CSV is larger than 5 MB");
  const currency = z.string().regex(/^[A-Za-z]{3}$/).parse(form.get("currency") ?? "EGP").toUpperCase();
  const mode = z.enum(["preview", "apply"]).parse(form.get("mode") ?? "preview");
  const org = await q1<{ website_url: string | null }>("select website_url from merchant_profiles where organization_id=$1", [orgId]);
  const plan = await analyzePriceList({ merchantOrgId: orgId, csvText: await file.text(), currency, merchantHost: org?.website_url ? new URL(org.website_url).hostname : null });
  const problems = plan.rows.filter((r) => r.action === "skip").slice(0, 300).map((r) => ({ line: r.line, title: r.title, size: r.size, reason: r.reason }));
  if (mode === "preview") {
    const changes = plan.rows.filter((r) => !["skip", "duplicate"].includes(r.action)).slice(0, 40).map((r) => ({ line: r.line, action: r.action, matchedBy: r.matchedBy, title: r.title, size: r.size, price_minor: r.priceMinor }));
    return { mode, currency: plan.currency, columns: plan.columns, summary: plan.summary, problems, changes };
  }
  const res = await applyPriceList({ merchantOrgId: orgId, plan, startedBy: user.id, approveNew: user.is_platform_admin, market: "EG", fileName: file.name });
  await q("insert into audit_logs(actor_user_id, action, target_type, target_id, meta) values ($1,'catalog.price_list','organization',$2,$3)", [user.id, orgId, JSON.stringify({ currency, written: res.written })]);
  return { mode, currency: plan.currency, summary: plan.summary, written: res.written, problems };
});
