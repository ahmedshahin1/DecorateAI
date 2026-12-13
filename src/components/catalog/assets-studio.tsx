"use client";
/* eslint-disable @next/next/no-img-element -- merchant photos and local asset files */
/**
 * 3-D Assets studio: every catalog product with its 3-D preparation state; one product's photos, isolated and
 * completed references, reconstruction attempts and the validated model (interactive viewer); rebuild, approve or
 * reject approximate models; and the preparation queue (pause / resume / cancel / retry / move to front).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { MeshViewer } from "@/components/workspace/mesh-viewer";

type Locale = "en" | "ar";
type Row = {
  id: string; name: string; role: string | null; image: string | null; currency: string | null; min_price_minor: number | null; max_price_minor: number | null; variants: number;
  materials: string[]; colors: string[]; mesh_status: string | null; meshes: number; review: string | null; job_status: string | null; job_progress: number | null; job_message: string | null; in_csv: boolean;
};
type List = { rows: Row[]; total: number; facets: { roles: { role: string; n: number }[]; materials: string[]; colors: string[]; statuses: Record<string, number> }; strict: boolean; currency: string | null; catalogImport?: { state: string; error: string | null } | null };
type Job = { id: string; status: string; priority: number; progress: number; progress_message: string | null; error: string | null; created_at: string; started_at: string | null; finished_at: string | null; product_id: string; name: string | null; cost_meta: { status?: string; reason?: string; seconds?: number } | null };
type Queue = { paused: boolean; jobs: Job[]; counts: Record<string, number> };
type Mesh = {
  variant_key: string; variant_label: string | null; status: string; mesh_path: string | null; views_path: string | null; input_path: string | null; method: string | null; strategy: string | null; shape_class: string | null;
  confidence: number | null; stats: { vertices?: number; faces?: number; size_cm?: { w: number; h: number; d: number }; catalog_cm?: { w?: number | null; h?: number | null; d?: number | null }; assumed?: string[] } | null;
  quality: { reasons?: string[]; estimated?: string } | null; attempts: { strategy: string; status: string; reasons: string[]; seconds: number; photoRank: number }[] | null;
  stage_message: string | null; processed_at: string | null; review_decision: string | null; review_note: string | null; build_seconds: number | null;
};
type Detail = {
  product: { id: string; name_en: string; sku: string | null; design_role: string | null; materials: string[]; colors: string[]; width_cm: number | null; height_cm: number | null; depth_cm: number | null; official_url: string | null; source: string };
  variants: { id: string; label: string; size: string | null; price_minor: number | null; currency: string | null; source: string | null }[];
  photos: string[];
  assets: { id: string; source_url: string; status: string; classification: string; quality_status: string | null; confidence: number; cutout_path: string | null; completed_path: string | null; notes: string[]; variant_key: string | null }[];
  meshes: Mesh[];
  jobs: { id: string; status: string; progress: number; progress_message: string | null; error: string | null; created_at: string; cost_meta: { status?: string; reason?: string; seconds?: number } | null }[];
};

const S = {
  en: {
    title: "3-D Assets", sub: "Every catalog product, its photos and its 3-D model. Models are built on this computer by the local AI engine.",
    strict: "Catalog: Shaheen Farouk Designs approved CSV price list only.", importing: "Importing the Shaheen Farouk Designs catalog (first launch, about a minute) — this page updates by itself.", importFailed: "The catalog import failed; it will be retried the next time the app starts", all: "All", search: "Search name or SKU", role: "Category", status: "3-D status", material: "Material", color: "Colour", min: "Min price", max: "Max price",
    apply: "Filter", prepare: "Prepare 3-D", prepareSel: "Prepare selected", prepareShown: "Prepare all shown", rebuild: "Rebuild", build: "Build", queue: "Preparation queue", pause: "Pause queue", resume: "Resume queue",
    paused: "Paused — running items finish their current build, nothing new starts.", cancel: "Cancel", retry: "Retry", front: "Move to front", cancelAll: "Cancel all waiting", empty: "Nothing in the queue.",
    approve: "Approve", reject: "Reject", undo: "Clear decision", approvedNote: "Approved — used in room renders.", rejectedNote: "Rejected — never placed in a room until rebuilt.", note: "Note (optional)",
    photos: "Merchant photos", isolated: "Isolated product", completed: "Completed reference", model: "3-D model", views: "Six-view check", attempts: "Reconstruction attempts", noModel: "No 3-D model yet.",
    size: "Model size", catalogSize: "Catalog size", method: "Method", confidence: "Confidence", built: "Build time", reasons: "Validation notes", assumed: "Assumed", jobs: "Recent jobs", close: "Close", open: "Open",
    st: { ready: "Ready", approximate: "Approximate", needs_review: "Needs review", failed: "Failed", none: "Not prepared", queued: "In queue", processing: "Building", reconstructing: "Building", repairing: "Repairing", validating: "Validating", pending: "Waiting" } as Record<string, string>,
    js: { QUEUED: "Waiting", PROCESSING: "Building", COMPLETED: "Done", FAILED: "Failed", CANCELLED: "Cancelled" } as Record<string, string>,
    notCsv: "Not in the CSV price list", manager: "Only the catalog owner can build or review models.", queued: "queued", skipped: "already in the queue", prev: "Previous", next: "Next",
  },
  ar: {
    title: "الأصول ثلاثية الأبعاد", sub: "كل منتج في الكتالوج وصوره ونموذجه ثلاثي الأبعاد. تُبنى النماذج على هذا الجهاز بمحرك الذكاء الاصطناعي المحلي.",
    strict: "الكتالوج: قائمة أسعار شاهين فاروق ديزاينز المعتمدة (CSV) فقط.", importing: "جارٍ استيراد كتالوج شاهين فاروق ديزاينز (أول تشغيل، حوالي دقيقة) — الصفحة تتحدث تلقائيًا.", importFailed: "فشل استيراد الكتالوج؛ ستُعاد المحاولة عند تشغيل التطبيق مرة أخرى", all: "الكل", search: "ابحث بالاسم أو الكود", role: "الفئة", status: "حالة النموذج", material: "الخامة", color: "اللون", min: "أقل سعر", max: "أعلى سعر",
    apply: "تصفية", prepare: "جهّز النموذج", prepareSel: "جهّز المحدد", prepareShown: "جهّز كل المعروض", rebuild: "أعد البناء", build: "ابنِ", queue: "قائمة التجهيز", pause: "إيقاف مؤقت", resume: "استئناف",
    paused: "متوقفة مؤقتًا — العنصر الجاري يكمل البناء الحالي ولا يبدأ جديد.", cancel: "إلغاء", retry: "إعادة المحاولة", front: "قدّمه للأول", cancelAll: "ألغِ كل المنتظر", empty: "لا شيء في القائمة.",
    approve: "اعتماد", reject: "رفض", undo: "إلغاء القرار", approvedNote: "معتمد — يُستخدم في تصميم الغرف.", rejectedNote: "مرفوض — لن يوضع في أي غرفة حتى يُعاد بناؤه.", note: "ملاحظة (اختياري)",
    photos: "صور التاجر", isolated: "المنتج معزولًا", completed: "المرجع المكتمل", model: "النموذج ثلاثي الأبعاد", views: "فحص من ست زوايا", attempts: "محاولات البناء", noModel: "لا يوجد نموذج بعد.",
    size: "مقاس النموذج", catalogSize: "مقاس الكتالوج", method: "الطريقة", confidence: "الثقة", built: "زمن البناء", reasons: "ملاحظات التحقق", assumed: "افتراضات", jobs: "آخر المهام", close: "إغلاق", open: "فتح",
    st: { ready: "جاهز", approximate: "تقريبي", needs_review: "يحتاج مراجعة", failed: "فشل", none: "غير مجهز", queued: "في القائمة", processing: "قيد البناء", reconstructing: "قيد البناء", repairing: "إصلاح", validating: "تحقق", pending: "انتظار" } as Record<string, string>,
    js: { QUEUED: "منتظر", PROCESSING: "قيد البناء", COMPLETED: "تم", FAILED: "فشل", CANCELLED: "أُلغي" } as Record<string, string>,
    notCsv: "غير موجود في قائمة الأسعار", manager: "صاحب الكتالوج فقط يستطيع بناء النماذج أو مراجعتها.", queued: "أُضيف", skipped: "موجود بالفعل في القائمة", prev: "السابق", next: "التالي",
  },
};
const tone: Record<string, string> = { ready: "bg-sage/20 text-ink", approximate: "bg-warn/20 text-ink", needs_review: "bg-danger/15 text-danger", failed: "bg-danger/15 text-danger" };
const file = (productId: string, path: string | null) => (path ? `/api/files/asset/${productId}?path=${encodeURIComponent(path)}` : null);
const money = (m: number | null, c: string | null, l: Locale) => (m == null || !c ? "—" : new Intl.NumberFormat(l === "ar" ? "ar-EG" : "en-EG", { style: "currency", currency: c, maximumFractionDigits: 0 }).format(m / 100));

async function call<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`);
  return j as T;
}

export function AssetsStudio({ locale, canManage }: { locale: Locale; canManage: boolean }) {
  const t = S[locale];
  const [f, setF] = useState({ q: "", role: "", status: "", material: "", color: "", min: "", max: "", page: 1 });
  const [list, setList] = useState<List | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  const [showQueue, setShowQueue] = useState(false);
  const qs = useMemo(() => new URLSearchParams(Object.entries(f).filter(([k, v]) => v !== "" && !(k === "page" && v === 1)).map(([k, v]) => [k, String(v)])).toString(), [f]);
  const load = useCallback(() => call<List>(`/api/assets?${qs}`).then(setList).catch((e) => setMsg((e as Error).message)), [qs]);
  const loadQueue = useCallback(() => call<Queue>("/api/assets?queue=1").then(setQueue).catch(() => {}), []);
  const loadDetail = useCallback(() => (open ? call<Detail>(`/api/assets/${open}`).then(setDetail).catch((e) => setMsg((e as Error).message)) : Promise.resolve(setDetail(null))), [open]);
  useEffect(() => void load(), [load]);
  // First launch: the catalog is still being imported — say so and refresh until it is in.
  const importing = list?.catalogImport?.state === "running";
  useEffect(() => {
    if (!importing) return;
    const i = setInterval(() => void load(), 5000);
    return () => clearInterval(i);
  }, [importing, load]);
  useEffect(() => void loadQueue(), [loadQueue]);
  useEffect(() => void loadDetail(), [loadDetail]);
  const active = (queue?.counts.QUEUED ?? 0) + (queue?.counts.PROCESSING ?? 0);
  useEffect(() => {
    if (!active && !showQueue) return;
    const i = setInterval(() => {
      void loadQueue();
      void load();
      if (open) void loadDetail();
    }, 3000);
    return () => clearInterval(i);
  }, [active, showQueue, open, load, loadQueue, loadDetail]);

  const act = async (body: unknown) => {
    setMsg(null);
    try {
      const r = await call<{ queued?: number; skipped?: number }>("/api/assets", body);
      if (r.queued !== undefined) setMsg(`${r.queued} ${t.queued}${r.skipped ? ` · ${r.skipped} ${t.skipped}` : ""}`);
      await Promise.all([loadQueue(), load(), loadDetail()]);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const prepare = (items: { productId: string; variantId?: string | null }[], force = false, front = false) => act({ action: "prepare", items: items.map((i) => ({ productId: i.productId, variantId: i.variantId ?? null })), force, front });
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v, page: 1 });
  const badge = (s: string | null) => <span className={`rounded px-1.5 py-0.5 text-xs ${tone[s ?? ""] ?? "bg-line/60 text-muted"}`} data-testid="mesh-status">{t.st[s ?? "none"] ?? s}</span>;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8" data-testid="assets-studio">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl">{t.title}</h1>
          <p className="text-sm text-muted">{t.sub}</p>
          {list?.strict && <p className="text-xs text-muted" data-testid="catalog-policy">{t.strict} · {list.total}</p>}
          {importing && <p className="text-sm" role="status" data-testid="catalog-importing">{t.importing}</p>}
          {list?.catalogImport?.state === "failed" && !list.total && <p className="text-sm text-danger" role="alert">{t.importFailed}: {list.catalogImport.error}</p>}
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => setShowQueue(!showQueue)} data-testid="queue-toggle">
          {t.queue} ({active}){queue?.paused ? " ⏸" : ""}
        </button>
      </div>
      {!canManage && <p className="mb-3 text-sm text-warn">{t.manager}</p>}
      {msg && <p className="mb-3 text-sm" role="status" data-testid="assets-msg">{msg}</p>}

      {list && (
        <div className="mb-3 flex flex-wrap gap-1 text-xs">
          {["", "ready", "approximate", "needs_review", "failed", "none", "queued"].map((s) => (
            <button key={s} className={`btn btn-sm ${f.status === s ? "btn-primary" : "btn-ghost"}`} onClick={() => set("status", s)} data-testid={`status-${s || "all"}`}>
              {s ? t.st[s] : t.all} {s && s !== "queued" ? `(${list.facets.statuses[s] ?? 0})` : ""}
            </button>
          ))}
        </div>
      )}
      <form className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), void load())}>
        <input className="input w-56" placeholder={t.search} aria-label={t.search} value={f.q} onChange={(e) => set("q", e.target.value)} data-testid="assets-search" />
        <select className="input w-44" aria-label={t.role} value={f.role} onChange={(e) => set("role", e.target.value)}>
          <option value="">{t.role}: {t.all}</option>
          {list?.facets.roles.map((r) => <option key={r.role} value={r.role}>{r.role.replace(/_/g, " ")} ({r.n})</option>)}
        </select>
        <select className="input w-36" aria-label={t.material} value={f.material} onChange={(e) => set("material", e.target.value)}>
          <option value="">{t.material}: {t.all}</option>
          {list?.facets.materials.map((m) => <option key={m}>{m}</option>)}
        </select>
        <select className="input w-32" aria-label={t.color} value={f.color} onChange={(e) => set("color", e.target.value)}>
          <option value="">{t.color}: {t.all}</option>
          {list?.facets.colors.map((m) => <option key={m}>{m}</option>)}
        </select>
        <input className="input w-28" inputMode="decimal" placeholder={`${t.min} ${list?.currency ?? ""}`} aria-label={t.min} value={f.min} onChange={(e) => set("min", e.target.value.replace(/[^\d.]/g, ""))} />
        <input className="input w-28" inputMode="decimal" placeholder={`${t.max} ${list?.currency ?? ""}`} aria-label={t.max} value={f.max} onChange={(e) => set("max", e.target.value.replace(/[^\d.]/g, ""))} />
        {canManage && (
          <>
            <button type="button" className="btn btn-primary btn-sm" disabled={!sel.size} onClick={() => void prepare([...sel].map((productId) => ({ productId })))} data-testid="prepare-selected">
              {t.prepareSel} ({sel.size})
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!list?.rows.length} onClick={() => void prepare((list?.rows ?? []).filter((r) => !r.mesh_status).map((r) => ({ productId: r.id })))}>
              {t.prepareShown}
            </button>
          </>
        )}
      </form>

      {showQueue && queue && (
        <section className="panel mb-6 p-4" data-testid="prep-queue">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="text-lg">{t.queue}</h2>
            <span className="text-xs text-muted">{Object.entries(queue.counts).map(([k, v]) => `${t.js[k] ?? k}: ${v}`).join(" · ")}</span>
            {canManage && (
              <>
                <button className="btn btn-ghost btn-sm" onClick={() => void act({ action: queue.paused ? "resume" : "pause" })} data-testid="queue-pause">{queue.paused ? t.resume : t.pause}</button>
                <button className="btn btn-ghost btn-sm" onClick={() => void act({ action: "cancel_all" })} disabled={!queue.counts.QUEUED}>{t.cancelAll}</button>
              </>
            )}
          </div>
          {queue.paused && <p className="mb-2 text-sm text-warn" data-testid="queue-paused">{t.paused}</p>}
          {!queue.jobs.length && <p className="text-sm text-muted">{t.empty}</p>}
          <ul className="divide-y divide-line text-sm">
            {queue.jobs.map((j) => (
              <li key={j.id} className="flex flex-wrap items-center gap-2 py-1.5" data-testid="queue-item" data-status={j.status}>
                <span className="w-24 text-xs text-muted">{t.js[j.status] ?? j.status}{j.priority >= 50 && j.status === "QUEUED" ? " ↑" : ""}</span>
                <button className="min-w-0 flex-1 truncate text-start underline-offset-2 hover:underline" onClick={() => setOpen(j.product_id)}>{j.name ?? j.product_id}</button>
                {j.status === "PROCESSING" && (
                  <span className="flex items-center gap-2 text-xs text-muted">
                    <progress max={100} value={j.progress} className="h-1.5 w-24" /> {j.progress_message}
                  </span>
                )}
                {j.status === "COMPLETED" && j.cost_meta && <span className="text-xs">{t.st[j.cost_meta.status ?? ""] ?? j.cost_meta.status}{j.cost_meta.seconds ? ` · ${Math.round(j.cost_meta.seconds)} s` : ""}</span>}
                {j.status === "FAILED" && <span className="max-w-xs truncate text-xs text-danger" title={j.error ?? ""}>{j.error}</span>}
                {canManage && j.status === "QUEUED" && (
                  <>
                    <button className="btn btn-ghost btn-sm" onClick={() => void act({ action: "front", jobId: j.id })}>{t.front}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void act({ action: "cancel", jobId: j.id })} data-testid="queue-cancel">{t.cancel}</button>
                  </>
                )}
                {canManage && ["FAILED", "CANCELLED"].includes(j.status) && <button className="btn btn-ghost btn-sm" onClick={() => void act({ action: "retry", jobId: j.id })}>{t.retry}</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex items-start gap-6">
        <ul className={`grid flex-1 content-start items-start gap-3 ${open ? "grid-cols-2 lg:grid-cols-3" : "grid-cols-2 md:grid-cols-3 lg:grid-cols-5"}`} data-testid="assets-grid">
          {list?.rows.map((r) => (
            <li key={r.id} className={`panel relative overflow-hidden ${open === r.id ? "ring-2 ring-clay" : ""}`} data-testid="asset-card">
              {canManage && (
                <input type="checkbox" className="absolute start-2 top-2 h-4 w-4" aria-label={r.name} checked={sel.has(r.id)} onChange={(e) => {
                  const n = new Set(sel);
                  if (e.target.checked) n.add(r.id);
                  else n.delete(r.id);
                  setSel(n);
                }} />
              )}
              <button className="block w-full text-start" onClick={() => setOpen(r.id)} data-testid="asset-open">
                {r.image ? <img src={r.image} alt="" className="aspect-square w-full object-cover" loading="lazy" /> : <div className="aspect-square w-full bg-line/40" />}
                <div className="space-y-1 p-2 text-sm">
                  <div className="truncate font-medium">{r.name}</div>
                  <div className="text-xs text-muted">{money(r.min_price_minor, r.currency, locale)}{r.max_price_minor !== r.min_price_minor ? ` – ${money(r.max_price_minor, r.currency, locale)}` : ""} · {r.variants}</div>
                  <div className="flex flex-wrap items-center gap-1">
                    {r.job_status === "PROCESSING" || r.job_status === "QUEUED" ? <span className="rounded bg-clay/15 px-1.5 py-0.5 text-xs">{t.js[r.job_status]} {r.job_status === "PROCESSING" ? `${r.job_progress}%` : ""}</span> : badge(r.mesh_status)}
                    {r.review && <span className="text-xs">{r.review === "approved" ? "✓" : "✕"}</span>}
                    {!r.in_csv && <span className="text-xs text-warn">{t.notCsv}</span>}
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
        {open && detail && (
          <aside className="panel sticky top-4 max-h-[calc(100vh-2rem)] w-[min(560px,55%)] shrink-0 overflow-y-auto p-4 text-sm" data-testid="asset-detail">
            <div className="mb-2 flex items-start justify-between gap-2">
              <div>
                <h2 className="text-xl">{detail.product.name_en}</h2>
                <p className="text-xs text-muted">{detail.product.design_role?.replace(/_/g, " ")} · {detail.product.sku ?? ""} · {detail.product.materials.join(", ")}</p>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setOpen(null)}>{t.close}</button>
            </div>
            <h3 className="eyebrow mt-3">{t.photos}</h3>
            <div className="mt-1 flex gap-2 overflow-x-auto">
              {detail.photos.map((u) => {
                const a = detail.assets.find((x) => x.source_url === u);
                return (
                  <figure key={u} className="w-24 shrink-0">
                    <img src={u} alt="" className="h-24 w-24 rounded object-cover" loading="lazy" />
                    {a && <figcaption className="text-[10px] text-muted">{a.classification} · {a.quality_status ?? a.status}</figcaption>}
                  </figure>
                );
              })}
            </div>
            {(() => {
              const best = detail.assets.find((a) => a.cutout_path);
              if (!best) return null;
              return (
                <div className="mt-3 flex gap-3">
                  <figure><figcaption className="eyebrow">{t.isolated}</figcaption><img src={file(detail.product.id, best.cutout_path)!} alt="" className="h-32 rounded border border-line bg-[conic-gradient(#eee_25%,#fff_0_50%,#eee_0_75%,#fff_0)] bg-[length:16px_16px] object-contain" /></figure>
                  {best.completed_path && <figure><figcaption className="eyebrow">{t.completed}</figcaption><img src={file(detail.product.id, best.completed_path)!} alt="" className="h-32 rounded border border-line object-contain" /></figure>}
                </div>
              );
            })()}
            {detail.variants.map((v) => {
              const m = detail.meshes.find((x) => x.variant_label === v.label || x.variant_key.endsWith(`|${v.label}`));
              return (
                <section key={v.id} className="mt-4 border-t border-line pt-3" data-testid="variant-mesh">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-medium">{v.label}</span> <span className="text-muted">{money(v.price_minor, v.currency, locale)}</span> {badge(m?.status ?? null)}
                    </div>
                    {canManage && <button className="btn btn-ghost btn-sm" onClick={() => void prepare([{ productId: detail.product.id, variantId: v.id }], !!m, true)} data-testid="rebuild">{m ? t.rebuild : t.build}</button>}
                  </div>
                  {m && !["ready", "approximate", "needs_review", "failed"].includes(m.status) && <p className="text-xs text-muted">{m.stage_message}</p>}
                  {m?.mesh_path && ["ready", "approximate"].includes(m.status) ? (
                    <div className="mt-2">
                      <MeshViewer url={file(detail.product.id, m.mesh_path)!} label={`${t.model}: ${detail.product.name_en} ${v.label}`} size={420} controls />
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                        <dt className="text-muted">{t.size}</dt><dd>{m.stats?.size_cm ? `W ${m.stats.size_cm.w} × D ${m.stats.size_cm.d} × H ${m.stats.size_cm.h} cm` : "—"}</dd>
                        <dt className="text-muted">{t.catalogSize}</dt><dd>{m.stats?.catalog_cm ? `W ${m.stats.catalog_cm.w ?? "?"} × D ${m.stats.catalog_cm.d ?? "?"} × H ${m.stats.catalog_cm.h ?? "?"} cm` : "—"}</dd>
                        <dt className="text-muted">{t.method}</dt><dd>{m.strategy ?? m.method}</dd>
                        <dt className="text-muted">{t.confidence}</dt><dd>{m.confidence != null ? Math.round(Number(m.confidence) * 100) + "%" : "—"} · {m.stats?.vertices ?? "?"} / {m.stats?.faces ?? "?"}</dd>
                        {m.build_seconds != null && <><dt className="text-muted">{t.built}</dt><dd>{Math.round(m.build_seconds)} s</dd></>}
                        {!!m.stats?.assumed?.length && <><dt className="text-muted">{t.assumed}</dt><dd>{m.stats.assumed.join("; ")}</dd></>}
                      </dl>
                      {canManage && (
                        <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="review">
                          <button className={`btn btn-sm ${m.review_decision === "approved" ? "btn-primary" : "btn-ghost"}`} onClick={() => void act({ action: "review", productId: detail.product.id, variantKey: m.variant_key, decision: "approved", note: null })} data-testid="approve">{t.approve}</button>
                          <button className={`btn btn-sm ${m.review_decision === "rejected" ? "btn-primary" : "btn-ghost"}`} onClick={() => void act({ action: "review", productId: detail.product.id, variantKey: m.variant_key, decision: "rejected", note: null })} data-testid="reject">{t.reject}</button>
                          {m.review_decision && <button className="btn btn-ghost btn-sm" onClick={() => void act({ action: "review", productId: detail.product.id, variantKey: m.variant_key, decision: null, note: null })}>{t.undo}</button>}
                        </div>
                      )}
                      {m.review_decision && <p className="mt-1 text-xs" data-testid="review-state">{m.review_decision === "approved" ? t.approvedNote : t.rejectedNote}</p>}
                    </div>
                  ) : (
                    !m && <p className="mt-1 text-xs text-muted">{t.noModel}</p>
                  )}
                  {m?.views_path && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs">{t.views}</summary>
                      <img src={file(detail.product.id, m.views_path)!} alt={t.views} className="mt-1 w-full rounded border border-line" loading="lazy" />
                    </details>
                  )}
                  {!!m?.quality?.reasons?.length && <p className="mt-1 text-xs text-muted">{t.reasons}: {m.quality.reasons.slice(0, 4).join("; ")}</p>}
                  {!!m?.attempts?.length && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs">{t.attempts} ({m.attempts.length})</summary>
                      <ol className="mt-1 list-decimal ps-5 text-xs">
                        {m.attempts.map((a, i) => <li key={i}>{a.strategy} — {t.st[a.status] ?? a.status} ({Math.round(a.seconds)} s){a.reasons.length ? `: ${a.reasons.slice(0, 2).join("; ")}` : ""}</li>)}
                      </ol>
                    </details>
                  )}
                </section>
              );
            })}
            {!!detail.jobs.length && (
              <>
                <h3 className="eyebrow mt-4">{t.jobs}</h3>
                <ul className="text-xs">
                  {detail.jobs.map((j) => (
                    <li key={j.id} data-testid="job-result" data-status={j.status} data-outcome={j.cost_meta?.status ?? ""}>
                      {new Date(j.created_at).toLocaleString(locale)} — {t.js[j.status] ?? j.status}
                      {j.status === "PROCESSING" ? ` ${j.progress}% ${j.progress_message ?? ""}` : ""}
                      {j.error ? `: ${j.error}` : ""}
                      {/* A finished job that produced no usable model says why (e.g. no validated product photo). */}
                      {j.status === "COMPLETED" && j.cost_meta?.status ? ` · ${t.st[j.cost_meta.status] ?? j.cost_meta.status.replace(/_/g, " ")}${j.cost_meta.reason ? `: ${j.cost_meta.reason}` : ""}${j.cost_meta.seconds ? ` (${Math.round(j.cost_meta.seconds)} s)` : ""}` : ""}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </aside>
        )}
      </div>
      {list && list.total > 48 && (
        <div className="mt-6 flex justify-center gap-2">
          <button className="btn btn-ghost btn-sm" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>{t.prev}</button>
          <span className="text-sm text-muted">{f.page} / {Math.ceil(list.total / 48)}</span>
          <button className="btn btn-ghost btn-sm" disabled={f.page * 48 >= list.total} onClick={() => setF({ ...f, page: f.page + 1 })}>{t.next}</button>
        </div>
      )}
    </div>
  );
}
