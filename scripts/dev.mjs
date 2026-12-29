/**
 * One command for the whole local prototype (Windows / macOS / Linux):
 *   pnpm dev
 * 1. starts the embedded Postgres (PGlite) on 127.0.0.1:54329 (or the next free port)
 * 2. applies migrations + seed
 * 3. imports the real merchant catalog on first run
 * 4. starts the Next.js web app (http://localhost:3000) and the generation worker
 */
import { spawn, spawnSync } from "node:child_process";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { existsSync, readFileSync, rmSync } from "node:fs";

const procs = [];
let restarts = 0;
let stoppingAll = false;
const run = (name, cmd) => {
  const p = spawn(cmd, { shell: true, stdio: ["ignore", "pipe", "pipe"], env: process.env, detached: process.platform !== "win32" });
  const tag = (d) => d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
  p.stdout.on("data", tag);
  p.stderr.on("data", tag);
  p.on("exit", (code) => {
    console.log(`[${name}] exited (${code})`);
    if (stoppingAll || name === "import") return;
    // A crashed worker (e.g. out of memory) is restarted: its job lease expires and the job is retried.
    if (name === "worker" && restarts < 5) {
      restarts++;
      console.log(`[worker] restarting in 3 s (${restarts}/5)`);
      setTimeout(() => run(name, cmd), 3000);
      return;
    }
    shutdown(code ?? 1);
  });
  procs.push(p);
  return p;
};
// On Windows, kill() stops only the shell, leaving the real process (e.g. the database) running and holding its
// port after the window is closed. taskkill /T stops the whole process tree.
const killTree = (pid) => {
  if (process.platform === "win32") spawnSync(`taskkill /pid ${pid} /T /F`, { shell: true, stdio: "ignore" });
  else {
    try {
      process.kill(-pid); // the whole process group: web server, worker and database, not only the shell
    } catch {
      /* already gone */
    }
  }
};
const shutdown = (code = 0) => {
  stoppingAll = true;
  for (const p of procs) if (p.exitCode === null && p.pid) killTree(p.pid);
  process.exit(code);
};
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0)); // the terminal window was closed

const waitPort = (port) =>
  new Promise((resolve, reject) => {
    const start = Date.now();
    const tryOnce = () => {
      const s = connect(port, "127.0.0.1");
      s.on("connect", () => (s.end(), resolve()));
      s.on("error", () => (Date.now() - start > 60000 ? reject(new Error("db did not start")) : setTimeout(tryOnce, 500)));
    };
    tryOnce();
  });

const isFree = (port) =>
  new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });

const external = process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("127.0.0.1:54329");
if (!external) {
  // A database left running by an earlier `pnpm dev` of THIS folder (window closed without stopping it): stop it.
  const pidFile = join(".data", "db.pid");
  if (existsSync(pidFile)) {
    const old = Number(readFileSync(pidFile, "utf8").trim());
    // Only if that process is really a node database server (a PID can be reused by an unrelated program).
    const cmd =
      old > 0
        ? process.platform === "win32"
          ? spawnSync(`tasklist /FI "PID eq ${old}" /NH`, { shell: true, encoding: "utf8" }).stdout || ""
          : spawnSync("ps", ["-p", String(old), "-o", "command="], { encoding: "utf8" }).stdout || ""
        : "";
    if (process.platform === "win32" ? /node\.exe/i.test(cmd) : /db-server/.test(cmd)) {
      console.log(`[dev] stopping this folder's database left running by an earlier session (pid ${old})`);
      killTree(old);
      await new Promise((r) => setTimeout(r, 1500));
    }
    rmSync(pidFile, { force: true });
  }
  // Port taken by something else (often another copy of this project): never connect to that database — use the
  // next free port so each folder keeps its own data.
  let port = 54329;
  while (!(await isFree(port)) && port < 54339) port++;
  if (!(await isFree(port))) {
    console.error("[dev] ports 54329-54339 are all in use. Close other copies of Decorate AI (or restart the PC) and run pnpm dev again.");
    process.exit(1);
  }
  if (port !== 54329) console.log(`[dev] port 54329 is used by another program (probably another copy of this project); using ${port} for this folder's database`);
  process.env.PGLITE_PORT = String(port);
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  run("db", "pnpm db:start");
  await waitPort(port);
}
const mig = spawnSync("pnpm db:migrate", { shell: true, stdio: "inherit", env: process.env });
if (mig.status !== 0) shutdown(1);

