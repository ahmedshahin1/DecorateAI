/* eslint-disable @next/next/no-img-element -- merchant image URLs */
/**
 * Merchant product editor: details, sizes/variants with prices per currency,
 * images, availability and moderation. Every write re-checks merchant access.
 * New products and re-submissions go to "pending" until a platform admin approves
 * (admins' own changes are approved directly).
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { formatMoney, parseMajorToMinor } from "@/lib/currency";
import { isLocale } from "@/lib/i18n";
import { requireUser } from "@/server/auth/session";
import { assertMerchantAccess, assertUuid } from "@/server/authorization";
import { q, q1, tx } from "@/server/db";
import { DESIGN_ROLES } from "@/server/ai/schemas";
import { localeFrom, requirePageUser } from "@/server/page-helpers";

const CURRENCIES = ["EGP", "USD"];
const list = (v: FormDataEntryValue | null) => String(v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, 12);
const num = (v: FormDataEntryValue | null) => {
  const n = Number(String(v ?? "").trim());
  return String(v ?? "").trim() && Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
};
const httpsUrl = z.string().trim().url().refine((u) => u.startsWith("https://"), "Must be an https link").or(z.literal(""));

async function productOrg(productId: string) {
  assertUuid(productId, "Product");
  const p = await q1<{ merchant_org_id: string }>("select merchant_org_id from products where id=$1", [productId]);
  if (!p) throw new Error("Product not found");
  return p.merchant_org_id;
}
const back = (form: FormData, id: string) => {
  const l = String(form.get("locale"));
  revalidatePath("/[locale]/merchant", "page");
  redirect(`/${isLocale(l) ? l : "en"}/merchant/products/${id}`);
};
async function setPrices(c: { query: (sql: string, p: unknown[]) => Promise<unknown> }, productId: string, variantId: string | null, form: FormData, prefix: string) {
  for (const cur of CURRENCIES) {
    const raw = String(form.get(`${prefix}${cur}`) ?? "").trim();
    const where = `product_id=$1 and currency=$2 and ${variantId ? "variant_id=$3" : "variant_id is null"}`;
    if (!raw) {
      await c.query(`delete from product_prices where ${where}`, variantId ? [productId, cur, variantId] : [productId, cur]);
      continue;
    }
    const minor = parseMajorToMinor(raw, cur);
    if (minor === null || minor <= 0) throw new Error(`Invalid ${cur} price`);
    await c.query(
      `insert into product_prices(product_id, variant_id, currency, price_minor, source) values ($1,$2,$3,$4,'manual')
       on conflict (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), currency) do update set price_minor = excluded.price_minor, source = 'manual', updated_at = now()`,
      [productId, variantId, cur, minor],
    );
  }
}

async function saveProduct(form: FormData) {
  "use server";
  const user = await requireUser();
  const id = String(form.get("id"));
  const isNew = id === "new";
  const orgId = isNew ? String(form.get("org_id")) : await productOrg(id);
  await assertMerchantAccess(user, orgId, "catalog:write");
  const name = z.string().trim().min(2).max(160).parse(form.get("name_en"));
  const role = z.enum(DESIGN_ROLES).or(z.literal("")).parse(form.get("design_role") ?? "");
  const availability = z.enum(["in_stock", "backorder", "out_of_stock", "unknown"]).parse(form.get("availability"));
  const officialUrl = httpsUrl.parse(form.get("official_url") ?? "");
  const values = [
    name, String(form.get("name_ar") ?? "").trim().slice(0, 160) || null, String(form.get("description_en") ?? "").trim().slice(0, 4000) || null,
    String(form.get("description_ar") ?? "").trim().slice(0, 4000) || null, role || null, availability, officialUrl || null,
    list(form.get("materials")), list(form.get("colors")), list(form.get("style_tags")), num(form.get("width_cm")), num(form.get("height_cm")), num(form.get("depth_cm")),
    String(form.get("sku") ?? "").trim().slice(0, 80) || null,
  ];
  let productId = id;
  await tx(async (c) => {
    if (isNew) {
      const r = await c.query<{ id: string }>(
        `insert into products(merchant_org_id, external_id, slug, name_en, name_ar, description_en, description_ar, design_role, availability, official_url,
           materials, colors, style_tags, width_cm, height_cm, depth_cm, sku, currency, moderation_status, source)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'EGP',$18,'manual') returning id`,
        [orgId, `manual:${randomUUID()}`, name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80), ...values, user.is_platform_admin ? "approved" : "pending"],
      );
      productId = r.rows[0]!.id;
      await c.query("insert into product_market_availability values ($1,'EG') on conflict do nothing", [productId]);
      await setPrices(c, productId, null, form, "price_");
    } else {
      await c.query(
        `update products set name_en=$2, name_ar=$3, description_en=$4, description_ar=$5, design_role=$6, availability=$7, official_url=$8,
           materials=$9, colors=$10, style_tags=$11, width_cm=$12, height_cm=$13, depth_cm=$14, sku=$15, updated_at=now() where id=$1`,
        [id, ...values],
      );
      if (!(await c.query("select 1 from product_variants where product_id=$1 limit 1", [id])).rowCount) await setPrices(c, id, null, form, "price_");
    }
    await c.query("insert into audit_logs(actor_user_id, action, target_type, target_id) values ($1,$2,'product',$3)", [user.id, isNew ? "product.create" : "product.update", productId]);
  });
  back(form, productId);
}

async function saveVariant(form: FormData) {
  "use server";
  const user = await requireUser();
  const productId = String(form.get("product_id"));
  await assertMerchantAccess(user, await productOrg(productId), "catalog:write");
  const variantId = String(form.get("variant_id") ?? "");
  const label = z.string().trim().min(1).max(160).parse(form.get("label"));
  const availability = z.enum(["in_stock", "backorder", "out_of_stock", "unknown"]).parse(form.get("availability"));
  const sku = String(form.get("sku") ?? "").trim().slice(0, 80) || null;
  await tx(async (c) => {
    let vid = variantId;
    if (!vid) {
      const r = await c.query<{ id: string }>(
        "insert into product_variants(product_id, external_id, sku, label, size, currency, availability, source, position) values ($1,$2,$3,$4,$4,'EGP',$5,'manual',500) returning id",
        [productId, `manual:${randomUUID()}`, sku, label, availability],
      );
      vid = r.rows[0]!.id;
      await c.query("delete from product_prices where product_id=$1 and variant_id is null", [productId]); // prices now live on sizes
    } else {
      assertUuid(vid, "Variant");
      await c.query("update product_variants set label=$3, sku=$4, availability=$5 where id=$1 and product_id=$2", [vid, productId, label, sku, availability]);
    }
    await setPrices(c, productId, vid, form, "vprice_");
    await c.query("update products set updated_at=now() where id=$1", [productId]);
  });
  back(form, productId);
}

async function deleteVariant(form: FormData) {
  "use server";
  const user = await requireUser();
  const productId = String(form.get("product_id"));
  await assertMerchantAccess(user, await productOrg(productId), "catalog:write");
  const vid = String(form.get("variant_id"));
  assertUuid(vid, "Variant");
  await q("delete from product_variants where id=$1 and product_id=$2", [vid, productId]);
  back(form, productId);
}

async function imageAction(form: FormData) {
  "use server";
  const user = await requireUser();
  const productId = String(form.get("product_id"));
  await assertMerchantAccess(user, await productOrg(productId), "catalog:write");
  const remove = String(form.get("remove_id") ?? "");
  if (remove) {
    assertUuid(remove, "Image");
    await q("delete from product_images where id=$1 and product_id=$2", [remove, productId]);
  } else {
    const url = httpsUrl.parse(form.get("url") ?? "");
    if (url) await q("insert into product_images(product_id, url, thumb_url, alt, position) select $1,$2,$2,name_en,(select count(*) from product_images where product_id=$1) from products where id=$1", [productId, url]);
  }
  back(form, productId);
}

async function statusAction(form: FormData) {
  "use server";
  const user = await requireUser();
  const productId = String(form.get("product_id"));
  const orgId = await productOrg(productId);
  await assertMerchantAccess(user, orgId, "catalog:write");
  const want = z.enum(["pending", "approved", "rejected", "draft", "delete"]).parse(form.get("status"));
  if ((want === "approved" || want === "rejected") && !user.is_platform_admin) throw new Error("Only platform admins can approve or reject");
  if (want === "delete") {
    await q("delete from products where id=$1", [productId]);
    await q("insert into audit_logs(actor_user_id, action, target_type, target_id) values ($1,'product.delete','product',$2)", [user.id, productId]);
    const l = String(form.get("locale"));
    revalidatePath("/[locale]/merchant", "page");
    redirect(`/${isLocale(l) ? l : "en"}/merchant`);
  }
  await q("update products set moderation_status=$2, updated_at=now() where id=$1", [productId, want]);
  await q("insert into audit_logs(actor_user_id, action, target_type, target_id, meta) values ($1,'product.status','product',$2,$3)", [user.id, productId, JSON.stringify({ status: want })]);
  back(form, productId);
}

export default async function ProductEditor({ params, searchParams }: { params: Promise<{ locale: string; id: string }>; searchParams: Promise<{ org?: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  const { id } = await params;
  const isNew = id === "new";
  const orgId = isNew ? String((await searchParams).org ?? "") : await productOrg(id).catch(() => notFound());
  await assertMerchantAccess(user, orgId, "catalog:read").catch(() => notFound());
  const p = isNew
    ? null
    : await q1<{ id: string; name_en: string; name_ar: string | null; description_en: string | null; description_ar: string | null; design_role: string | null; availability: string; official_url: string | null; materials: string[]; colors: string[]; style_tags: string[]; width_cm: number | null; height_cm: number | null; depth_cm: number | null; sku: string | null; moderation_status: string; source: string }>(
        "select * from products where id=$1",
        [id],
      );
  const variants = isNew ? [] : await q<{ id: string; label: string; sku: string | null; availability: string; source: string; prices: Record<string, number> }>(
    `select v.id, v.label, v.sku, v.availability, v.source,
            coalesce((select json_object_agg(pp.currency, pp.price_minor) from product_prices pp where pp.variant_id = v.id), '{}') as prices
       from product_variants v where v.product_id=$1 order by v.position, v.label`,
    [id],
  );
  const productPrices = isNew ? {} : Object.fromEntries((await q<{ currency: string; price_minor: number }>("select currency, price_minor from product_prices where product_id=$1 and variant_id is null", [id])).map((r) => [r.currency, r.price_minor]));
  const images = isNew ? [] : await q<{ id: string; url: string }>("select id, url from product_images where product_id=$1 order by position", [id]);
  const major = (m: number | undefined, cur: string) => (m === undefined ? "" : String(m / 100).replace(/\.0+$/, "") + (cur ? "" : ""));
  const hidden = (
    <>
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="product_id" value={id} />
    </>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-10">
      <Link className="text-sm underline" href={`/${locale}/merchant`}>← Merchant dashboard</Link>
      <h1 className="text-3xl">{isNew ? "New product" : p?.name_en}</h1>
      {p && <p className="text-sm text-muted">Status: <b>{p.moderation_status}</b> · source: {p.source.replace(/_/g, " ")}</p>}

      <form action={saveProduct} className="panel grid gap-4 p-6 md:grid-cols-2">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="org_id" value={orgId} />
        <input type="hidden" name="locale" value={locale} />
        <label><span className="label">Name (English)</span><input className="input" name="name_en" required defaultValue={p?.name_en ?? ""} /></label>
        <label><span className="label">Name (Arabic)</span><input className="input" name="name_ar" dir="rtl" defaultValue={p?.name_ar ?? ""} /></label>
        <label className="md:col-span-2"><span className="label">Description (English)</span><textarea className="input" rows={3} name="description_en" defaultValue={p?.description_en ?? ""} /></label>
        <label className="md:col-span-2"><span className="label">Description (Arabic)</span><textarea className="input" rows={3} name="description_ar" dir="rtl" defaultValue={p?.description_ar ?? ""} /></label>
        <label><span className="label">Type (used by the AI planner)</span>
          <select className="input" name="design_role" defaultValue={p?.design_role ?? ""}><option value="">— not used in designs —</option>{DESIGN_ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}</select>
        </label>
        <label><span className="label">Availability</span>
          <select className="input" name="availability" defaultValue={p?.availability ?? "in_stock"}>{["in_stock", "backorder", "out_of_stock", "unknown"].map((a) => <option key={a} value={a}>{a.replace("_", " ")}</option>)}</select>
        </label>
        <label><span className="label">SKU</span><input className="input" name="sku" dir="ltr" defaultValue={p?.sku ?? ""} /></label>
        <label><span className="label">Official product page (https)</span><input className="input" name="official_url" dir="ltr" defaultValue={p?.official_url ?? ""} /></label>
        <label><span className="label">Materials (comma separated)</span><input className="input" name="materials" defaultValue={p?.materials.join(", ") ?? ""} /></label>
        <label><span className="label">Colours (comma separated)</span><input className="input" name="colors" defaultValue={p?.colors.join(", ") ?? ""} /></label>
        <label><span className="label">Style tags (comma separated)</span><input className="input" name="style_tags" defaultValue={p?.style_tags.join(", ") ?? ""} /></label>
        <div className="grid grid-cols-3 gap-2">
          {(["width_cm", "height_cm", "depth_cm"] as const).map((k) => <label key={k}><span className="label">{k.replace("_cm", "")} cm</span><input className="input" name={k} inputMode="decimal" defaultValue={p?.[k] ?? ""} /></label>)}
        </div>
        {(isNew || variants.length === 0) && (
          <div className="grid grid-cols-2 gap-2 md:col-span-2">
            {CURRENCIES.map((c) => <label key={c}><span className="label">Price {c} (no sizes)</span><input className="input" name={`price_${c}`} inputMode="decimal" dir="ltr" defaultValue={major((productPrices as Record<string, number>)[c], c)} /></label>)}
          </div>
        )}
        <p className="text-xs text-muted md:col-span-2">Leave unknown values empty — they are shown as unknown, never guessed.{isNew && !user.is_platform_admin ? " New products are reviewed by the platform before customers see them." : ""}</p>
        <div className="md:col-span-2"><button className="btn btn-primary">{isNew ? "Create product" : "Save details"}</button></div>
      </form>

      {!isNew && (
        <>
          <section className="panel p-6">
            <h2 className="mb-3 text-xl">Sizes & prices</h2>
            <div className="space-y-2">
              {[...variants, null].map((v) => (
                <form key={v?.id ?? "new"} action={saveVariant} className="grid items-end gap-2 border-b border-line pb-2 md:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
                  {hidden}
                  <input type="hidden" name="variant_id" value={v?.id ?? ""} />
                  <label><span className="label">{v ? "Size / option" : "Add a size"}</span><input className="input" name="label" required defaultValue={v?.label ?? ""} placeholder="Size: W 40cm H 60cm" /></label>
                  <label><span className="label">SKU</span><input className="input" name="sku" dir="ltr" defaultValue={v?.sku ?? ""} /></label>
                  {CURRENCIES.map((c) => <label key={c}><span className="label">{c}</span><input className="input" name={`vprice_${c}`} inputMode="decimal" dir="ltr" defaultValue={major(v?.prices[c], c)} /></label>)}
                  <div className="flex gap-1">
                    <select className="input" name="availability" defaultValue={v?.availability ?? "in_stock"} aria-label="Availability">{["in_stock", "backorder", "out_of_stock", "unknown"].map((a) => <option key={a} value={a}>{a.replace("_", " ")}</option>)}</select>
                    <button className="btn btn-ghost btn-sm">{v ? "Save" : "Add"}</button>
                  </div>
                </form>
              ))}
            </div>
            {variants.map((v) => (
              <form key={v.id} action={deleteVariant} className="inline">
                {hidden}
                <input type="hidden" name="variant_id" value={v.id} />
                <button className="me-3 text-xs text-muted hover:text-danger">Remove “{v.label.replace(/^Size:\s*/, "").slice(0, 30)}”</button>
              </form>
            ))}
            {variants.length > 0 && <p className="mt-2 text-xs text-muted">Prices shown: {variants.slice(0, 3).map((v) => Object.entries(v.prices).map(([c, m]) => formatMoney(m, c, locale)).join(" / ")).join(" · ")}…</p>}
          </section>

          <section className="panel p-6">
            <h2 className="mb-3 text-xl">Images</h2>
            <div className="flex flex-wrap gap-3">
              {images.map((im) => (
                <form key={im.id} action={imageAction} className="text-center">
                  {hidden}
                  <input type="hidden" name="remove_id" value={im.id} />
                  <img src={im.url} alt="" className="h-24 w-24 rounded object-cover" />
                  <button className="text-xs text-muted hover:text-danger">Remove</button>
                </form>
              ))}
            </div>
            <form action={imageAction} className="mt-3 flex gap-2">
              {hidden}
              <input className="input" name="url" dir="ltr" placeholder="https://…/product-photo.jpg" aria-label="Image URL" />
              <button className="btn btn-ghost btn-sm">Add image</button>
            </form>
          </section>

          <section className="panel flex flex-wrap gap-2 p-6">
            {(user.is_platform_admin ? ["approved", "rejected", "pending"] : ["pending", "draft"]).map((st) => (
              <form key={st} action={statusAction}>
                {hidden}
                <input type="hidden" name="status" value={st} />
                <button className="btn btn-ghost btn-sm" disabled={p?.moderation_status === st}>{st === "pending" ? "Submit for review" : st === "draft" ? "Hide (draft)" : st === "approved" ? "Approve" : "Reject"}</button>
              </form>
            ))}
            <form action={statusAction} className="ms-auto">
              {hidden}
              <input type="hidden" name="status" value="delete" />
              <button className="btn btn-ghost btn-sm text-danger">Delete product</button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
