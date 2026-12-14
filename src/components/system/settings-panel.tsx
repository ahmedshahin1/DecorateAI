"use client";
/**
 * Settings: language, appearance, render quality, local AI engine (status, start / stop / restart, verify, repair,
 * resource use, logs), models, hardware, disk use, outdated-build cleanup and version. Engine controls go through the
 * desktop bridge (validated IPC); nothing here runs shell commands.
 */
import { useCallback, useEffect, useState } from "react";
import { desktop, mb, type AiStatus } from "@/lib/desktop";

const T = {
  en: {
    title: "Settings", language: "Language", appearance: "Appearance", light: "Light", dark: "Dark", system: "System",
    online: "Online AI (optional)", onlineOn: "Allow free online AI services", onlineNote: "Off (default): everything stays on this computer — the design planner uses built-in rules and pictures are made by the local engine. On: your design brief and chat messages are sent to Pollinations (text.pollinations.ai) for better plans, and in 2D Preview the room picture may be sent to free Hugging Face Spaces (FLUX Kontext / Qwen Image Edit) for light blending. Free, no account; the 3-D render always stays on this computer.",
    quality: "Render quality", fast: "Fast", balanced: "Balanced", high: "High", qualityNote: "Fast: shadow map 1024 px, up to 3 reconstruction attempts per product. Balanced: 2048 px, up to 6. High: 4096 px, up to 6.",
    engine: "Local AI engine", state: "State", start: "Start", stop: "Stop", restart: "Restart", verify: "Verify files", repair: "Repair", setup: "Open setup", device: "Device", memory: "Memory", cpu: "CPU",
    models: "Models", installed: "Installed", notInstalled: "Not installed", hardware: "This computer", disk: "Disk use", clean: "Remove outdated 3-D builds", cleanNote: "builds from older reconstruction versions (kept if a saved design shows them)",
    logs: "Engine log", openLog: "Open log file", openData: "Open data folder", version: "Version", catalog: "Catalog", csv: "Shaheen Farouk Designs approved CSV price list only", allCat: "All approved products",
    notDesktop: "Engine controls are available in the desktop app.", ok: "Files verified", problems: "Problems found", owner: "Only this computer's owner account can change settings.", startup: "Start-up time",
    states: { not_installed: "Not installed", stopped: "Stopped", starting: "Starting…", running: "Running", crashed: "Stopped unexpectedly", stopping: "Stopping…" } as Record<string, string>,
  },
  ar: {
    title: "الإعدادات", language: "اللغة", appearance: "المظهر", light: "فاتح", dark: "داكن", system: "حسب النظام",
    online: "الذكاء الاصطناعي عبر الإنترنت (اختياري)", onlineOn: "اسمح بخدمات الذكاء الاصطناعي المجانية عبر الإنترنت", onlineNote: "مغلق (الافتراضي): كل شيء يبقى على هذا الكمبيوتر — مخطط التصميم يستخدم قواعد مدمجة والصور يصنعها المحرك المحلي. مفتوح: وصف التصميم ورسائل المحادثة تُرسل إلى Pollinations (text.pollinations.ai) لخطط أفضل، وفي المعاينة ثنائية الأبعاد قد تُرسل صورة الغرفة إلى مساحات Hugging Face المجانية (FLUX Kontext / Qwen Image Edit) لدمج الإضاءة. مجاني بدون حساب؛ العرض ثلاثي الأبعاد يبقى دائمًا على هذا الكمبيوتر.",
    quality: "جودة التصميم", fast: "سريع", balanced: "متوازن", high: "عالي", qualityNote: "سريع: ظلال 1024 بكسل وحتى 3 محاولات بناء لكل منتج. متوازن: 2048 وحتى 6. عالي: 4096 وحتى 6.",
    engine: "محرك الذكاء الاصطناعي المحلي", state: "الحالة", start: "تشغيل", stop: "إيقاف", restart: "إعادة تشغيل", verify: "فحص الملفات", repair: "إصلاح", setup: "فتح التجهيز", device: "الجهاز", memory: "الذاكرة", cpu: "المعالج",
    models: "النماذج", installed: "مثبّت", notInstalled: "غير مثبّت", hardware: "هذا الكمبيوتر", disk: "المساحة المستخدمة", clean: "احذف نسخ النماذج القديمة", cleanNote: "نماذج من إصدارات بناء أقدم (تُترك لو ظهرت في تصميم محفوظ)",
    logs: "سجل المحرك", openLog: "افتح ملف السجل", openData: "افتح مجلد البيانات", version: "الإصدار", catalog: "الكتالوج", csv: "قائمة أسعار شاهين فاروق ديزاينز المعتمدة (CSV) فقط", allCat: "كل المنتجات المعتمدة",
    notDesktop: "التحكم في المحرك متاح في تطبيق سطح المكتب.", ok: "الملفات سليمة", problems: "مشاكل", owner: "حساب مالك هذا الجهاز فقط يستطيع تغيير الإعدادات.", startup: "زمن التشغيل",
    states: { not_installed: "غير مثبّت", stopped: "متوقف", starting: "جارٍ التشغيل…", running: "يعمل", crashed: "توقف فجأة", stopping: "جارٍ الإيقاف…" } as Record<string, string>,
  },
};
type Srv = { onlineAI?: boolean; quality: string; catalog: string; storage: { root: string; folders: { name: string; bytes: number }[] }; outdatedBuilds: number; version: string | null };
type Metrics = Awaited<ReturnType<NonNullable<ReturnType<typeof desktop>>["metrics"]>>;
type Info = Awaited<ReturnType<NonNullable<ReturnType<typeof desktop>>["info"]>>;

export function SettingsPanel({ locale, theme, isOwner }: { locale: "en" | "ar"; theme: string; isOwner: boolean }) {
  const t = T[locale];
  const [srv, setSrv] = useState<Srv | null>(null);
  const [st, setSt] = useState<AiStatus | null>(null);
  const [m, setM] = useState<Metrics | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = typeof window !== "undefined" ? desktop() : null;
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
    const dd = desktop();
    if (!dd) return;
    void dd.info().then(setInfo).catch(() => {});
    const tick = () => {
      void dd.aiStatus().then(setSt).catch(() => {});
      void dd.metrics().then(setM).catch(() => {});
    };
    tick();
    const i = setInterval(tick, 2000);
    return () => clearInterval(i);
  }, []);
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

      <section className="panel space-y-2 p-4" data-testid="online-ai">
        <h2 className="text-lg">{t.online}</h2>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!srv?.onlineAI} disabled={!isOwner || busy || !srv} onChange={(e) => void post({ action: "online_ai", allowed: e.target.checked })} data-testid="set-online-ai" />
          {t.onlineOn}
        </label>
        <p className="text-xs text-muted">{t.onlineNote}</p>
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
            <button className="btn btn-ghost btn-sm" onClick={() => void d.openDataFolder()}>{t.openData}</button>
            <button className="btn btn-ghost btn-sm" onClick={() => void d.openLogFile()}>{t.openLog}</button>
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
