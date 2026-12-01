/* eslint-disable @next/next/no-img-element */
import { createHash } from "node:crypto";
import { formatMoney } from "@/lib/currency";
import { dict } from "@/lib/i18n";
import { q, q1 } from "@/server/db";
import { localeFrom } from "@/server/page-helpers";

/** Public, read-only view of a shared design (revocable link). Room photo "before" is NOT exposed. */
export default async function SharePage({ params }: { params: Promise<{ locale: string; token: string }> }) {
  const locale = await localeFrom(params);
  const { token } = await params;
  const t = dict(locale);
  const v = await q1<{ id: string; plan: { concept?: string } | null; subtotal_minor: number; currency: string; image_path: string | null; image_meta: { fidelity?: string } | null }>(
    `select v.id, v.plan, v.subtotal_minor, v.currency, v.image_path, v.image_meta from share_links s join design_versions v on v.id=s.design_version_id
      where s.token_hash=$1 and s.revoked_at is null and (s.expires_at is null or s.expires_at > now())`,
    [createHash("sha256").update(token).digest("hex")],
  );
  if (!v) return <p className="mx-auto max-w-xl px-4 py-20 text-center text-muted">{t.share.revoked}</p>;
  const items = await q<{ id: string; name_snapshot: string; unit_price_minor: number | null; quantity: number; image_url_snapshot: string | null; product_id: string | null; variant_label_snapshot: string | null }>(
    "select id, name_snapshot, unit_price_minor, quantity, image_url_snapshot, product_id, variant_label_snapshot from design_items where design_version_id=$1 order by position",
    [v.id],
  );
  return (
    <div className="mx-auto max-w-5xl px-4 py-10">
      <h1 className="mb-2 text-3xl">{t.share.title}</h1>
      {v.plan?.concept && <p className="mb-6 text-muted">{v.plan.concept}</p>}
      {v.image_path && <img src={`/api/share/${token}/image`} alt={t.share.title} className="panel w-full" />}
      <p className="mt-2 text-xs text-muted">{v.image_meta?.fidelity === "text_only_concept" ? t.ws.textOnly : t.ws.conceptNote}</p>
      <ul className="mt-6 divide-y divide-line panel">
        {items.map((i) => (
          <li key={i.id} className="flex items-center gap-3 p-3 text-sm">
            {i.image_url_snapshot && <img src={i.image_url_snapshot} alt={i.name_snapshot} className="h-14 w-14 rounded object-cover" />}
            <div className="min-w-0 flex-1"><div className="truncate">{i.name_snapshot}</div><div className="truncate text-xs text-muted">{i.variant_label_snapshot}</div></div>
            <div>{i.quantity} × {formatMoney(i.unit_price_minor, v.currency, locale)}</div>
            {i.product_id && <a className="btn btn-ghost btn-sm" href={`/api/out/${i.product_id}`} target="_blank" rel="noopener noreferrer">{t.ws.view}</a>}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-end text-lg">{t.ws.subtotal}: {formatMoney(v.subtotal_minor, v.currency, locale)}</p>
    </div>
  );
}
