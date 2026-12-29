/**
 * Self-contained runtime used by the DESKTOP app (Electron) and the WEBSITE
 * container (Hugging Face Space / any Docker host). Starts, in one process tree:
 *
 *   1. embedded PostgreSQL (PGlite) on a free localhost port
 *   2. migrations + seed
 *   3. real catalog import on first run (Shaheen Farouk Designs store API)
 *   4. the generation worker (desktop: its own Node child process, supervised; website: in this process)
 *   5. the local AI image engine (Python) when it is installed
 *   6. the Next.js production server (standalone build) as a child process
 *
 * Bundled to dist/runtime.cjs by esbuild (scripts/build-runtime.mjs).
 * Native/WASM packages (PGlite, sharp, pg) stay external and ship in node_modules.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { dirname, join } from "node:path";
import { AiRuntime, detectHardware } from "./ai-runtime";

export type RuntimeOptions = {
  /** Writable folder for the database, photos, renders, secrets, AI engine. */
  dataDir: string;
  /** Folder containing web/ (Next standalone), supabase/, local-ai/. */
  appDir: string;
  /** Port for the website. 0 = pick a free one. */
  webPort?: number;
  /** Bind address for the website ("127.0.0.1" desktop, "0.0.0.0" container). */
  webHost?: string;
  /** Executable used to run Node scripts (Electron: process.execPath + ELECTRON_RUN_AS_NODE). */
  nodeExec?: string;
  log?: (line: string) => void;
  /** Start the local AI engine when it is installed (desktop). The container sets LOCAL_AI_URL to its own engine. */
  startEngine?: boolean;
};

