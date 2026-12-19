"use client";
/**
 * First-launch / repair wizard for the local AI engine (desktop app). Every step reflects the real state reported
 * by the desktop process (no timers): hardware check → choice + sizes → verified downloads → engine health check.
 */
import { useCallback, useEffect, useState } from "react";
import { mb, type AiStatus, type Plan } from "@/lib/desktop";
import { useEngineApi } from "@/lib/engine-api";

const T = {
  en: {
    title: "Set up Decorate AI on this computer",
    intro: "Decorate AI runs its AI on this computer: your room photos never leave it, and there is nothing to pay. This one-time setup downloads the engine and verifies every file.",
    notDesktop: "This page manages the engine of the desktop app. In this browser, the engine is managed by the server.",
    hw: "This computer", torch: "Engine build", cpu: "CPU (works on every PC)", cuda: "NVIDIA GPU (CUDA 12.4, much faster, bigger download)",
    optional: "Optional", download: "Download", disk: "Disk space needed", install: "Download and install", installing: "Installing…",
    cancel: "Pause / cancel", resume: "Resume", retry: "Try again", done: "Ready. The local AI engine is running.", open: "Open Decorate AI",
    engine: "Engine", verify: "Verify files", repair: "Repair", limits: "Limits on this computer", resumeNote: "Downloads resume where they stopped.",
    failed: "Setup stopped", already: "Installed", logs: "Details",
  },
  ar: {
    title: "تجهيز Decorate AI على هذا الكمبيوتر",
    intro: "يعمل الذكاء الاصطناعي في Decorate AI على جهازك: صور غرفتك لا تغادره ولا توجد أي تكلفة. هذا التجهيز يتم مرة واحدة، ويحمّل المحرك ويتحقق من كل ملف.",
    notDesktop: "هذه الصفحة تدير محرك تطبيق سطح المكتب. في هذا المتصفح يدير الخادم المحرك.",
    hw: "هذا الكمبيوتر", torch: "نسخة المحرك", cpu: "المعالج CPU (يعمل على أي جهاز)", cuda: "كارت NVIDIA (CUDA 12.4، أسرع كثيرًا، تحميل أكبر)",
    optional: "اختياري", download: "حجم التحميل", disk: "المساحة المطلوبة", install: "تحميل وتثبيت", installing: "جارٍ التثبيت…",
    cancel: "إيقاف مؤقت / إلغاء", resume: "استكمال", retry: "إعادة المحاولة", done: "جاهز. محرك الذكاء الاصطناعي يعمل.", open: "افتح Decorate AI",
    engine: "المحرك", verify: "فحص الملفات", repair: "إصلاح", limits: "حدود هذا الجهاز", resumeNote: "التحميل يكمل من حيث توقف.",
    failed: "توقف التجهيز", already: "مثبّت", logs: "التفاصيل",
  },
};