// Products with a price from the approved price list; 0 until that list was applied to the end. The database may still
// be busy closing the migration's connection, so the question is asked again before giving up; an unanswered question
// never counts as "all there".
const ask = `const pg=require('pg');const c=new pg.Client({connectionString:process.env.DATABASE_URL||'postgres://postgres:postgres@127.0.0.1:54329/postgres'});c.connect().then(()=>c.query(\"select count(*)::int n from csv_price_ranges where exists (select 1 from catalog_imports where source like 'price_list_csv:%' and status='completed')\")).then(r=>{console.log('offered='+r.rows[0].n);return c.end()})`;
const offeredProducts = async () => {
  let why = "";
  for (let k = 0; k < 10; k++) {
    const r = spawnSync(process.execPath, ["-e", ask], { encoding: "utf8", env: process.env });
    const n = /offered=(\d+)/.exec(r.stdout || "")?.[1];
    if (n !== undefined) return Number(n);
    why = (r.stderr || "").trim().split("\n").find((l) => /error/i.test(l)) ?? `exit ${r.status}`;
    await new Promise((done) => setTimeout(done, 1000));
  }
  console.error(`[dev] the database does not answer: ${why}`);
  return shutdown(1);
};
for (let k = 0; k < 2 && (await offeredProducts()) === 0; k++) {
  console.log(k ? "[dev] the catalog did not load completely; trying once more…" : "[dev] first run: importing the real Shaheen Farouk Designs catalog (about a minute)…");
  spawnSync("pnpm catalog:import:sfd", { shell: true, stdio: "inherit", env: process.env });
  spawnSync("pnpm catalog:import:sfd-egp", { shell: true, stdio: "inherit", env: process.env });
}
const offered = await offeredProducts();
if (offered) console.log(`[dev] catalog ready: ${offered} products with a price from the approved price list`);
else console.error("[dev] THE CATALOG IS EMPTY: the shop's website could not be read. Check the internet connection, close this window and start again. Designs cannot contain products until then.");

// Like the desktop app: the first account on this computer is its owner (Settings, local AI engine, 3-D Assets).
spawnSync(`node -e "const pg=require('pg');const c=new pg.Client({connectionString:process.env.DATABASE_URL||'postgres://postgres:postgres@127.0.0.1:54329/postgres'});c.connect().then(()=>c.query('update profiles set is_platform_admin=true where id=(select id from profiles order by created_at limit 1) and not exists (select 1 from profiles where is_platform_admin)')).then(()=>c.end())"`, { shell: true, stdio: "inherit", env: process.env });

run("web", "pnpm dev:web");
run("worker", "pnpm worker:dev");

// Free local image engine: start it if `pnpm ai:setup` was done (or LOCAL_AI_PYTHON is set).
import("node:fs").then(({ existsSync }) => {
  const py = process.env.LOCAL_AI_PYTHON || [".data/ai-venv/Scripts/python.exe", ".data/ai-venv/bin/python"].find((p) => existsSync(p));
  // The web app manages its own engine (Settings → Local AI engine, installed by the in-app setup); this older
  // `pnpm ai:setup` engine is started only when that one is not installed.
  if (py && !existsSync(join(process.env.LOCAL_AI_DATA_DIR || ".data", "ai-runtime/state.json"))) {
    const p = spawn(`"${py}" local-ai/server.py`, { shell: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HF_HUB_OFFLINE: "1" } });
    const tag = (d) => d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[local-ai] ${l}`));
    p.stdout.on("data", tag);
    p.stderr.on("data", tag);
    procs.push(p);
    console.log("[dev] local image engine starting on http://127.0.0.1:7861 (first load takes ~1 minute)");
  } else {
    console.log("[dev] local AI engine: set it up once in the app (Settings → Local AI engine → Open setup); it then starts with the app");
  }
});
