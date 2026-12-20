"use client";
/**
 * Settings: language, appearance, render quality, local AI engine (status, start / stop / restart, verify, repair,
 * resource use, logs), models, hardware, disk use, outdated-build cleanup and version. Engine controls go through the
 * desktop bridge (validated IPC); nothing here runs shell commands.
 */
import { useCallback, useEffect, useState } from "react";
import { mb, type AiStatus } from "@/lib/desktop";
import { useEngineApi, type EngineApi } from "@/lib/engine-api";

const T = {
  en: {
    title: "Settings", language: "Language", appearance: "Appearance", light: "Light", dark: "Dark", system: "System",
    online: "Online AI (needed for the AI photo)", onlineOn: "Allow online AI services", onlineNote: "The AI photo of your furnished room is made by an online image model: when you create one, your room photo (with the selected products' merchant photos placed in it) is sent to the image service below, and your design brief and chat messages to Pollinations (text.pollinations.ai) for planning. Off: nothing leaves this computer — plans use built-in rules and the AI photo is unavailable (the optional 3-D render works offline). Nothing here costs money.",
    svcTitle: "Image service", hfToken: "Free Hugging Face access token", hfHelp: "Free account at huggingface.co → Settings → Access tokens → New token (type “Read”). It raises the free daily GPU quota of the public FLUX Kontext / Qwen Image Edit services; without a token the anonymous quota is tiny and often used up. No payment details are needed.",
    apiTitle: "Image API (optional, OpenAI-compatible)", apiHelp: "Any service with an OpenAI-compatible images/edits endpoint. Example: Pollinations — base URL https://gen.pollinations.ai/v1, a free account key, model black-forest-labs/flux.2-klein-4b. A paid provider later is the same three fields.",
    baseUrl: "Base URL", apiKey: "API key", model: "Model", saveSvc: "Save", testSvc: "Check credentials", set: "set", notSet: "not set", chain: "Order tried", keyKept: "leave empty to keep the saved key",
    quality: "Render quality", fast: "Fast", balanced: "Balanced", high: "High", qualityNote: "Fast: shadow map 1024 px, up to 3 reconstruction attempts per product. Balanced: 2048 px, up to 6. High: 4096 px, up to 6.",
    engine: "Local AI engine", state: "State", start: "Start", stop: "Stop", restart: "Restart", verify: "Verify files", repair: "Repair", setup: "Open setup", device: "Device", memory: "Memory", cpu: "CPU",
    models: "Models", installed: "Installed", notInstalled: "Not installed", hardware: "This computer", disk: "Disk use", clean: "Remove outdated 3-D builds", cleanNote: "builds from older reconstruction versions (kept if a saved design shows them)",
    logs: "Engine log", openLog: "Open log file", openData: "Open data folder", version: "Version", catalog: "Catalog", csv: "Shaheen Farouk Designs approved CSV price list only", allCat: "All approved products",
    notDesktop: "Engine controls are available in the desktop app.", ok: "Files verified", problems: "Problems found", owner: "Only this computer's owner account can change settings.", startup: "Start-up time",
    states: { not_installed: "Not installed", stopped: "Stopped", starting: "Starting…", running: "Running", crashed: "Stopped unexpectedly", stopping: "Stopping…" } as Record<string, string>,
  },
  ar: {
    title: "الإعدادات", language: "اللغة", appearance: "المظهر", light: "فاتح", dark: "داكن", system: "حسب النظام",
    online: "الذكاء الاصطناعي عبر الإنترنت (مطلوب لصورة الذكاء الاصطناعي)", onlineOn: "اسمح بخدمات الذكاء الاصطناعي عبر الإنترنت", onlineNote: "صورة غرفتك المفروشة يصنعها نموذج صور عبر الإنترنت: عند إنشائها تُرسل صورة غرفتك (وفيها صور منتجات التاجر المختارة) إلى خدمة الصور أدناه، ووصف التصميم ورسائل المحادثة إلى Pollinations للتخطيط. مغلق: لا يخرج شيء من هذا الكمبيوتر — التخطيط بالقواعد المدمجة وصورة الذكاء الاصطناعي غير متاحة (العرض ثلاثي الأبعاد الاختياري يعمل بدون إنترنت). لا شيء هنا بمقابل مادي.",
    svcTitle: "خدمة الصور", hfToken: "رمز وصول Hugging Face المجاني", hfHelp: "حساب مجاني على huggingface.co ← Settings ← Access tokens ← New token (نوع Read). يزيد الحصة اليومية المجانية لخدمات FLUX Kontext / Qwen Image Edit العامة؛ بدون رمز تكون الحصة صغيرة جدًا وغالبًا مستهلكة. لا حاجة لبيانات دفع.",
    apiTitle: "واجهة صور (اختياري، متوافقة مع OpenAI)", apiHelp: "أي خدمة بها images/edits متوافقة مع OpenAI. مثال: Pollinations — الرابط https://gen.pollinations.ai/v1 ومفتاح حساب مجاني والنموذج black-forest-labs/flux.2-klein-4b. مزوّد مدفوع لاحقًا = نفس الحقول الثلاثة.",
    baseUrl: "الرابط الأساسي", apiKey: "المفتاح", model: "النموذج", saveSvc: "حفظ", testSvc: "فحص البيانات", set: "محفوظ", notSet: "غير محفوظ", chain: "ترتيب المحاولة", keyKept: "اتركه فارغًا للإبقاء على المفتاح المحفوظ",
    quality: "جودة التصميم", fast: "سريع", balanced: "متوازن", high: "عالي", qualityNote: "سريع: ظلال 1024 بكسل وحتى 3 محاولات بناء لكل منتج. متوازن: 2048 وحتى 6. عالي: 4096 وحتى 6.",
    engine: "محرك الذكاء الاصطناعي المحلي", state: "الحالة", start: "تشغيل", stop: "إيقاف", restart: "إعادة تشغيل", verify: "فحص الملفات", repair: "إصلاح", setup: "فتح التجهيز", device: "الجهاز", memory: "الذاكرة", cpu: "المعالج",
    models: "النماذج", installed: "مثبّت", notInstalled: "غير مثبّت", hardware: "هذا الكمبيوتر", disk: "المساحة المستخدمة", clean: "احذف نسخ النماذج القديمة", cleanNote: "نماذج من إصدارات بناء أقدم (تُترك لو ظهرت في تصميم محفوظ)",
    logs: "سجل المحرك", openLog: "افتح ملف السجل", openData: "افتح مجلد البيانات", version: "الإصدار", catalog: "الكتالوج", csv: "قائمة أسعار شاهين فاروق ديزاينز المعتمدة (CSV) فقط", allCat: "كل المنتجات المعتمدة",
    notDesktop: "التحكم في المحرك متاح في تطبيق سطح المكتب.", ok: "الملفات سليمة", problems: "مشاكل", owner: "حساب مالك هذا الجهاز فقط يستطيع تغيير الإعدادات.", startup: "زمن التشغيل",
    states: { not_installed: "غير مثبّت", stopped: "متوقف", starting: "جارٍ التشغيل…", running: "يعمل", crashed: "توقف فجأة", stopping: "جارٍ الإيقاف…" } as Record<string, string>,
  },
};
type Svc = { online: boolean; hfToken: "set" | "none"; imageApi: { baseUrl: string; model: string; key: string } | null; chain: string[] };
type Srv = { aiServices?: Svc; onlineAI?: boolean; quality: string; catalog: string; storage: { root: string; folders: { name: string; bytes: number }[] }; outdatedBuilds: number; version: string | null };
type Metrics = Awaited<ReturnType<EngineApi["metrics"]>>;
type Info = Awaited<ReturnType<EngineApi["info"]>>;

