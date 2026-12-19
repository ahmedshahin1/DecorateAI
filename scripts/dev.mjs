/**
 * One command for the whole local prototype (Windows / macOS / Linux):
 *   pnpm dev
 * 1. starts the embedded Postgres (PGlite) on 127.0.0.1:54329
 * 2. applies migrations + seed
 * 3. imports the real merchant catalog on first run
 * 4. starts the Next.js web app (http://localhost:3000) and the generation worker
 */
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:net";
import { join } from "node:path";

const procs = [];
let restarts = 0;
let stoppingAll = false;
const run = (name, cmd) => {
  const p = spawn(cmd, { shell: true, stdio: ["ignore", "pipe", "pipe"], env: process.env });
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
const shutdown = (code = 0) => {
  stoppingAll = true;
  for (const p of procs) if (!p.killed) p.kill();
  process.exit(code);
};
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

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

const external = process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("127.0.0.1:54329");
if (!external) {
  run("db", "pnpm db:start");
  await waitPort(54329);
}
const mig = spawnSync("pnpm db:migrate", { shell: true, stdio: "inherit", env: process.env });
if (mig.status !== 0) shutdown(1);

const check = spawnSync(`node -e "const pg=require('pg');const c=new pg.Client({connectionString:process.env.DATABASE_URL||'postgres://postgres:postgres@127.0.0.1:54329/postgres'});c.connect().then(()=>c.query('select count(*)::int n from products')).then(r=>{console.log(r.rows[0].n);return c.end()})"`, { shell: true, encoding: "utf8", env: process.env });
if ((check.stdout || "").trim() === "0") {
  console.log("[dev] first run: importing the real Shaheen Farouk Designs catalog (about a minute)…");
  spawnSync("pnpm catalog:import:sfd", { shell: true, stdio: "inherit", env: process.env });
  spawnSync("pnpm catalog:import:sfd-egp", { shell: true, stdio: "inherit", env: process.env });
}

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
