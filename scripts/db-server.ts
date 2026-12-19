/**
 * Zero-install local PostgreSQL: PGlite (Postgres compiled to WASM)
 * exposed over the Postgres wire protocol so the web app, the worker and
 * psql can all connect with a normal DATABASE_URL. Works on Windows,
 * macOS and Linux with no Docker. Data persists in ./.data/pglite.
 */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const port = Number(process.env.PGLITE_PORT || 54329);
mkdirSync("./.data", { recursive: true });
const db = await PGlite.create("./.data/pglite");
const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 32 });
await server.start();
writeFileSync("./.data/db.pid", String(process.pid)); // lets the next `pnpm dev` stop a server left running
console.log(`[db] PGlite listening on postgres://postgres:postgres@127.0.0.1:${port}/postgres`);

const shutdown = async () => {
  rmSync("./.data/db.pid", { force: true });
  await server.stop();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
