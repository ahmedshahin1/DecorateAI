import { ConfirmSubmit, ProjectImport, ProjectTools } from "@/components/projects/project-tools";
import Link from "next/link";
import { DEFAULT_MARKET } from "@/config/brand";
import { formatMoney } from "@/lib/currency";
import { dict } from "@/lib/i18n";
import { q } from "@/server/db";
import { localeFrom, requirePageUser } from "@/server/page-helpers";
import { ROOM_TYPES } from "@/server/ai/schemas";
import { catalogCurrencies } from "@/server/services/catalog";
import { usageSummary } from "@/server/services/usage";
import { addRoomAction, createProjectAction, deleteProjectAction } from "./actions";

export default async function Projects({ params }: { params: Promise<{ locale: string }> }) {
  const locale = await localeFrom(params);
  const user = await requirePageUser(locale);
  const t = dict(locale);
  const [projects, currencies, usage] = await Promise.all([
    q<{ id: string; name: string; client_name: string | null; currency: string; rooms: { id: string; name: string; room_type: string; budget_minor: number | null; versions: number }[] }>(
      `select p.id, p.name, p.client_name, p.currency,
              coalesce((select json_agg(json_build_object('id', r.id, 'name', r.name, 'room_type', r.room_type, 'budget_minor', r.budget_minor,
                 'versions', (select count(*) from design_versions v where v.room_id = r.id)) order by r.created_at) from rooms r where r.project_id = p.id), '[]') as rooms
         from projects p
        where p.owner_user_id = $1 or exists (select 1 from organization_members m where m.organization_id = p.organization_id and m.user_id = $1)
        order by p.updated_at desc`,
      [user.id],
    ),
    catalogCurrencies(DEFAULT_MARKET),
    usageSummary(user.id),
  ]);

  return (
    <div className="mx-auto grid max-w-7xl gap-10 px-4 py-10 lg:grid-cols-[1fr_380px]">
      <section>
        <div className="mb-6 flex items-baseline justify-between gap-4">
          <h1 className="text-3xl">{t.projects.title}</h1>
          <span className="flex items-center gap-3">
            <ProjectImport locale={locale} />
            <span className="text-sm text-muted" data-testid="credits">{usage.available} {t.ws.credits}</span>
          </span>
        </div>
        {projects.length === 0 && <p className="text-muted">{t.projects.empty}</p>}
        {/* Designers: projects are grouped by client. */}
        {[...new Set(projects.map((p) => p.client_name ?? ""))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map((client) => (
        <div key={client || "_own"} className="mb-6">
        {projects.some((p) => p.client_name) && <h2 className="mb-2 text-sm uppercase tracking-wider text-muted">{client || (locale === "ar" ? "مشاريعي" : "My own projects")}</h2>}
        <ul className="space-y-4">
          {projects.filter((p) => (p.client_name ?? "") === client).map((p) => (
            <li key={p.id} className="panel p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl">{p.name}</h2>
                  {p.client_name && <p className="text-sm text-muted">{p.client_name}</p>}
                  <ProjectTools projectId={p.id} name={p.name} locale={locale} />
                </div>
                <form action={deleteProjectAction}>
                  <input type="hidden" name="project_id" value={p.id} />
                  <input type="hidden" name="locale" value={locale} />
                  <ConfirmSubmit label={t.ws.remove} testId="project-delete" question={locale === "ar" ? `حذف المشروع «${p.name}» بكل غرفه ونسخه وصوره؟ لا يمكن التراجع. صدّر نسخة احتياطية أولًا إن أردت.` : `Delete the project "${p.name}" with all its rooms, versions and photos? This cannot be undone — export a backup first if you may need it.`} />
                </form>
              </div>
              <ul className="mt-4 divide-y divide-line border-t border-line">
                {p.rooms.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <span>
                      {r.name} · <span className="text-muted">{t.roomTypes[r.room_type as keyof typeof t.roomTypes] ?? r.room_type}</span>
                      {r.budget_minor !== null && <span className="text-muted"> · {formatMoney(r.budget_minor, p.currency, locale)}</span>}
                      <span className="text-muted"> · v{r.versions}</span>
                    </span>
                    <Link className="btn btn-ghost btn-sm" href={`/${locale}/rooms/${r.id}`}>{t.projects.open}</Link>
                  </li>
                ))}
              </ul>
              <form action={addRoomAction} className="mt-3 flex flex-wrap gap-2">
                <input type="hidden" name="project_id" value={p.id} />
                <input type="hidden" name="locale" value={locale} />
                <input className="input max-w-48" name="room_name" placeholder={t.projects.room} required aria-label={t.projects.room} />
                <select className="input max-w-44" name="room_type" aria-label={t.projects.roomType}>
                  {ROOM_TYPES.map((rt) => <option key={rt} value={rt}>{t.roomTypes[rt]}</option>)}
                </select>
                <button className="btn btn-ghost btn-sm">{t.projects.addRoom}</button>
              </form>
            </li>
          ))}
        </ul>
        </div>
        ))}
      </section>

      <aside className="panel h-fit p-6">
        <h2 className="mb-4 text-xl">{t.projects.new}</h2>
        <form action={createProjectAction} className="space-y-3" data-testid="new-project">
          <input type="hidden" name="locale" value={locale} />
          <div><label className="label" htmlFor="name">{t.projects.name}</label><input className="input" id="name" name="name" required defaultValue={t.projects.new === "New design project" ? "My home" : "بيتي"} /></div>
          <div><label className="label" htmlFor="client_name">{t.projects.client}</label><input className="input" id="client_name" name="client_name" /></div>
          <div><label className="label" htmlFor="room_name">{t.projects.room}</label><input className="input" id="room_name" name="room_name" required defaultValue={t.roomTypes.living_room} /></div>
          <div>
            <label className="label" htmlFor="room_type">{t.projects.roomType}</label>
            <select className="input" id="room_type" name="room_type">{ROOM_TYPES.map((rt) => <option key={rt} value={rt}>{t.roomTypes[rt]}</option>)}</select>
          </div>
          <div className="grid grid-cols-[1fr_110px] gap-2">
            <div><label className="label" htmlFor="budget">{t.projects.budget}</label><input className="input" id="budget" name="budget" inputMode="decimal" dir="ltr" placeholder="1500" /></div>
            <div>
              <label className="label" htmlFor="currency">{t.projects.currency}</label>
              <select className="input" id="currency" name="currency">{(currencies.length ? currencies : ["EGP"]).map((c) => <option key={c}>{c}</option>)}</select>
            </div>
          </div>
          <p className="text-xs text-muted">{t.projects.currencyNote}</p>
          <button className="btn btn-primary w-full">{t.projects.create}</button>
        </form>
      </aside>
    </div>
  );
}
