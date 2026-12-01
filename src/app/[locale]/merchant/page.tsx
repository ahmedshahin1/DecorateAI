import { revalidatePath } from "next/cache";
import { formatMoney } from "@/lib/currency";
import { dict } from "@/lib/i18n";
import { requireUser } from "@/server/auth/session";
import { assertMerchantAccess } from "@/server/authorization";
import { q, q1 } from "@/server/db";
import { localeFrom, requirePageUser } from "@/server/page-helpers";
import { importWooCommerceCatalog } from "@/server/services/catalog-import";

async function syncAction(form: FormData) {
  "use server";
  const user = await requireUser();
  const orgId = String(form.get("org_id"));
  await assertMerchantAccess(user, orgId, "catalog:write");
  const org = await q1<{ slug: string; name: string; website_url: string | null; integration_type: string; status: string }>(
    "select o.slug, o.name, m.website_url, m.integration_type, o.status from organizations o join merchant_profiles m on m.organization_id=o.id where o.id=$1",
    [orgId],
  );
  if (!org?.website_url || org.integration_type !== "woocommerce_store_api" || org.status !== "active") throw new Error("This merchant has no authorised store integration");
  await importWooCommerceCatalog({ merchantSlug: org.slug, merchantName: org.name, baseUrl: org.website_url, market: "EG", startedBy: user.id });
  await q("insert into audit_logs(actor_user_id, action, target_type, target_id) values ($1,'catalog.sync','organization',$2)", [user.id, orgId]);
  revalidatePath("/[locale]/merchant", "page");
}

export default async function Merchant({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  const t = dict(locale).merchant;
  // Scope: only organizations the user belongs to (platform admins see all).
  const orgs = await q<{ id: string; name: string; status: string; role: string | null; website_url: string | null; integration_type: string | null }>(
    `select o.id, o.name, o.status, m.role, mp.website_url, mp.integration_type from organizations o
       left join organization_members m on m.organization_id=o.id and m.user_id=$1
       left join merchant_profiles mp on mp.organization_id=o.id
      where o.kind='merchant' and (m.user_id is not null or $2) order by o.name`,
    [user.id, user.is_platform_admin],
  );
  if (!orgs.length) return <p className="mx-auto max-w-3xl px-4 py-16 text-muted">{t.none}</p>;

  return (
    <div className="mx-auto max-w-7xl space-y-10 px-4 py-10">
      <h1 className="text-3xl">{t.title}</h1>
      {await Promise.all(
        orgs.map(async (o) => {
          const [counts, imports, events, products] = await Promise.all([
            q1<{ total: number; approved: number; variants: number }>(
              "select count(*)::int total, count(*) filter (where moderation_status='approved')::int approved, (select count(*)::int from product_variants v join products p2 on p2.id=v.product_id where p2.merchant_org_id=$1) variants from products where merchant_org_id=$1",
              [o.id],
            ),
            q<{ status: string; stats: Record<string, number>; started_at: string }>("select status, stats, started_at from catalog_imports where merchant_org_id=$1 order by started_at desc limit 3", [o.id]),
            q<{ event: string; n: number }>("select event, count(*)::int n from analytics_events where merchant_org_id=$1 and created_at > now() - interval '30 days' group by 1", [o.id]),
            q<{ id: string; name_en: string; min_price_minor: number | null; max_price_minor: number | null; currency: string; availability: string; moderation_status: string; design_role: string | null }>(
              "select id, name_en, min_price_minor, max_price_minor, currency, availability, moderation_status, design_role from products where merchant_org_id=$1 order by updated_at desc limit 50",
              [o.id],
            ),
          ]);
          const canSync = (o.role === "owner" || o.role === "admin" || user.is_platform_admin) && o.integration_type === "woocommerce_store_api" && o.status === "active";
          return (
            <section key={o.id} className="panel p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-2xl">{o.name}</h2>
                  <p className="text-sm text-muted">{t.status}: {o.status} · {o.website_url ?? "—"}</p>
                </div>
                {canSync && (
                  <form action={syncAction}>
                    <input type="hidden" name="org_id" value={o.id} />
                    <button className="btn btn-primary btn-sm">{t.sync}</button>
                  </form>
                )}
              </div>
              <div className="mt-6 grid gap-6 md:grid-cols-3">
                <div><h3 className="mb-2 text-lg">{t.products}</h3><p className="text-sm">{counts?.total ?? 0} · {counts?.approved ?? 0} approved · {counts?.variants ?? 0} variants</p></div>
                <div>
                  <h3 className="mb-2 text-lg">{t.imports}</h3>
                  <ul className="text-sm text-muted">{imports.map((i, k) => <li key={k}>{new Date(i.started_at).toLocaleString()} · {i.status} · {i.stats?.products ?? 0}/{i.stats?.variants ?? 0}</li>)}</ul>
                </div>
                <div>
                  <h3 className="mb-2 text-lg">{t.analytics}</h3>
                  <ul className="text-sm text-muted">{events.length ? events.map((e) => <li key={e.event}>{e.event.replace(/_/g, " ")}: {e.n}</li>) : <li>—</li>}</ul>
                </div>
              </div>
              <div className="mt-6 overflow-x-auto">
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-line">
                    {products.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2 pe-3">{p.name_en}</td>
                        <td className="pe-3 text-muted">{p.design_role?.replace(/_/g, " ")}</td>
                        <td className="pe-3">{formatMoney(p.min_price_minor, p.currency, locale)}{p.max_price_minor !== p.min_price_minor ? ` – ${formatMoney(p.max_price_minor, p.currency, locale)}` : ""}</td>
                        <td className="pe-3 text-muted">{p.availability.replace("_", " ")}</td>
                        <td className="text-muted">{p.moderation_status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        }),
      )}
    </div>
  );
}
