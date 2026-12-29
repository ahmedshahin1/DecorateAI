"use client";
/**
 * Why a render failed or is partial, what to do about it (buttons that do it, no terminal), and the non-private
 * "Render diagnostics" the founder can copy into a support message.
 */
import { useEffect, useRef, useState } from "react";
import { engineAction } from "@/lib/engine-api";
import type { Locale } from "@/lib/i18n";

type Outcome = { item_id: string; product_id: string | null; name: string; quantity: number; placed: number; status: "rendered" | "approximate" | "excluded" | "missing" | "wrong" | "unchecked"; stage: string; reason?: string };
type RenderError = { kind?: string; reason?: string; action?: string; stage?: string; products?: Outcome[]; at?: string };
type Meta = { render_error?: RenderError; render_diagnostics?: Record<string, unknown>; partial?: boolean; render_products?: Outcome[]; last_attempt?: { ok: boolean; reason?: string; action?: string } } | null;

const EN = {
  headline: {
    engine_not_running: "3-D render not available — the local AI engine is not running.",
    engine_outdated: "3-D render not available — the local AI engine needs an update.",
    renderer_unavailable: "3-D render not available — the 3-D renderer could not start.",
    disabled: "3-D rendering is turned off on this computer.",
    no_room_photo: "No room photo to render into.",
    no_products: "No products are selected.",
    no_product_photos: "None of the selected products could be prepared.",
    no_valid_meshes: "None of the selected products has a usable 3-D model.",
    render_failed: "The 3-D renderer failed.",
    empty_scene: "No product could be placed in the picture.",
    persist_failed: "The picture was rendered but could not be saved.",
    "3d_unavailable": "3-D render not available.",
    online_ai_off: "The AI photo needs an online AI service, and online AI is turned off.",
    ai_service_unavailable: "The online AI image service could not make the photo right now.",
    not_verified: "The AI picture was not right, so it is not shown.",
  } as Record<string, string>,
  generic: "The render did not complete.",
  why: "Reason:",
  todo: "What to do:",
  start: "Start local engine",
  restart: "Restart engine",
  repair: "Repair AI installation",
  setup: "Set up local AI",
  retry: "Retry render",
  replace: "Choose an alternative",
  settings: "Settings",
  allowTitle: "Your products are ready. Create the photo of your room?",
  allowOnline: "Allow and create the photo",
  allowNote: "Your room photo and the photos of the chosen products will be sent to an online image service (normally FLUX.2 on Hugging Face), which makes the picture. Nothing is sent before you agree. Only you decide this for your account, and you can switch it off again in Settings.",
  working: "Working…",
  engineOk: "Engine command sent. When it is ready, press Retry render.",
  partialTitle: "Partial render — not every selected product is in the picture.",
  excluded: "not shown",
  approx: "approximate model",
  missing: "missing in the picture",
  wrong: "does not look like the product",
  unchecked: "in the picture, please check it",
  keptPrevious: "The new picture was not good enough. Your previous picture is kept.",
  placedOf: (p: number, q: number) => `${p} of ${q} placed`,
  diag: "Render diagnostics",
  copy: "Copy diagnostics",
  copied: "Copied",
  noControls: "Engine controls are available in the desktop app or when running the app on this computer.",
};
const AR: typeof EN = {
  headline: {
    engine_not_running: "العرض ثلاثي الأبعاد غير متاح — محرك الذكاء الاصطناعي المحلي لا يعمل.",
    engine_outdated: "العرض ثلاثي الأبعاد غير متاح — المحرك المحلي يحتاج إلى تحديث.",
    renderer_unavailable: "العرض ثلاثي الأبعاد غير متاح — تعذّر تشغيل أداة العرض.",
    disabled: "العرض ثلاثي الأبعاد مُعطّل على هذا الجهاز.",
    no_room_photo: "لا توجد صورة للغرفة.",
    no_products: "لم يتم اختيار أي منتج.",
    no_product_photos: "تعذّر تجهيز أي من المنتجات المختارة.",
    no_valid_meshes: "لا يوجد نموذج ثلاثي الأبعاد صالح لأي من المنتجات المختارة.",
    render_failed: "فشلت أداة العرض ثلاثي الأبعاد.",
    empty_scene: "تعذّر وضع أي منتج في الصورة.",
    persist_failed: "تم إنشاء الصورة لكن تعذّر حفظها.",
    "3d_unavailable": "العرض ثلاثي الأبعاد غير متاح.",
    online_ai_off: "صورة الذكاء الاصطناعي تحتاج خدمة ذكاء اصطناعي عبر الإنترنت، وهي مغلقة حاليًا.",
    ai_service_unavailable: "خدمة الصور بالذكاء الاصطناعي عبر الإنترنت لم تستطع إنشاء الصورة الآن.",
    not_verified: "صورة الذكاء الاصطناعي لم تكن صحيحة، لذلك لا نعرضها.",
  },
  generic: "لم يكتمل العرض.",
  why: "السبب:",
  todo: "ما العمل:",
  start: "تشغيل المحرك المحلي",
  restart: "إعادة تشغيل المحرك",
  repair: "إصلاح تثبيت الذكاء الاصطناعي",
  setup: "إعداد الذكاء الاصطناعي المحلي",
  retry: "إعادة العرض",
  replace: "اختيار بديل",
  settings: "الإعدادات",
  allowTitle: "منتجاتك جاهزة. هل ننشئ صورة غرفتك؟",
  allowOnline: "أوافق، أنشئ الصورة",
  allowNote: "ستُرسل صورة غرفتك وصور المنتجات المختارة إلى خدمة صور عبر الإنترنت (عادةً FLUX.2 على Hugging Face) لتصنع الصورة. لا يُرسل أي شيء قبل موافقتك. هذا القرار لحسابك أنت فقط، ويمكنك إيقافه لاحقًا من الإعدادات.",
  working: "جارٍ التنفيذ…",
  engineOk: "تم إرسال الأمر إلى المحرك. عندما يجهز اضغط «إعادة العرض».",
  partialTitle: "عرض جزئي — ليست كل المنتجات المختارة ظاهرة في الصورة.",
  excluded: "غير ظاهر",
  approx: "نموذج تقريبي",
  missing: "غير موجود في الصورة",
  wrong: "لا يشبه المنتج",
  unchecked: "موجود في الصورة، يُرجى التأكد منه",
  keptPrevious: "الصورة الجديدة لم تكن جيدة بما يكفي. تم الاحتفاظ بصورتك السابقة.",
  placedOf: (p, q) => `تم وضع ${p} من ${q}`,
  diag: "تشخيص العرض",
  copy: "نسخ التشخيص",
  copied: "تم النسخ",
  noControls: "أدوات التحكم بالمحرك متاحة في تطبيق سطح المكتب أو عند تشغيل التطبيق على هذا الجهاز.",
};

