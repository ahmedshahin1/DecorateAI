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

const procs = [];
const run = (name, cmd) => {
  const p = spawn(cmd, { shell: true, stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const tag = (d) => d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
  p.stdout.on("data", tag);
  p.stderr.on("data", tag);
  p.on("exit", (code) => {
    console.log(`[${name}] exited (${code})`);
    if (name !== "import") shutdown(code ?? 1);
  });
  procs.push(p);
  return p;
};
const shutdown = (code = 0) => {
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
}

run("web", "pnpm dev:web");
run("worker", "pnpm worker:dev");
