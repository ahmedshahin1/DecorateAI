"use client";
/**
 * Local AI engine controls for the Settings / Setup pages: the desktop app's IPC bridge, or — when the app runs from
 * source on this computer — the same actions through /api/system/engine (the web server manages the engine).
 */
import { useEffect, useState } from "react";
import { desktop, type AiStatus, type DesktopApi, type Plan } from "@/lib/desktop";

export type EngineApi = Omit<DesktopApi, "isDesktop"> & { isDesktop: boolean };

async function call<T>(body?: unknown): Promise<T> {
  const r = await fetch("/api/system/engine", body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`);
  return j as T;
}

const web: EngineApi = {
  isDesktop: false,
  info: async () => ({ version: "", dataDir: "", logFile: "", startupMs: null, platform: navigator.platform, arch: "", electron: "", packaged: false }),
  aiStatus: async () => (await call<{ status: AiStatus }>()).status,
  aiPlan: (torch, packs) => call<Plan>({ action: "plan", torch, packs }),
  aiInstall: (torch, packs) => call<{ started: boolean }>({ action: "install", torch, packs }),
  aiCancel: () => call({ action: "cancel" }),
  aiVerify: () => call<{ ok: boolean; problems: string[] }>({ action: "verify" }),
  aiRepair: () => call({ action: "repair" }),
  aiStart: () => call<AiStatus>({ action: "start" }),
  aiStop: () => call<AiStatus>({ action: "stop" }),
  aiRestart: () => call<AiStatus>({ action: "restart" }),
  metrics: async () => {
    const j = await call<{ health: { ok: boolean; device?: string; rssMb?: number; cpu?: number } | null }>();
    return { app: [], engine: j.health, uptimeS: 0 };
  },
  saveExport: async () => ({ saved: false }),
  savePdf: async () => ({ saved: false }),
  saveBytes: async () => ({ saved: false }),
  openDataFolder: async () => null,
  openLogFile: async () => null,
};

/** Probes once whether engine controls exist here; null = none (hosted website). */
export function useEngineApi(): EngineApi | null {
  const [api, setApi] = useState<EngineApi | null>(null);
  useEffect(() => {
    const d = desktop();
    if (d) {
      setApi(d);
      return;
    }
    call<{ managed: boolean }>()
      .then((j) => j.managed && setApi(web))
      .catch(() => {});
  }, []);
  return api;
}

/** One-shot actions from other pages (the workspace's render error). */
export async function engineAction(action: "start" | "restart" | "repair"): Promise<void> {
  const d = desktop();
  if (d) {
    await (action === "start" ? d.aiStart() : action === "restart" ? d.aiRestart() : d.aiRepair());
    return;
  }
  await call({ action });
}
