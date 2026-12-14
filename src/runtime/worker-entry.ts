/**
 * Desktop app: the generation worker in its own Node process (started by start.ts with the app's environment).
 *
 * Why a separate process: the worker loads native image/AI libraries (sharp/libvips, onnxruntime, transformers.js)
 * and can hold several GB while it measures a room. Inside Electron's main process those libraries can clash with
 * Electron's own (on Linux both bring glib, which crashed the app), and a crash or memory spike would take the
 * window down with it. Here a failure ends only this process; the app records it and starts a new worker.
 *
 * 3-D renders still use the app's own Chromium: requests go to the main process over this process's IPC channel.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Render3dBackend } from "@/server/render3d/engine";

type FromParent = { t: "stop" } | { t: "render-result"; id: number; ok: boolean; file?: string; error?: string };

const log = (m: string) => process.stdout.write(`${m}\n`);

if (!process.send) {
  log("worker-entry must be started by the app (no IPC channel)");
  process.exit(2);
}

// 3-D render backend: forwarded to the main process (the offscreen Chromium window lives there). The scene files and
// the rendered images are several MB, so they go through a temporary folder; the IPC channel carries only small JSON
// messages (large IPC messages are unreliable on Windows named pipes).
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const RENDER_TIMEOUT_MS = 10 * 60_000;
const backend: Render3dBackend = {
  render: async (spec, files, assets) => {
    const id = nextId++;
    const dir = await mkdtemp(join(tmpdir(), "decorate-render-"));
    try {
      const entries: { path: string; type: string; file: string }[] = [];
      let i = 0;
      for (const [path, f] of files) {
        const file = join(dir, `${i++}.bin`);
        await writeFile(file, f.body);
        entries.push({ path, type: f.type, file });
      }
      const resultFile = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => (pending.delete(id), reject(new Error("3-D render timed out (10 min)"))), RENDER_TIMEOUT_MS);
        pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v as string)), reject: (e) => (clearTimeout(timer), reject(e)) });
        process.send!({ t: "render", id, spec, assets, dir, entries }, undefined, undefined, (err) => {
          if (err) pending.get(id)?.reject(err), pending.delete(id);
        });
      });
      return JSON.parse(await readFile(resultFile, "utf8"));
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  },
};
(globalThis as { __decorate3dBackend?: Render3dBackend }).__decorate3dBackend = backend;

let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  const { stopWorker } = await import("@/server/jobs/worker");
  stopWorker();
  // Give a job that is writing its result a moment; the app waits at most a few seconds before it ends this process.
  setTimeout(() => process.exit(code), 1500).unref();
}

process.on("message", (m: FromParent) => {
  if (m?.t === "stop") void stop(0);
  else if (m?.t === "render-result") {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.file);
    else p.reject(new Error(m.error || "3-D render failed"));
  }
});
// The app went away (closed or crashed): never keep running on our own.
process.on("disconnect", () => process.exit(0));

import("@/server/jobs/worker")
  .then(({ runWorker }) => runWorker({ log }))
  .then(() => process.exit(0))
  .catch((e) => {
    log(`stopped: ${(e as Error).message}`);
    process.exit(1);
  });