export type RuntimeHandle = {
  url: string;
  stop: () => Promise<void>;
  /** Local AI engine manager (setup wizard, start/stop/repair). */
  ai: AiRuntime;
  hardware: (gpuHint?: { name: string; vendor: string }[]) => ReturnType<typeof detectHardware>;
  startupMs?: number;
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

const waitPort = (port: number, host = "127.0.0.1", ms = 120_000) =>
  new Promise<void>((resolve, reject) => {
    const start = Date.now();
    const tryOnce = () => {
      const s = connect(port, host);
      s.on("connect", () => (s.end(), resolve()));
      s.on("error", () => (Date.now() - start > ms ? reject(new Error(`port ${port} did not open`)) : setTimeout(tryOnce, 400)));
    };
    tryOnce();
  });

/** Secret generated once per installation and kept in the data folder. */
function installSecret(dataDir: string): string {
  const f = join(dataDir, "auth-secret.txt");
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  const s = randomBytes(32).toString("hex");
  writeFileSync(f, s, { mode: 0o600 });
  return s;
}

export async function startRuntime(opts: RuntimeOptions): Promise<RuntimeHandle> {
  const log = opts.log ?? ((l: string) => console.log(l));
  mkdirSync(opts.dataDir, { recursive: true });
  const children: ChildProcess[] = [];

  // 1) Database
  const { PGlite } = await import("@electric-sql/pglite");
  const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
  const dbPort = await freePort();
  const db = await PGlite.create(join(opts.dataDir, "pglite"));
  const dbServer = new PGLiteSocketServer({ db, port: dbPort, host: "127.0.0.1", maxConnections: 32 });
  await dbServer.start();
  log(`[runtime] database ready on port ${dbPort}`);

  // Local AI engine: managed by the app (installed by the in-app setup wizard), on a free loopback port.
  const ai = new AiRuntime({ dataDir: opts.dataDir, appDir: opts.appDir, modelsDir: process.env.LOCAL_AI_MODELS_DIR || join(opts.dataDir, "models"), log });
  ai.port = await freePort();

  // Environment shared by this process (worker) and the web server child.
  const env: Record<string, string> = {
    DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres`,
    STORAGE_DIR: join(opts.dataDir, "storage"),
    AUTH_SECRET: process.env.AUTH_SECRET || installSecret(opts.dataDir),
    LOCAL_AI_URL: process.env.LOCAL_AI_URL || `http://127.0.0.1:${ai.port}`,
    LOCAL_AI_MODELS_DIR: ai.modelsDir,
    // Hugging Face / transformers.js models are installed by the setup wizard (verified); never fetched behind its back.
    LOCAL_AI_OFFLINE: opts.startEngine ? "1" : process.env.LOCAL_AI_OFFLINE || "0",
    // Desktop prototype: the catalog is the merchant's approved CSV price list only (spec §7).
    CATALOG_SOURCE: process.env.CATALOG_SOURCE || "sfd_csv",
    DECORATE_DESKTOP: "1",
    DECORATE_VERSION: (() => {
      try {
        return String(JSON.parse(readFileSync(join(opts.appDir, "package.json"), "utf8")).version ?? "");
      } catch {
        return "";
      }
    })(),
    ...(existsSync(join(opts.appDir, "render3d", "renderer.js")) ? { RENDER3D_DIR: join(opts.appDir, "render3d") } : {}),
    CATALOG_REFS_DIR: join(opts.appDir, "catalog-data", "shaheen-farouk-designs", "refs"),
    VISION_DIR: join(opts.appDir, "vision"),
    NODE_ENV: "production",
  };
  Object.assign(process.env, env);

  // 2) Migrations + seed (same SQL files as development)
  const pg = (await import("pg")).default;
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  await client.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await client.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
  const migDir = join(opts.appDir, "supabase", "migrations");
  for (const f of readdirSync(migDir).filter((x) => x.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    await client.query("begin");
    await client.query(readFileSync(join(migDir, f), "utf8"));
    await client.query("insert into schema_migrations(name) values ($1)", [f]);
    await client.query("commit");
    log(`[runtime] applied ${f}`);
  }
  await client.query(readFileSync(join(opts.appDir, "supabase", "seed.sql"), "utf8"));
  // Desktop: the computer's first account is its owner (installs upgraded from 0.2.0 had no owner yet).
  await client.query("update profiles set is_platform_admin=true where id=(select id from profiles order by created_at limit 1) and not exists (select 1 from profiles where is_platform_admin)");
  // The catalog counts as loaded only when the approved price list was applied to the end: a window closed during the
  // first minute leaves products without prices, and those can never be offered.
  const catalogReady = !!(await client.query("select 1 from catalog_imports where source like 'price_list_csv:%' and status = 'completed' limit 1")).rowCount;
  await client.end();

  // 3) Real catalog on first run (in the background; the site works while it loads)
  if (!catalogReady) {
    log("[runtime] importing the real Shaheen Farouk Designs catalog (first run, ~1 minute)…");
    // The state is shared with the pages (catalog, 3-D Assets), which say "importing" and refresh instead of
    // showing an empty catalog.
    const { setSetting } = await import("@/server/services/app-settings");
    const mark = (state: string, error?: string) => setSetting("catalog_import", { state, at: new Date().toISOString(), error: error ?? null }).catch(() => {});
    await mark("running");
    // A failed import (no internet yet, the store briefly unreachable) is retried in this session with growing
    // gaps; the pages keep saying "importing" meanwhile. Rows are upserted, so a retry never duplicates products.
    const delays = [20_000, 60_000, 180_000, 300_000, 600_000];
    const attempt = (n: number): Promise<void> =>
      import("@/server/services/catalog-import")
        .then(({ importWooCommerceCatalog }) =>
          importWooCommerceCatalog({ merchantSlug: "shaheen-farouk-designs", merchantName: "Shaheen Farouk Designs", baseUrl: "https://shaheenfaroukdesigns.com", market: "EG", log: (m) => log(`[import] ${m}`) }),
        )
        .then(() => applyBundledPriceLists(opts.appDir, log))
        .then(() => mark("done"))
        .catch(async (e) => {
          const msg = (e as Error).message;
          if (n < delays.length) {
            const wait = delays[n] ?? 600_000;
            log(`[import] attempt ${n + 1} failed: ${msg} — retrying in ${wait / 1000} s`);
            await new Promise((r) => setTimeout(r, wait).unref?.());
            return attempt(n + 1);
          }
          log(`[import] failed: ${msg} — it will retry on next start`);
          await mark("failed", msg);
        });
    void attempt(0);
  }

  // Website/container: the default AI photo needs no models. Vision models are fetched only when the operator allows it
  // (LOCAL_AI_ALLOW_MODEL_DOWNLOADS=1, advanced modes). Desktop: the optional setup wizard installs them (verified).
  if (!opts.startEngine && process.env.LOCAL_AI_ALLOW_MODEL_DOWNLOADS === "1") {
    import("@/server/ai/cutout").then(({ prefetchCutoutModel }) => prefetchCutoutModel(log)).catch(() => {});
    import("@/server/ai/vision-models").then(({ prefetchVisionModels }) => prefetchVisionModels(log)).catch(() => {});
  }

  // 4) Worker. Desktop: a separate Node process (worker-entry.cjs), so native AI/image libraries and their memory never
  //    share Electron's main process, and a crash ends only the worker (it is restarted; its job is failed with the reason).
  //    Website/development: in this process.
  const workerFile = join(__dirname, "worker-entry.cjs");
  const workerAsChild = !!opts.nodeExec && existsSync(workerFile);
  let worker: ChildProcess | null = null;
  let workerStopping = false;
  let workerRestarts = 0;
  const startWorkerChild = (): ChildProcess => {
    const w = spawn(opts.nodeExec!, [workerFile], {
      cwd: dirname(workerFile),
      env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    // Linux: the Electron binary (in Node mode) and libvips each bring glib, which prints harmless GObject warnings for
    // every image; keep the first few and a count so the log stays readable.
    let glibNoise = 0;
    const out = (d: Buffer) => {
      for (const l of String(d).split(/\r?\n/)) {
        if (!l.trim()) continue;
        if (/GLib-GObject-(CRITICAL|WARNING)/.test(l) && ++glibNoise > 3) {
          if (glibNoise % 1000 === 0) log(`[worker] (${glibNoise} GLib-GObject warnings so far — known Linux-only libvips/Electron glib overlap)`);
          continue;
        }
        log(`[worker] ${l}`);
      }
    };
    w.stdout?.on("data", out);
    w.stderr?.on("data", out);
    // 3-D renders: the worker asks, this process renders in the app's own Chromium (installed by main.cjs). Files and
    // the result go through the worker's temporary folder; the channel carries only small JSON messages.
    w.on("message", async (m: { t?: string; id?: number; spec?: unknown; dir?: string; entries?: { path: string; type: string; file: string }[]; assets?: { threeDir: string; rendererJs: string; page: string; origin: string } }) => {
      if (m?.t !== "render" || !m.dir || !Array.isArray(m.entries)) return;
      const reply = (r: Record<string, unknown>) => {
        if (w.connected) w.send({ t: "render-result", id: m.id, ...r });
      };
      const t0 = Date.now();
      try {
        const b = (globalThis as { __decorate3dBackend?: import("@/server/render3d/engine").Render3dBackend }).__decorate3dBackend;
        if (!b) throw new Error("the app's 3-D renderer is not available");
        const files = new Map(m.entries.map((e) => [e.path, { body: readFileSync(e.file), type: e.type }] as const));
        const value = await b.render(m.spec, files, m.assets!);
        const file = join(m.dir, "result.json");
        writeFileSync(file, JSON.stringify(value));
        reply({ ok: true, file });
        log(`[render3d] ${files.size} files rendered in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      } catch (e) {
        log(`[render3d] failed: ${(e as Error).message}`);
        reply({ ok: false, error: (e as Error).message });
      }
    });
    w.on("exit", (code, signal) => {
      if (worker === w) worker = null;
      if (workerStopping) return;
      const why = signal ? `signal ${signal}` : `exit code ${code}`;
      log(`[worker] process ended unexpectedly (${why})`);
      void releaseCrashedJobs(w.pid, `The background worker stopped unexpectedly (${why}) while working on this.`, log);
      if (++workerRestarts > 20) return log("[worker] not restarted: it failed too many times — see this log");
      setTimeout(() => {
        if (!workerStopping) worker = startWorkerChild();
      }, Math.min(30_000, 2000 * workerRestarts));
    });
    return w;
  };
  if (workerAsChild) worker = startWorkerChild();
  else import("@/server/jobs/worker").then(({ runWorker }) => runWorker({ log: (m) => log(`[worker] ${m}`) })).catch((e) => log(`[worker] stopped: ${(e as Error).message}`));

  // 5) Local AI engine (desktop): started in the background when installed; otherwise the app opens the setup wizard.
  // After an update, files an installed pack gained (verified) are fetched first; offline, the engine starts anyway.
  if (opts.startEngine && ai.installed())
    void ai
      .completeInstalledPacks()
      .catch((e) => log(`[ai] could not add the new model files yet: ${(e as Error).message}`))
      .finally(() => ai.start().catch((e) => log(`[ai] engine start failed: ${(e as Error).message}`)));

  // 6) Web server (Next.js standalone)
  const webPort = opts.webPort || (await freePort());
  const host = opts.webHost ?? "127.0.0.1";
  const webDir = join(opts.appDir, "web");
  // Desktop: through web-entry.cjs, which ends the server when the app's stdin pipe closes (app closed or crashed).
  const webEntry = join(__dirname, "web-entry.cjs");
  const webViaEntry = !!opts.nodeExec && existsSync(webEntry);
  const web = spawn(opts.nodeExec ?? process.execPath, webViaEntry ? [webEntry, join(webDir, "server.js")] : [join(webDir, "server.js")], {
    cwd: webDir,
    env: { ...process.env, ...env, PORT: String(webPort), HOSTNAME: host, ELECTRON_RUN_AS_NODE: "1" },
    stdio: [webViaEntry ? "pipe" : "ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  web.stdout?.on("data", (d) => log(`[web] ${String(d).trim()}`));
  web.stderr?.on("data", (d) => log(`[web] ${String(d).trim()}`));
  children.push(web);
  await waitPort(webPort);
  const url = `http://127.0.0.1:${webPort}`;
  log(`[runtime] ready at ${url}`);

  return {
    url,
    ai,
    hardware: (gpuHint) => detectHardware(opts.dataDir, gpuHint),
    stop: async () => {
      workerStopping = true;
      if (worker) {
        const w = worker;
        const exited = new Promise((r) => w.once("exit", r));
        if (w.connected) w.send({ t: "stop" });
        await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
        if (w.exitCode === null && w.signalCode === null) w.kill("SIGKILL");
      } else if (!workerAsChild) {
        const { stopWorker } = await import("@/server/jobs/worker");
        stopWorker();
      }
      ai.cancel();
      await ai.stop().catch(() => {});
      for (const c of children) if (!c.killed) c.kill();
      await new Promise((r) => setTimeout(r, 300));
      await dbServer.stop().catch(() => {});
      await db.close().catch(() => {});
      log("[runtime] stopped (engine, web server, worker, database)");
    },
  };
}

/**
 * The worker process ended while it held jobs: give each job back to the queue (next attempt starts at once), or fail
 * it with the reason when it has no attempts left — never leave it "processing" until its lease runs out.
 */
async function releaseCrashedJobs(pid: number | undefined, reason: string, log: (l: string) => void) {
  if (!pid) return;
  try {
    const { q } = await import("@/server/db");
    const rows = await q<{ id: string; attempts: number; max_attempts: number; room_id: string | null }>(
      `update generation_jobs set lease_expires_at = now() - interval '1 second', error = $2
        where status = 'PROCESSING' and locked_by like $1 returning id, attempts, max_attempts, room_id`,
      [`%:${pid}:%`, reason],
    );
    for (const r of rows) {
      if (r.attempts < r.max_attempts) {
        log(`[worker] job ${r.id} returned to the queue (attempt ${r.attempts} of ${r.max_attempts})`);
        continue;
      }
      await q(`update generation_jobs set status = 'FAILED', finished_at = now(), locked_by = null where id = $1`, [r.id]);
      const { releaseCredits } = await import("@/server/services/usage");
      await releaseCredits(r.id, "worker stopped").catch(() => {});
      if (r.room_id) {
        const { addMessage } = await import("@/server/services/conversations");
        await addMessage(r.room_id, "assistant", `Sorry — that generation failed (${reason}) Your credits for it were released. You can try again.`).catch(() => {});
      }
      log(`[worker] job ${r.id} failed: ${reason}`);
    }
  } catch (e) {
    log(`[worker] could not release its jobs: ${(e as Error).message}`);
  }
}

/** Applies the merchant's official price lists shipped with the app (e.g. EGP), after the store import. */
async function applyBundledPriceLists(appDir: string, log: (l: string) => void) {
  const file = join(appDir, "catalog-data", "shaheen-farouk-designs", "price-list-egp.csv");
  if (!existsSync(file)) return;
  const { q1 } = await import("@/server/db");
  const { analyzePriceList, applyPriceList } = await import("@/server/services/price-list-import");
  const org = await q1<{ id: string }>("select id from organizations where slug = 'shaheen-farouk-designs'");
  if (!org) return;
  const plan = await analyzePriceList({ merchantOrgId: org.id, csvText: readFileSync(file, "utf8"), currency: "EGP", merchantHost: "shaheenfaroukdesigns.com" });
  const res = await applyPriceList({ merchantOrgId: org.id, plan, startedBy: null, approveNew: true, market: "EG", fileName: "price-list-egp.csv" });
  log(`[import] EGP price list applied: ${res.written} prices (${plan.summary.skip} rows skipped, see merchant dashboard)`);
}
