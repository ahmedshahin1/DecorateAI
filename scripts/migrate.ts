/**
 * Applies supabase/migrations/*.sql in order (tracked in schema_migrations)
 * and then supabase/seed.sql. `--reset` drops everything first (dev only).
 */
import pg from "pg";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const url = process.env.DATABASE_URL || "postgres://postgres:postgres@127.0.0.1:54329/postgres";
const client = new pg.Client({ connectionString: url });
await client.connect();

if (process.argv.includes("--reset")) {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to reset in production");
  await client.query("drop schema public cascade; create schema public;");
  console.log("[migrate] schema reset");
}

await client.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
const done = new Set((await client.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
const dir = "supabase/migrations";
for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  if (done.has(f)) continue;
  const sql = readFileSync(join(dir, f), "utf8");
  await client.query("begin");
  try {
    await client.query(sql);
    await client.query("insert into schema_migrations(name) values ($1)", [f]);
    await client.query("commit");
    console.log(`[migrate] applied ${f}`);
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
}
await client.query(readFileSync("supabase/seed.sql", "utf8"));
console.log("[migrate] seed applied");
await client.end();
