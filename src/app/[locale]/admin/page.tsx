import Link from "next/link";
import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dict } from "@/lib/i18n";
import { requireUser } from "@/server/auth/session";
import { assertAdmin } from "@/server/authorization";
import { q, tx } from "@/server/db";
import { localeFrom, requirePageUser } from "@/server/page-helpers";
import { describeAIMode, syncOnlineConsent } from "@/server/ai/registry";

async function setOrgStatus(form: FormData) {
  "use server";
  const user = await requireUser();
  assertAdmin(user);
  const id = z.string().uuid().parse(form.get("org_id"));
  const status = z.enum(["active", "rejected", "suspended"]).parse(form.get("status"));
  await q("update organizations set status=$2 where id=$1", [id, status]);
  await q("insert into audit_logs(actor_user_id, action, target_type, target_id, meta) values ($1,'organization.status','organization',$2,$3)", [user.id, id, JSON.stringify({ status })]);
  revalidatePath("/[locale]/admin", "page");
}

/** Manual subscription activation for the pilot (no payment provider yet). */
async function assignPlan(form: FormData) {
  "use server";
  const user = await requireUser();
  assertAdmin(user);
  const target = z.string().uuid().parse(form.get("user_id"));
  const plan = z.string().max(40).parse(form.get("plan"));
  await tx(async (c) => {
    await c.query("update subscriptions set status='cancelled' where user_id=$1 and status='active'", [target]);
    if (plan !== "none") await c.query("insert into subscriptions(user_id, plan_code, status, source, current_period_end) values ($1,$2,'active','manual', now() + interval '30 days')", [target, plan]);
    await c.query("insert into audit_logs(actor_user_id, action, target_type, target_id, meta) values ($1,'subscription.assign','profile',$2,$3)", [user.id, target, JSON.stringify({ plan })]);
  });
  revalidatePath("/[locale]/admin", "page");
}

export default async function Admin({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  if (!user.is_platform_admin) notFound();
  const t = dict(locale).admin;
  const [jobStats, failures, users, merchants, plans, pending] = await Promise.all([
    q<{ status: string; n: number }>("select status, count(*)::int n from generation_jobs where created_at > now() - interval '30 days' group by 1"),
    q<{ id: string; kind: string; error: string | null; finished_at: string }>("select id, kind, error, finished_at from generation_jobs where status='FAILED' order by finished_at desc nulls last limit 10"),
    q<{ id: string; email: string; user_type: string; plan: string | null; used: number }>(
      `select p.id, p.email, p.user_type,
              (select plan_code from subscriptions s where s.user_id=p.id and s.status='active' order by created_at desc limit 1) as plan,
              coalesce((select -sum(amount) from usage_ledger u where u.user_id=p.id and u.entry_type in ('reserve','release') and u.created_at >= date_trunc('month', now())),0)::int as used
         from profiles p order by p.created_at desc limit 100`,
    ),
    q<{ id: string; name: string; status: string; products: number }>("select o.id, o.name, o.status, (select count(*)::int from products p where p.merchant_org_id=o.id) products from organizations o where kind='merchant' order by o.created_at desc"),
    q<{ code: string; name: string }>("select code, name from plans where active order by audience, code"),
    q<{ id: string; name_en: string; merchant: string; source: string }>("select p.id, p.name_en, o.name as merchant, p.source from products p join organizations o on o.id=p.merchant_org_id where p.moderation_status='pending' order by p.updated_at limit 100"),
  ]);
  await syncOnlineConsent(user.id);
  const ai = describeAIMode();
  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 py-10">
      <h1 className="text-3xl">{t.title}</h1>
      <section className="panel p-5 text-sm">
        <p>AI: {ai.planner} · vision {ai.vision} · image: {ai.image}</p>
        <h2 className="mb-2 mt-4 text-xl">{t.jobs} (30d)</h2>
        <p>{jobStats.map((j) => `${j.status}: ${j.n}`).join(" · ") || "—"}</p>
        <ul className="mt-2 text-xs text-muted">{failures.map((f) => <li key={f.id}>{f.kind} · {f.error}</li>)}</ul>
      </section>
      <section className="panel p-5">
        <h2 className="mb-3 text-xl">Products awaiting review ({pending.length})</h2>
        {pending.length === 0 && <p className="text-sm text-muted">Nothing to review.</p>}
        <ul className="divide-y divide-line text-sm">
          {pending.map((p) => (
            <li key={p.id} className="flex items-center justify-between py-2">
              <span>{p.name_en} · <span className="text-muted">{p.merchant} · {p.source.replace(/_/g, " ")}</span></span>
              <Link className="btn btn-ghost btn-sm" href={`/${locale}/merchant/products/${p.id}`}>Review</Link>
            </li>
          ))}
        </ul>
      </section>
      <section className="panel p-5">
        <h2 className="mb-3 text-xl">{t.merchants}</h2>
        <ul className="divide-y divide-line text-sm">
          {merchants.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="flex-1">{m.name} · {m.products} products · <b>{m.status}</b></span>
              {(["active", "suspended", "rejected"] as const).map((s) => (
                <form key={s} action={setOrgStatus}><input type="hidden" name="org_id" value={m.id} /><input type="hidden" name="status" value={s} /><button className="btn btn-ghost btn-sm" disabled={m.status === s}>{s === "active" ? t.approve : s === "suspended" ? t.suspend : "reject"}</button></form>
              ))}
            </li>
          ))}
        </ul>
      </section>
      <section className="panel p-5">
        <h2 className="mb-3 text-xl">{t.users}</h2>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-line">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="py-2">{u.email}</td>
                <td className="text-muted">{u.user_type}</td>
                <td className="text-muted">{t.usage}: {u.used}</td>
                <td>
                  <form action={assignPlan} className="flex gap-2">
                    <input type="hidden" name="user_id" value={u.id} />
                    <select name="plan" defaultValue={u.plan ?? "none"} className="input py-1 text-xs" aria-label={t.assign}>
                      <option value="none">Free (default)</option>
                      {plans.map((p) => <option key={p.code} value={p.code}>{p.name} ({p.code})</option>)}
                    </select>
                    <button className="btn btn-ghost btn-sm">{t.assign}</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
