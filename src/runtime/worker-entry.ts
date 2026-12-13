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
import type { Render3dBackend } from "@/server/render3d/engine";

type FromParent = { t: "stop" } | { t: "render-result"; id: number; ok: boolean; value?: unknown; error?: string };

const log = (m: string) => process.stdout.write(`${m}\n`);

if (!process.send) {
  log("worker-entry must be started by the app (no IPC channel)");
  process.exit(2);
}

// 3-D render backend: forwarded to the main process (the offscreen Chromium window lives there).
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const backend: Render3dBackend = {
  render: (spec, files, assets) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      process.send!({ t: "render", id, spec, files, assets }, undefined, undefined, (err) => {
        if (err) (pending.delete(id), reject(err));
      });
    }),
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
    if (m.ok) p.resolve(m.value);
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
