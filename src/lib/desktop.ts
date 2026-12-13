/** Types of the desktop bridge (desktop/preload.cjs). Absent in a normal browser. */
export type AiProgress = { stage: string; step: number; steps: number; detail: string; bytes?: number; totalBytes?: number };
export type Hardware = {
  os: string; osRelease: string; arch: string; cpu: string; cores: number; ramGb: number; freeRamGb: number; diskFreeGb: number | null;
  gpus: { name: string; vramGb: number | null; vendor: string }[]; cuda: boolean;
  recommended: { torch: "cpu" | "cu124"; quality: string; note: string }; supported: boolean; limits: string[];
};
export type AiStatus = {
  installed: boolean; installing: boolean; progress: AiProgress | null; engine: "not_installed" | "stopped" | "starting" | "running" | "crashed" | "stopping";
  port: number; url: string | null; pid: number | null; lastError: string | null; startedAt: number | null;
  python: { version: string } | null; packages: { lock: string; torch: string; installedAt: string } | null;
  packs: { id: string; name: string; required: boolean; purpose: string; bytes: number; files: number; installed: { installedAt: string } | null; licenses: string[] }[];
  checked: { at: string; ok: boolean; problems: string[] } | null; logs: string[]; hardware: Hardware;
};
export type Plan = { items: { id: string; label: string; mb: number; installed: boolean }[]; downloadMb: number; diskMb: number };
export type DesktopApi = {
  isDesktop: true;
  info: () => Promise<{ version: string; dataDir: string; logFile: string; startupMs: number | null; platform: string; arch: string; electron: string; packaged: boolean }>;
  aiStatus: () => Promise<AiStatus>;
  aiPlan: (torch: string, packs: string[]) => Promise<Plan>;
  aiInstall: (torch: string, packs: string[]) => Promise<{ started: boolean }>;
  aiCancel: () => Promise<unknown>;
  aiVerify: () => Promise<{ ok: boolean; problems: string[] }>;
  aiRepair: () => Promise<unknown>;
  aiStart: () => Promise<AiStatus>;
  aiStop: () => Promise<AiStatus>;
  aiRestart: () => Promise<AiStatus>;
  metrics: () => Promise<{ app: { type: string; pid: number; cpu: number; memMb: number }[]; engine: { ok: boolean; device?: string; rssMb?: number; cpu?: number } | null; uptimeS: number }>;
  saveExport: (path: string, suggestedName: string) => Promise<{ saved: boolean; file?: string }>;
  savePdf: (path: string, suggestedName: string) => Promise<{ saved: boolean; file?: string }>;
  saveBytes: (data: ArrayBuffer, suggestedName: string) => Promise<{ saved: boolean; file?: string }>;
  openDataFolder: () => Promise<unknown>;
  openLogFile: () => Promise<unknown>;
};
export const desktop = (): DesktopApi | null => (typeof window !== "undefined" ? ((window as unknown as { decorateDesktop?: DesktopApi }).decorateDesktop ?? null) : null);
export const mb = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} GB` : `${Math.round(n)} MB`);

/** Saves an export: native dialog in the desktop app, a normal download in a browser. */
export async function saveExport(path: string, name: string): Promise<string | null> {
  const d = desktop();
  if (d) {
    const r = await d.saveExport(path, name);
    return r.saved ? (r.file ?? name) : null;
  }
  const a = document.createElement("a");
  a.href = path;
  a.download = name;
  a.click();
  return name;
}

/** Saves a printable page as PDF in the desktop app; in a browser, opens it for printing (Save as PDF). */
export async function savePdf(path: string, name: string): Promise<string | null> {
  const d = desktop();
  if (d) {
    const r = await d.savePdf(path, name);
    return r.saved ? (r.file ?? name) : null;
  }
  const w = window.open(path, "_blank", "noopener");
  if (!w) window.location.href = path;
  return name;
}

/** Saves bytes made in the page (e.g. a GLB of the 3-D layout): native dialog in the desktop app, a download in a browser. */
export async function saveBytes(data: ArrayBuffer, name: string, type: string): Promise<string | null> {
  const d = desktop();
  if (d) {
    const r = await d.saveBytes(data, name);
    return r.saved ? (r.file ?? name) : null;
  }
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}