export function SettingsPanel({ locale, theme, isOwner }: { locale: "en" | "ar"; theme: string; isOwner: boolean }) {
  const t = T[locale];
  const [srv, setSrv] = useState<Srv | null>(null);
  const [st, setSt] = useState<AiStatus | null>(null);
  const [m, setM] = useState<Metrics | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = useEngineApi();
  const loadSrv = useCallback(
    () =>
      fetch("/api/settings")
        .then(async (r) => {
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
          setSrv(j);
        })
        .catch((e: Error) => setMsg(`Settings could not load: ${e.message}`)),
    [],
  );
  useEffect(() => void loadSrv(), [loadSrv]);
  useEffect(() => {
    const dd = d;
    if (!dd) return;
    void dd.info().then(setInfo).catch(() => {});
    const tick = () => {
      void dd.aiStatus().then(setSt).catch(() => {});
      void dd.metrics().then(setM).catch(() => {});
    };
    tick();
    const i = setInterval(tick, 2000);
    return () => clearInterval(i);
  }, [d]);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await f();
      if (r && typeof r === "object" && "ok" in r && "problems" in r) setMsg((r as { ok: boolean; problems: string[] }).ok ? t.ok : `${t.problems}: ${(r as { problems: string[] }).problems.join("; ")}`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const post = (body: unknown) => run(async () => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    if (j.removed !== undefined) setMsg(`${j.removed} / ${j.files} files`);
    await loadSrv();
  });
  const setTheme = (v: string) => {
    document.cookie = `theme=${v}; path=/; max-age=31536000; samesite=lax`;
    document.documentElement.dataset.theme = v;
  };
  const switchLang = (l: string) => (window.location.href = window.location.pathname.replace(/^\/(en|ar)/, `/${l}`));
  const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
    <div className="flex justify-between gap-4 border-b border-line py-1 text-sm last:border-0"><span className="text-muted">{k}</span><span className="text-end">{v}</span></div>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8" data-testid="settings">
      <h1 className="text-3xl">{t.title}</h1>
      {msg && <p className="text-sm" role="status" data-testid="settings-msg">{msg}</p>}
      {!isOwner && <p className="text-sm text-warn">{t.owner}</p>}
      <section className="panel grid gap-4 p-4 sm:grid-cols-3">
        <label><span className="label">{t.language}</span>
          <select className="input" value={locale} onChange={(e) => switchLang(e.target.value)} data-testid="set-language"><option value="en">English</option><option value="ar">العربية</option></select>
        </label>
        <label><span className="label">{t.appearance}</span>
          <select className="input" defaultValue={theme} onChange={(e) => setTheme(e.target.value)} data-testid="set-theme">
            <option value="light">{t.light}</option><option value="dark">{t.dark}</option><option value="system">{t.system}</option>
          </select>
        </label>
        <label><span className="label">{t.quality}</span>
          <select className="input" value={srv?.quality ?? "balanced"} disabled={!isOwner || busy} onChange={(e) => void post({ action: "quality", preset: e.target.value })} data-testid="set-quality">
            <option value="fast">{t.fast}</option><option value="balanced">{t.balanced}</option><option value="high">{t.high}</option>
          </select>
        </label>
        <p className="text-xs text-muted sm:col-span-3">{t.qualityNote}</p>
      </section>

      <section className="panel space-y-2 p-4" id="online-ai" data-testid="online-ai">
        <h2 className="text-lg">{t.online}</h2>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!srv?.onlineAI} disabled={!isOwner || busy || !srv} onChange={(e) => void post({ action: "online_ai", allowed: e.target.checked })} data-testid="set-online-ai" />
          {t.onlineOn}
        </label>
        <p className="text-xs text-muted">{t.onlineNote}</p>
        {srv?.aiServices && <AiServicesForm t={t} svc={srv.aiServices} disabled={!isOwner || busy} onSaved={() => void loadSrv()} />}
      </section>

      <section className="panel p-4" data-testid="engine-panel">
        <h2 className="mb-2 text-xl">{t.engine}</h2>
        {!d && <p className="text-sm text-muted">{t.notDesktop}</p>}
        {d && st && (
          <>
            <Row k={t.state} v={<span data-testid="engine-state" data-state={st.engine}>{t.states[st.engine] ?? st.engine}{st.lastError && st.engine !== "running" ? ` — ${st.lastError}` : ""}</span>} />
            {st.url && <Row k="URL" v={<code className="text-xs">{st.url}</code>} />}
            {m?.engine?.ok && <Row k={`${t.device} / ${t.memory} / ${t.cpu}`} v={`${m.engine.device ?? "?"} · ${m.engine.rssMb ?? "?"} MB · ${m.engine.cpu ?? "?"}%`} />}
            {m && <Row k="App" v={`${Math.round(m.app.reduce((a, p) => a + p.memMb, 0))} MB · ${m.app.reduce((a, p) => a + p.cpu, 0).toFixed(1)}% · ${Math.round(m.uptimeS / 60)} min`} />}
            {st.python && <Row k="Python" v={`${st.python.version} · ${st.packages?.torch ?? ""}`} />}
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn btn-ghost btn-sm" disabled={busy || !st.installed || st.engine === "running"} onClick={() => void run(d.aiStart)} data-testid="engine-start">{t.start}</button>
              <button className="btn btn-ghost btn-sm" disabled={busy || st.engine !== "running"} onClick={() => void run(d.aiStop)} data-testid="engine-stop">{t.stop}</button>
              <button className="btn btn-ghost btn-sm" disabled={busy || !st.installed} onClick={() => void run(d.aiRestart)} data-testid="engine-restart">{t.restart}</button>
              <button className="btn btn-ghost btn-sm" disabled={busy || !st.installed} onClick={() => void run(d.aiVerify)} data-testid="engine-verify">{t.verify}</button>
              <button className="btn btn-ghost btn-sm" disabled={busy || st.installing} onClick={() => void run(d.aiRepair)}>{t.repair}</button>
              <a className="btn btn-ghost btn-sm" href={`/${locale}/setup`}>{t.setup}</a>
            </div>
            <h3 className="eyebrow mt-4">{t.models}</h3>
            <ul className="text-sm" data-testid="model-packs">
              {st.packs.map((p) => (
                <li key={p.id} className="flex justify-between gap-3 border-b border-line py-1 last:border-0">
                  <span>{p.name} <span className="text-xs text-muted">({p.licenses.join(", ")})</span></span>
                  <span className="text-muted">{mb(p.bytes / 1e6)} · {p.installed ? t.installed : t.notInstalled}</span>
                </li>
              ))}
            </ul>
            <h3 className="eyebrow mt-4">{t.hardware}</h3>
            <Row k="OS" v={`${st.hardware.os} ${st.hardware.osRelease} (${st.hardware.arch})`} />
            <Row k="CPU" v={`${st.hardware.cpu} · ${st.hardware.cores}`} />
            <Row k="RAM" v={`${st.hardware.ramGb} GB (${st.hardware.freeRamGb} GB free)`} />
            <Row k="GPU" v={st.hardware.gpus.length ? st.hardware.gpus.map((g) => `${g.name}${g.vramGb ? ` ${g.vramGb} GB` : ""}`).join(", ") : "—"} />
            <Row k="Disk free" v={st.hardware.diskFreeGb != null ? `${st.hardware.diskFreeGb} GB` : "—"} />
            {!!st.hardware.limits.length && <ul className="mt-1 list-disc ps-5 text-xs text-muted">{st.hardware.limits.map((l) => <li key={l}>{l}</li>)}</ul>}
            <details className="mt-3">
              <summary className="cursor-pointer text-sm">{t.logs}</summary>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-paper p-2 text-xs" data-testid="engine-logs">{st.logs.slice(-200).join("\n")}</pre>
            </details>
          </>
        )}
      </section>

      <section className="panel p-4">
        <h2 className="mb-2 text-xl">{t.disk}</h2>
        {srv?.storage.folders.map((f) => <Row key={f.name} k={f.name} v={mb(f.bytes / 1e6)} />)}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button className="btn btn-ghost btn-sm" disabled={!isOwner || busy || !srv?.outdatedBuilds} onClick={() => void post({ action: "clean_outdated" })}>{t.clean}</button>
          <span className="text-xs text-muted">{srv?.outdatedBuilds ?? 0} {t.cleanNote}</span>
        </div>
        {d && (
          <div className="mt-3 flex gap-2">
            {d.isDesktop && <button className="btn btn-ghost btn-sm" onClick={() => void d.openDataFolder()}>{t.openData}</button>}
            {d.isDesktop && <button className="btn btn-ghost btn-sm" onClick={() => void d.openLogFile()}>{t.openLog}</button>}
          </div>
        )}
      </section>

      <section className="panel p-4 text-sm">
        <Row k={t.version} v={<span data-testid="app-version">{info?.version ?? srv?.version ?? "—"}{info ? ` · Electron ${info.electron} · ${info.platform}-${info.arch}` : ""}</span>} />
        {info?.startupMs != null && <Row k={t.startup} v={`${(info.startupMs / 1000).toFixed(1)} s`} />}
        <Row k={t.catalog} v={srv?.catalog === "sfd_csv" ? t.csv : t.allCat} />
        {info && <Row k="Data" v={<code className="text-xs">{info.dataDir}</code>} />}
      </section>
    </div>
  );
}

