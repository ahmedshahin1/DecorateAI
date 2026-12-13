/**
 * Self-contained runtime used by the DESKTOP app (Electron) and the WEBSITE
 * container (Hugging Face Space / any Docker host). Starts, in one process tree:
 *
 *   1. embedded PostgreSQL (PGlite) on a free localhost port
 *   2. migrations + seed
 *   3. real catalog import on first run (Shaheen Farouk Designs store API)
 *   4. the generation worker (in this process)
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
import { join } from "node:path";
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
  const productCount = (await client.query<{ n: number }>("select count(*)::int as n from products")).rows[0]?.n ?? 0;
  await client.end();

  // 3) Real catalog on first run (in the background; the site works while it loads)
  if (productCount === 0) {
    log("[runtime] importing the real Shaheen Farouk Designs catalog (first run, ~1 minute)…");
    // The state is shared with the pages (catalog, 3-D Assets), which say "importing" and refresh instead of
    // showing an empty catalog.
    const { setSetting } = await import("@/server/services/app-settings");
    const mark = (state: string, error?: string) => setSetting("catalog_import", { state, at: new Date().toISOString(), error: error ?? null }).catch(() => {});
    await mark("running");
    import("@/server/services/catalog-import")
      .then(({ importWooCommerceCatalog }) =>
        importWooCommerceCatalog({ merchantSlug: "shaheen-farouk-designs", merchantName: "Shaheen Farouk Designs", baseUrl: "https://shaheenfaroukdesigns.com", market: "EG", log: (m) => log(`[import] ${m}`) }),
      )
      .then(() => applyBundledPriceLists(opts.appDir, log))
      .then(() => mark("done"))
      .catch((e) => {
        log(`[import] failed: ${(e as Error).message} — it will retry on next start`);
        return mark("failed", (e as Error).message);
      });
  }

  // Website/container: vision models are fetched on first use. Desktop: the setup wizard installs them (verified).
  if (!opts.startEngine) {
    import("@/server/ai/cutout").then(({ prefetchCutoutModel }) => prefetchCutoutModel(log)).catch(() => {});
    import("@/server/ai/vision-models").then(({ prefetchVisionModels }) => prefetchVisionModels(log)).catch(() => {});
  }

  // 4) Worker (same process)
  import("@/server/jobs/worker").then(({ runWorker }) => runWorker({ log: (m) => log(`[worker] ${m}`) })).catch((e) => log(`[worker] stopped: ${(e as Error).message}`));

  // 5) Local AI engine (desktop): started in the background when installed; otherwise the app opens the setup wizard.
  if (opts.startEngine && ai.installed()) ai.start().catch((e) => log(`[ai] engine start failed: ${(e as Error).message}`));

  // 6) Web server (Next.js standalone)
  const webPort = opts.webPort || (await freePort());
  const host = opts.webHost ?? "127.0.0.1";
  const webDir = join(opts.appDir, "web");
  const web = spawn(opts.nodeExec ?? process.execPath, [join(webDir, "server.js")], {
    cwd: webDir,
    env: { ...process.env, ...env, PORT: String(webPort), HOSTNAME: host, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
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
      const { stopWorker } = await import("@/server/jobs/worker");
      stopWorker();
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
