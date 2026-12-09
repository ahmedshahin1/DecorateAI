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
};

export type RuntimeHandle = { url: string; stop: () => Promise<void> };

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

export function localAiPython(dataDir: string): string | null {
  const candidates = [process.env.LOCAL_AI_PYTHON, join(dataDir, "ai-venv", "Scripts", "python.exe"), join(dataDir, "ai-venv", "bin", "python")];
  return candidates.find((p): p is string => !!p && existsSync(p)) ?? null;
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

  // Environment shared by this process (worker) and the web server child.
  const env: Record<string, string> = {
    DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres`,
    STORAGE_DIR: join(opts.dataDir, "storage"),
    AUTH_SECRET: process.env.AUTH_SECRET || installSecret(opts.dataDir),
    LOCAL_AI_URL: process.env.LOCAL_AI_URL || "http://127.0.0.1:7861",
    LOCAL_AI_MODELS_DIR: process.env.LOCAL_AI_MODELS_DIR || join(opts.dataDir, "models"),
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
  const productCount = (await client.query<{ n: number }>("select count(*)::int as n from products")).rows[0]?.n ?? 0;
  await client.end();

  // 3) Real catalog on first run (in the background; the site works while it loads)
  if (productCount === 0) {
    log("[runtime] importing the real Shaheen Farouk Designs catalog (first run, ~1 minute)…");
    import("@/server/services/catalog-import")
      .then(({ importWooCommerceCatalog }) =>
        importWooCommerceCatalog({ merchantSlug: "shaheen-farouk-designs", merchantName: "Shaheen Farouk Designs", baseUrl: "https://shaheenfaroukdesigns.com", market: "EG", log: (m) => log(`[import] ${m}`) }),
      )
      .then(() => applyBundledPriceLists(opts.appDir, log))
      .catch((e) => log(`[import] failed: ${(e as Error).message} — it will retry on next start`));
  }

  // Real-product renders need the cut-out model (~224 MB, once); fetch it in the background.
  import("@/server/ai/cutout").then(({ prefetchCutoutModel }) => prefetchCutoutModel(log)).catch(() => {});
  // Product placement models (detector, segmenter, room depth; ~600 MB, once), downloaded one at a time.
  import("@/server/ai/vision-models").then(({ prefetchVisionModels }) => prefetchVisionModels(log)).catch(() => {});

  // 4) Worker (same process)
  import("@/server/jobs/worker").then(({ runWorker }) => runWorker({ log: (m) => log(`[worker] ${m}`) })).catch((e) => log(`[worker] stopped: ${(e as Error).message}`));

  // 5) Local AI engine, if installed (desktop: "Install free AI engine" menu; container: baked in)
  const py = localAiPython(opts.dataDir);
  if (py) {
    const p = spawn(py, [join(opts.appDir, "local-ai", "server.py")], { env: { ...process.env, ...env, HF_HUB_OFFLINE: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    p.stdout?.on("data", (d) => log(`[local-ai] ${String(d).trim()}`));
    p.stderr?.on("data", (d) => log(`[local-ai] ${String(d).trim()}`));
    children.push(p);
    log("[runtime] local AI engine starting (first load ~1 minute)");
  }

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
    stop: async () => {
      for (const c of children) if (!c.killed) c.kill();
      await dbServer.stop().catch(() => {});
      await db.close().catch(() => {});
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