function AiServicesForm({ t, svc, disabled, onSaved }: { t: (typeof T)["en"]; svc: Svc; disabled: boolean; onSaved: () => void }) {
  const [hf, setHf] = useState("");
  const [base, setBase] = useState(svc.imageApi?.baseUrl ?? "");
  const [key, setKey] = useState("");
  const [model, setModel] = useState(svc.imageApi?.model ?? "");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const call = async (body: unknown) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      return j;
    } catch (e) {
      setNote((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 border-t border-line pt-3 text-sm">
      <h3 className="font-medium">{t.svcTitle}</h3>
      <label className="block space-y-1">
        <span>{t.hfToken} — <em data-testid="hf-token-state">{svc.hfToken === "set" ? t.set : t.notSet}</em></span>
        <input className="input w-full" type="password" autoComplete="off" placeholder="hf_…" value={hf} onChange={(e) => setHf(e.target.value)} disabled={disabled} data-testid="hf-token" />
        <span className="block text-xs text-muted">{t.hfHelp}</span>
      </label>
      <details className="space-y-2">
        <summary className="cursor-pointer">{t.apiTitle}</summary>
        <p className="text-xs text-muted">{t.apiHelp}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <input className="input" placeholder={t.baseUrl} value={base} onChange={(e) => setBase(e.target.value)} disabled={disabled} data-testid="img-api-base" />
          <input className="input" type="password" autoComplete="off" placeholder={svc.imageApi ? t.keyKept : t.apiKey} value={key} onChange={(e) => setKey(e.target.value)} disabled={disabled} data-testid="img-api-key" />
          <input className="input" placeholder={t.model} value={model} onChange={(e) => setModel(e.target.value)} disabled={disabled} data-testid="img-api-model" />
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <button
          className="btn btn-primary btn-sm"
          disabled={disabled || busy}
          data-testid="save-ai-services"
          onClick={async () => {
            const body: Record<string, unknown> = { action: "ai_services" };
            if (hf.trim()) body.hfToken = hf.trim();
            if (base.trim() || svc.imageApi) body.imageApi = { baseUrl: base.trim(), apiKey: key.trim() || undefined, model: model.trim() };
            if (await call(body)) {
              setHf("");
              setKey("");
              onSaved();
            }
          }}
        >
          {t.saveSvc}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          disabled={disabled || busy}
          data-testid="test-ai-services"
          onClick={async () => {
            const j = (await call({ action: "test_ai_services" })) as { results?: { service: string; ok: boolean; detail: string }[] } | null;
            if (j?.results) setNote(j.results.map((r) => `${r.ok ? "✔" : "✖"} ${r.service}: ${r.detail}`).join("\n"));
          }}
        >
          {t.testSvc}
        </button>
      </div>
      {note && <p className="whitespace-pre-line text-xs" data-testid="ai-services-note">{note}</p>}
      <p className="text-xs text-muted">{t.chain}: {svc.chain.join(" → ")}</p>
    </div>
  );
}
