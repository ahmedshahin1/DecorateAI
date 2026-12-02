/* eslint-disable @next/next/no-img-element -- merchant product images */
/**
 * Account: profile & preferences (the optional onboarding questions), saved
 * products, plan usage, and permanent account deletion (privacy).
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formatMoney } from "@/lib/currency";
import { dict, isLocale } from "@/lib/i18n";
import { deleteFile } from "@/lib/storage";
import { destroySession, requireUser } from "@/server/auth/session";
import { q, q1 } from "@/server/db";
import { localeFrom, requirePageUser } from "@/server/page-helpers";
import { usageSummary } from "@/server/services/usage";

async function saveProfile(form: FormData) {
  "use server";
  const user = await requireUser();
  const locale = z.enum(["en", "ar"]).parse(form.get("locale_pref"));
  const currency = z.enum(["EGP", "USD"]).parse(form.get("currency"));
  const name = String(form.get("display_name") ?? "").trim().slice(0, 120) || null;
  const prefs = {
    styles: String(form.get("styles") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 8),
    colors: String(form.get("colors") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 8),
  };
  await q("update profiles set display_name=$2, locale=$3, currency=$4, preferences=$5, updated_at=now() where id=$1", [user.id, name, locale, currency, JSON.stringify(prefs)]);
  revalidatePath("/[locale]/account", "page");
  redirect(`/${locale}/account?saved=1`);
}

async function unsave(form: FormData) {
  "use server";
  const user = await requireUser();
  await q("delete from saved_products where user_id=$1 and product_id=$2", [user.id, String(form.get("product_id"))]);
  revalidatePath("/[locale]/account", "page");
}

async function deleteAccount(form: FormData) {
  "use server";
  const user = await requireUser();
  if (String(form.get("confirm") ?? "").trim().toUpperCase() !== "DELETE") throw new Error('Type DELETE to confirm');
  // Remove private files first (room photos, renders), then the profile (cascades projects, rooms, designs, sessions).
  const files = await q<{ p: string }>(
    `select i.storage_path as p from room_images i join rooms r on r.id=i.room_id join projects pr on pr.id=r.project_id where pr.owner_user_id=$1
     union select i.thumb_path from room_images i join rooms r on r.id=i.room_id join projects pr on pr.id=r.project_id where pr.owner_user_id=$1
     union select v.image_path from design_versions v join rooms r on r.id=v.room_id join projects pr on pr.id=r.project_id where pr.owner_user_id=$1 and v.image_path is not null`,
    [user.id],
  );
  await q("insert into audit_logs(action, target_type, target_id, meta) values ('account.delete','profile',$1,$2)", [user.id, JSON.stringify({ files: files.length })]);
  await destroySession();
  await q("delete from profiles where id=$1", [user.id]);
  for (const f of files) await deleteFile(f.p).catch(() => {});
  const l = String(form.get("locale"));
  redirect(`/${isLocale(l) ? l : "en"}`);
}

export default async function Account({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ saved?: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  const t = dict(locale);
  const ar = locale === "ar";
  const [profile, saved, usage, plan] = await Promise.all([
    q1<{ display_name: string | null; currency: string | null; preferences: { styles?: string[]; colors?: string[] } }>("select display_name, currency, preferences from profiles where id=$1", [user.id]),
    q<{ id: string; name_en: string; image: string | null; min_price_minor: number | null; currency: string | null }>(
      `select p.id, p.name_en, (select url from product_images i where i.product_id=p.id order by position limit 1) as image, r.min_price_minor, r.currency
         from saved_products s join products p on p.id=s.product_id
         left join lateral (select currency, min_price_minor from product_price_ranges x where x.product_id=p.id order by (x.currency='EGP') desc limit 1) r on true
        where s.user_id=$1 order by s.created_at desc`,
      [user.id],
    ),
    usageSummary(user.id),
    q1<{ name: string }>("select pl.name from subscriptions s join plans pl on pl.code=s.plan_code where s.user_id=$1 and s.status='active' order by s.created_at desc limit 1", [user.id]),
  ]);
  const savedFlag = (await searchParams).saved;

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-10">
      <h1 className="text-3xl">{t.nav.account}</h1>
      <section className="panel p-6">
        <h2 className="mb-1 text-xl">{ar ? "الملف الشخصي والتفضيلات" : "Profile & preferences"}</h2>
        <p className="mb-4 text-sm text-muted">{ar ? "كل الحقول اختيارية — تساعد المساعد على اقتراح تصميمات تناسبك." : "Everything here is optional — it helps the assistant suggest designs you like."}</p>
        {savedFlag && <p className="mb-3 text-sm text-sage">{ar ? "تم الحفظ." : "Saved."}</p>}
        <form action={saveProfile} className="grid gap-4 md:grid-cols-2">
          <label><span className="label">{t.auth.name}</span><input className="input" name="display_name" defaultValue={profile?.display_name ?? ""} /></label>
          <label><span className="label">{ar ? "اللغة" : "Language"}</span>
            <select className="input" name="locale_pref" defaultValue={user.locale}><option value="ar">العربية</option><option value="en">English</option></select>
          </label>
          <label><span className="label">{ar ? "العملة المفضلة" : "Preferred currency"}</span>
            <select className="input" name="currency" defaultValue={profile?.currency ?? "EGP"}><option>EGP</option><option>USD</option></select>
          </label>
          <label><span className="label">{ar ? "الدولة" : "Country"}</span><input className="input" value={ar ? "مصر" : "Egypt"} disabled /></label>
          <label><span className="label">{ar ? "الطابع المفضل (مثال: مودرن، جابندي)" : "Favourite styles (e.g. modern, japandi)"}</span><input className="input" name="styles" defaultValue={profile?.preferences?.styles?.join(", ") ?? ""} /></label>
          <label><span className="label">{ar ? "الألوان المفضلة" : "Favourite colours"}</span><input className="input" name="colors" defaultValue={profile?.preferences?.colors?.join(", ") ?? ""} /></label>
          <div><button className="btn btn-primary">{t.common.save}</button></div>
        </form>
      </section>

      <section className="panel p-6">
        <h2 className="mb-3 text-xl">{ar ? "المنتجات المحفوظة" : "Saved products"} ({saved.length})</h2>
        {saved.length === 0 && <p className="text-sm text-muted">{ar ? "اضغط على القلب بجانب أي منتج في التصميم لحفظه." : "Tap the heart next to any product in a design to save it."}</p>}
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {saved.map((p) => (
            <li key={p.id} className="panel overflow-hidden">
              {p.image && <img src={p.image} alt={p.name_en} className="aspect-square w-full object-cover" loading="lazy" />}
              <div className="p-2 text-sm">
                <div className="truncate">{p.name_en}</div>
                <div className="text-xs text-muted">{p.currency ? formatMoney(p.min_price_minor, p.currency, locale) : ""}</div>
                <div className="mt-1 flex justify-between text-xs">
                  <a className="underline" href={`/api/out/${p.id}`} target="_blank" rel="noopener noreferrer">{t.ws.view}</a>
                  <form action={unsave}><input type="hidden" name="product_id" value={p.id} /><button className="text-muted hover:text-danger">{t.ws.unsave}</button></form>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel p-6 text-sm">
        <h2 className="mb-2 text-xl">{ar ? "الباقة والاستخدام" : "Plan & usage"}</h2>
        <p>{plan?.name ?? (ar ? "مجانية" : "Free")} · {usage.available} / {usage.allowance} {t.ws.credits}</p>
        <p className="mt-1 text-muted">{ar ? "الباقات المدفوعة لم تُفعّل بعد." : "Paid plans are not enabled yet."} <Link className="underline" href={`/${locale}/projects`}>{t.nav.projects}</Link></p>
      </section>

      <section className="panel border-danger/40 p-6">
        <h2 className="mb-2 text-xl text-danger">{ar ? "حذف الحساب" : "Delete account"}</h2>
        <p className="mb-3 text-sm text-muted">{ar ? "يحذف نهائياً حسابك وكل مشاريعك وصور غرفك وتصميماتك. اكتب DELETE للتأكيد." : "Permanently deletes your account, all projects, room photos and designs. Type DELETE to confirm."}</p>
        <form action={deleteAccount} className="flex gap-2">
          <input type="hidden" name="locale" value={locale} />
          <input className="input max-w-40" name="confirm" dir="ltr" placeholder="DELETE" aria-label="Type DELETE to confirm" />
          <button className="btn btn-ghost btn-sm text-danger">{ar ? "حذف نهائي" : "Delete permanently"}</button>
        </form>
      </section>
    </div>
  );
}
