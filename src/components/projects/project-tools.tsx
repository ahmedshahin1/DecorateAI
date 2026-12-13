"use client";
/** Per-project actions (rename, duplicate, export backup) and project import. */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { saveExport } from "@/lib/desktop";

const T = {
  en: { rename: "Rename", duplicate: "Duplicate", export: "Export backup", import: "Import project backup", newName: "New project name", importing: "Importing…", saved: "Saved", bad: "Could not import" },
  ar: { rename: "إعادة تسمية", duplicate: "نسخ", export: "تصدير نسخة احتياطية", import: "استيراد نسخة احتياطية لمشروع", newName: "اسم المشروع الجديد", importing: "جارٍ الاستيراد…", saved: "تم الحفظ", bad: "تعذر الاستيراد" },
};

async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`);
  return j as { projectId?: string; firstRoomId?: string | null };
}

export function ProjectTools({ projectId, name, locale }: { projectId: string; name: string; locale: "en" | "ar" }) {
  const t = T[locale];
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await f();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs" data-testid="project-tools">
      <button className="btn btn-ghost btn-sm" disabled={busy} data-testid="project-rename" onClick={() => {
        const n = window.prompt(t.newName, name);
        if (n && n.trim() && n.trim() !== name) void run(async () => { await post(`/api/projects/${projectId}`, { action: "rename", name: n.trim() }); router.refresh(); });
      }}>{t.rename}</button>
      <button className="btn btn-ghost btn-sm" disabled={busy} data-testid="project-duplicate" onClick={() => void run(async () => { await post(`/api/projects/${projectId}`, { action: "duplicate" }); router.refresh(); })}>{t.duplicate}</button>
      <button className="btn btn-ghost btn-sm" disabled={busy} data-testid="project-export" onClick={() => void run(async () => {
        const f = await saveExport(`/api/projects/${projectId}`, `${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "project"}.decorate.json`);
        if (f) setMsg(`${t.saved}: ${f}`);
      })}>{t.export}</button>
      {msg && <span className="text-muted" role="status">{msg}</span>}
    </div>
  );
}

export function ProjectImport({ locale }: { locale: "en" | "ar" }) {
  const t = T[locale];
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <label className="btn btn-ghost btn-sm cursor-pointer" data-testid="project-import">
      {msg ?? t.import}
      <input type="file" accept=".json,application/json" className="sr-only" data-testid="project-import-input" onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        setMsg(t.importing);
        try {
          const r = await post("/api/projects/import", await f.text());
          setMsg(null);
          if (r.firstRoomId) router.push(`/${locale}/rooms/${r.firstRoomId}`);
          else router.refresh();
        } catch (err) {
          setMsg(`${t.bad}: ${(err as Error).message}`);
        }
      }} />
    </label>
  );
}

/** Submit button that asks before a destructive action (deleting a project removes its rooms, versions and photos). */
export function ConfirmSubmit({ label, question, testId }: { label: string; question: string; testId?: string }) {
  return (
    <button className="text-xs text-muted hover:text-danger" data-testid={testId} onClick={(e) => { if (!window.confirm(question)) e.preventDefault(); }}>
      {label}
    </button>
  );
}