export function SetupWizard({ locale }: { locale: string }) {
  const t = T[locale === "ar" ? "ar" : "en"];
  const [st, setSt] = useState<AiStatus | null>(null);
  const [torch, setTorch] = useState<"cpu" | "cu124">("cpu");
  const [packs, setPacks] = useState<string[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [chosen, setChosen] = useState(false);
  const d = useEngineApi();

  const refresh = useCallback(async () => {
    const dd = d;
    if (!dd) return;
    try {
      const s = await dd.aiStatus();
      setSt(s);
      if (!chosen) {
        setTorch(s.packages?.torch === "cu124" ? "cu124" : s.hardware.recommended.torch);
        setChosen(true);
      }
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [chosen, d]);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 1000);
    return () => clearInterval(id);
  }, [refresh]);
  useEffect(() => {
    if (d) void d.aiPlan(torch, packs).then(setPlan);
  }, [d, torch, packs, st?.installed, st?.installing]);

  if (!d) return <div className="panel p-6 text-muted">{t.notDesktop}</div>;
  if (!st) return <div className="panel p-6 text-muted" role="status">…</div>;
  const p = st.progress;
  const pct = p?.totalBytes ? Math.min(100, Math.round(((p.bytes ?? 0) / p.totalBytes) * 100)) : null;
  const ready = st.installed && st.engine === "running";
  const hw = st.hardware;

  const install = async () => {
    setErr(null);
    setBusy(true);
    try {
      await d.aiInstall(torch, packs);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
      <section className="panel p-6" aria-labelledby="setup-title">
        <h1 id="setup-title" className="text-3xl">{t.title}</h1>
        <p className="mt-3 text-muted">{t.intro}</p>

        {!st.installing && !ready && (
          <div className="mt-6 space-y-5">
            <fieldset>
              <legend className="label">{t.torch}</legend>
              <label className="flex items-center gap-2 py-1">
                <input type="radio" name="torch" checked={torch === "cpu"} onChange={() => setTorch("cpu")} data-testid="torch-cpu" /> {t.cpu}
              </label>
              <label className={`flex items-center gap-2 py-1 ${hw.cuda ? "" : "opacity-50"}`}>
                <input type="radio" name="torch" disabled={!hw.cuda} checked={torch === "cu124"} onChange={() => setTorch("cu124")} /> {t.cuda}
              </label>
              <p className="mt-1 text-xs text-muted">{hw.recommended.note}</p>
            </fieldset>
            <div>
              <div className="label">{t.download}</div>
              <ul className="divide-y divide-line rounded border border-line">
                {st.packs.map((pk) => (
                  <li key={pk.id} className="flex items-start gap-3 p-3 text-sm">
                    <input
                      type="checkbox"
                      aria-label={pk.name}
                      checked={pk.required || packs.includes(pk.id) || !!pk.installed}
                      disabled={pk.required || !!pk.installed}
                      onChange={(e) => setPacks((x) => (e.target.checked ? [...x, pk.id] : x.filter((y) => y !== pk.id)))}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">
                        {pk.name} {!pk.required && <span className="text-muted">· {t.optional}</span>} {pk.installed && <span className="text-sage">· {t.already}</span>}
                      </div>
                      <div className="text-muted">{pk.purpose}</div>
                      <div className="mt-1 text-xs text-muted">{pk.licenses.join(" · ")}</div>
                    </div>
                    <div className="whitespace-nowrap tabular-nums">{mb(pk.bytes / 1e6)}</div>
                  </li>
                ))}
              </ul>
            </div>
            {plan && (
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="rounded border border-line p-3"><div className="label">{t.download}</div><div className="text-xl tabular-nums" data-testid="download-size">{mb(plan.downloadMb)}</div></div>
                <div className="rounded border border-line p-3"><div className="label">{t.disk}</div><div className="text-xl tabular-nums">{mb(plan.diskMb)}</div><div className="text-xs text-muted">free: {hw.diskFreeGb ?? "?"} GB</div></div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button className="btn btn-primary" onClick={install} disabled={busy || !hw.supported} data-testid="setup-install">
                {st.lastError ? t.resume : t.install}
              </button>
              <span className="text-xs text-muted">{t.resumeNote}</span>
            </div>
          </div>
        )}

        {st.installing && (
          <div className="mt-6 space-y-3" aria-live="polite">
            <div className="text-sm text-muted">{p ? `Step ${p.step} of ${p.steps}` : t.installing}</div>
            <div className="font-medium" data-testid="setup-detail">{p?.detail ?? t.installing}</div>
            <div className="h-3 overflow-hidden rounded bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
              <div className="h-full bg-clay transition-all" style={{ width: `${pct ?? 5}%` }} />
            </div>
            {p?.totalBytes ? <div className="text-sm tabular-nums text-muted">{mb((p.bytes ?? 0) / 1e6)} / {mb(p.totalBytes / 1e6)}</div> : null}
            <button className="btn btn-ghost btn-sm" onClick={() => void d.aiCancel()}>{t.cancel}</button>
          </div>
        )}

        {st.lastError && !st.installing && (
          <div className="mt-6 rounded border border-danger/40 bg-danger/5 p-3 text-sm text-danger" role="alert">
            <b>{t.failed}:</b> {st.lastError}
          </div>
        )}
        {err && <div className="mt-3 text-sm text-danger" role="alert">{err}</div>}

        {st.installed && (
          <div className="mt-6 space-y-3">
            <div className={`text-lg ${ready ? "text-sage" : ""}`} data-testid="engine-state">
              {ready ? t.done : `${t.engine}: ${st.engine}`}
            </div>
            <div className="flex flex-wrap gap-2">
              {ready && <a className="btn btn-primary" href={`/${locale}/projects`} data-testid="setup-open">{t.open}</a>}
              {!ready && st.engine !== "starting" && <button className="btn btn-primary" onClick={() => void d.aiStart()}>{t.engine}: start</button>}
              <button className="btn btn-ghost" onClick={() => void d.aiVerify().then(() => refresh())}>{t.verify}</button>
              <button className="btn btn-ghost" onClick={() => void d.aiRepair()}>{t.repair}</button>
            </div>
            {st.checked && !st.checked.ok && <ul className="list-disc ps-5 text-sm text-danger">{st.checked.problems.slice(0, 8).map((x) => <li key={x}>{x}</li>)}</ul>}
          </div>
        )}
      </section>

      <aside className="space-y-4">
        <section className="panel p-5 text-sm">
          <h2 className="mb-3 text-lg">{t.hw}</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted">OS</dt><dd>{hw.os} {hw.arch} ({hw.osRelease})</dd>
            <dt className="text-muted">CPU</dt><dd>{hw.cpu} · {hw.cores} threads</dd>
            <dt className="text-muted">RAM</dt><dd>{hw.ramGb} GB ({hw.freeRamGb} GB free)</dd>
            <dt className="text-muted">GPU</dt><dd>{hw.gpus.length ? hw.gpus.map((g) => `${g.name}${g.vramGb ? ` · ${g.vramGb} GB` : ""}`).join(", ") : "none detected"}</dd>
            <dt className="text-muted">Disk</dt><dd>{hw.diskFreeGb ?? "?"} GB free</dd>
            <dt className="text-muted">Acceleration</dt><dd>{hw.cuda ? "NVIDIA CUDA available" : "CPU only"}</dd>
          </dl>
        </section>
        {hw.limits.length > 0 && (
          <section className="panel p-5 text-sm">
            <h2 className="mb-2 text-lg">{t.limits}</h2>
            <ul className="list-disc space-y-1 ps-5 text-muted">{hw.limits.map((l) => <li key={l}>{l}</li>)}</ul>
          </section>
        )}
        <details className="panel p-5 text-xs">
          <summary className="cursor-pointer text-sm">{t.logs}</summary>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all" data-testid="setup-logs">{st.logs.slice(-60).join("\n")}</pre>
        </details>
      </aside>
    </div>
  );
}
