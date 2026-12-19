/**
 * Local AI engine managed by the web server itself when the app runs from source (`pnpm dev`) — the same
 * AiRuntime the desktop app uses (verified downloads, health checks, crash restarts), so the in-app Settings and
 * Setup pages can install, start, stop and repair the engine without a terminal. Not used by the desktop app (its
 * main process owns the engine and the pages talk to it over IPC) or by a hosted website.
 *
 * The engine listens on LOCAL_AI_URL's loopback port, where the worker process already looks for it.
 */
import { resolve } from "node:path";
import { env } from "@/config/env";
import { AiRuntime, detectHardware } from "@/runtime/ai-runtime";

type G = { __decorateEngine?: AiRuntime; __decorateEngineBoot?: boolean };
const g = globalThis as G;

const loopbackPort = (): number | null => {
  try {
    const u = new URL(env().LOCAL_AI_URL);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return null;
    return Number(u.port || 80);
  } catch {
    return null;
  }
};

/** Whether this server manages the engine (source checkout on this computer; off with LOCAL_AI_MANAGED=0). */
export function engineManaged(): boolean {
  if (process.env.DECORATE_DESKTOP === "1") return false;
  if (process.env.LOCAL_AI_MANAGED === "0") return false;
  if (process.env.NODE_ENV !== "development" && process.env.LOCAL_AI_MANAGED !== "1") return false;
  return loopbackPort() !== null;
}

export const engineDataDir = () => resolve(process.env.LOCAL_AI_DATA_DIR || ".data");

export function managedEngine(): AiRuntime | null {
  if (!engineManaged()) return null;
  if (!g.__decorateEngine) {
    const dataDir = engineDataDir();
    const rt = new AiRuntime({ dataDir, appDir: process.cwd(), modelsDir: process.env.LOCAL_AI_MODELS_DIR || undefined, log: (l) => console.log(l) });
    rt.port = loopbackPort()!;
    g.__decorateEngine = rt;
  }
  return g.__decorateEngine;
}

/** Starts the engine once per server process if it is installed and nothing answers on its port yet. */
export async function bootManagedEngine(): Promise<void> {
  const rt = managedEngine();
  if (!rt || g.__decorateEngineBoot) return;
  g.__decorateEngineBoot = true;
  if ((await rt.health())?.ok) return; // an engine started some other way (pnpm ai:local) already answers
  if (!rt.installed()) return;
  await rt.completeInstalledPacks().catch((e: Error) => console.log(`[ai] could not add the new model files yet: ${e.message}`));
  await rt.start().catch((e: Error) => console.log(`[ai] start failed: ${e.message}`));
}

export function engineStatusFull() {
  const rt = managedEngine();
  if (!rt) return null;
  return { ...rt.status(), hardware: detectHardware(engineDataDir()) };
}