/** Older versions stored image_meta as [null, {...}]: read the last object. */
export function metaObject(m: unknown): Meta {
  if (Array.isArray(m)) return ([...m].reverse().find((x) => x && typeof x === "object" && !Array.isArray(x)) ?? null) as Meta;
  return m && typeof m === "object" ? (m as Meta) : null;
}

export function RenderStatus({ meta: raw, failed, locale, busy, onRetry, onReplace }: { meta: unknown; failed: boolean; locale: Locale; busy: boolean; onRetry: () => void; onReplace?: (itemId: string) => void }) {
  const t = locale === "ar" ? AR : EN;
  const meta = metaObject(raw);
  const err = failed ? meta?.render_error : undefined;
  const products = (err?.products ?? meta?.render_products ?? []) as Outcome[];
  const partial = !failed && meta?.partial;
  const [pending, setPending] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Small screens: bring the question into view, it stands below the picture.
  const question = useRef<HTMLDivElement>(null), asks = err?.kind === "online_ai_off";
  useEffect(() => { if (asks) question.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [asks]);
  const kept = !failed && meta?.last_attempt?.ok === false ? meta.last_attempt : null;
  const unchecked = !failed ? products.filter((p) => p.status === "unchecked") : [];
  const stateWord = (p: Outcome) => p.status === "approximate" ? t.approx : p.status === "missing" ? t.missing : p.status === "wrong" ? t.wrong : p.placed > 0 ? t.placedOf(p.placed, p.quantity) : t.excluded;
  if (!failed && !partial && !kept && !unchecked.length) return null;
  const kind = err?.kind ?? "";
  const engineKinds = ["engine_not_running", "engine_outdated", "3d_unavailable"];
  const run = async (a: "start" | "restart" | "repair") => {
    setPending(a);
    setNote(null);
    try {
      await engineAction(a);
      setNote(t.engineOk);
    } catch (e) {
      setNote(`${(e as Error).message}. ${t.noControls}`);
    } finally {
      setPending(null);
    }
  };
  const allow = async () => {
    setPending("allow");
    try {
      const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "online_ai", allowed: true }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      onRetry();
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setPending(null);
    }
  };
  // Not an error: nobody has been asked yet.
  if (failed && kind === "online_ai_off")
    return (
      <div ref={question} className="scroll-mb-6 space-y-2 rounded border border-line bg-surface px-3 py-3 text-ink" data-testid="render-error" data-kind={kind}>
        <p className="font-medium">{t.allowTitle}</p>
        <p className="text-muted" data-testid="allow-note">{t.allowNote}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary btn-sm" disabled={busy || !!pending} data-testid="allow-online-ai" onClick={() => void allow()}>{pending === "allow" ? t.working : t.allowOnline}</button>
          <a className="text-muted underline" href={`/${locale}/settings#online-ai`} data-testid="open-settings">{t.settings}</a>
        </div>
        {note && <p data-testid="engine-note">{note}</p>}
      </div>
    );
  const excluded = products.filter((p) => ["excluded", "approximate", "missing", "wrong"].includes(p.status) || p.placed < p.quantity);
  return (
    <div className="space-y-2">
      {failed && (
        <div className="space-y-2 rounded border border-danger/40 bg-danger/5 px-3 py-2 text-danger" role="alert" data-testid="render-error" data-kind={kind || "unknown"}>
          <p><strong>{t.headline[kind] ?? t.generic}</strong></p>
          {err?.reason && <p><span className="font-medium">{t.why}</span> {err.reason}</p>}
          {err?.action && <p><span className="font-medium">{t.todo}</span> {err.action}</p>}
          <div className="flex flex-wrap gap-2 text-ink">
            {engineKinds.includes(kind) && (
              <>
                <button className="btn btn-primary btn-sm" disabled={!!pending} onClick={() => run("start")} data-testid="engine-start">{pending === "start" ? t.working : t.start}</button>
                <button className="btn btn-ghost btn-sm" disabled={!!pending} onClick={() => run("restart")} data-testid="engine-restart">{pending === "restart" ? t.working : t.restart}</button>
                <button className="btn btn-ghost btn-sm" disabled={!!pending} onClick={() => run("repair")} data-testid="engine-repair">{pending === "repair" ? t.working : t.repair}</button>
                <a className="btn btn-ghost btn-sm" href={`/${locale}/setup`}>{t.setup}</a>
              </>
            )}
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onRetry} data-testid="render-retry">{t.retry}</button>
            <a className={`btn btn-sm ${kind === "ai_service_unavailable" ? "btn-primary" : "btn-ghost"}`} href={`/${locale}/settings#online-ai`} data-testid="open-settings">{t.settings}</a>
          </div>
          {note && <p className="text-ink" data-testid="engine-note">{note}</p>}
        </div>
      )}
      {(partial || (failed && excluded.length > 0)) && excluded.length > 0 && (
        <div className="rounded bg-warn/10 px-3 py-2 text-warn" data-testid="render-partial">
          {partial && <p className="font-medium">{t.partialTitle}</p>}
          <ul className="mt-1 list-disc ps-4">
            {excluded.map((p) => (
              <li key={p.item_id}>
                {p.name} — {stateWord(p)}
                {p.reason ? `: ${p.reason}` : ""}
                {onReplace && p.status === "excluded" && (
                  <button className="ms-2 underline" disabled={busy} onClick={() => onReplace(p.item_id)} data-testid="replace-excluded">{t.replace}</button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {kept && (
        <div className="rounded bg-warn/10 px-3 py-2 text-warn" data-testid="render-kept-previous">
          <p className="font-medium">{t.keptPrevious}</p>
          {kept.reason && <p>{t.why} {kept.reason}</p>}
        </div>
      )}
      {unchecked.length > 0 && (
        <p className="text-muted" data-testid="render-unchecked">{unchecked.map((p) => p.name).join(", ")} — {t.unchecked}</p>
      )}
    </div>
  );
}

/** Technical details of the last render, for support. */
export function RenderDiagnostics({ meta: raw, locale }: { meta: unknown; locale: Locale }) {
  const t = locale === "ar" ? AR : EN;
  const diag = metaObject(raw)?.render_diagnostics;
  const [copied, setCopied] = useState(false);
  if (!diag) return null;
  return (
    <details className="rounded border border-line px-3 py-2 text-muted" data-testid="render-diagnostics">
      <summary className="cursor-pointer">{t.diag}</summary>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {diagRows(diag).map(([k, v]) => (
          <div key={k} className="contents"><dt className="font-medium">{k}</dt><dd className="break-all">{v}</dd></div>
        ))}
      </dl>
      <button
        className="btn btn-ghost btn-sm mt-2"
        data-testid="copy-diagnostics"
        onClick={() => {
          navigator.clipboard?.writeText(JSON.stringify(diag, null, 2)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
        }}
      >
        {copied ? t.copied : t.copy}
      </button>
    </details>
  );
}

function diagRows(d: Record<string, unknown>): [string, string][] {
  const e = d.engine as { ok?: boolean; device?: string | null; code?: string; reason?: string } | null;
  const r = d.renderer as { ok?: boolean; backend?: string; detail?: string | null; reason?: string } | null;
  const rows: [string, string][] = [
    ["Job", String(d.job_id ?? "—")],
    ["Stage", String(d.stage ?? "—")],
    ["Mode", String(d.mode ?? "—")],
    ["Engine", e ? `${e.code ?? (e.ok ? "ok" : "not ready")}${e.device ? ` · ${e.device}` : ""}${e.reason ? ` · ${e.reason}` : ""}` : "not checked"],
    ["Renderer", r ? `${r.ok ? "ok" : "unavailable"} · ${r.backend ?? ""}${r.detail ? ` (${r.detail})` : ""}${r.reason ? ` · ${r.reason}` : ""}` : "not checked"],
    ["Selected", String(d.selected ?? 0)],
    ["With photo", String(d.with_photo ?? 0)],
    ["Valid 3-D models", String(d.valid_meshes ?? 0)],
    ["Rejected", String(d.rejected ?? 0)],
    ["Rendered pieces", String(d.rendered_instances ?? 0)],
    ["Elapsed", d.elapsed_ms != null ? `${((d.elapsed_ms as number) / 1000).toFixed(1)} s` : "—"],
  ];
  if (d.kind) rows.push(["Error", String(d.kind)]);
  if (d.reason) rows.push(["Reason", String(d.reason)]);
  if (d.action) rows.push(["Action", String(d.action)]);
  return rows;
}
