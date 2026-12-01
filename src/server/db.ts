/**
 * PostgreSQL access. One pooled connection set per process.
 *
 * Local dev talks to the PGlite socket server (`pnpm db:start`), which
 * serialises connections: never await external I/O (AI calls, HTTP)
 * inside `tx()` or other connections will wait for it.
 */
import pg from "pg";
import { env } from "@/config/env";

// bigint (int8) -> JS number. Minor-unit prices stay far below 2^53.
pg.types.setTypeParser(20, (v) => Number(v));
// numeric -> number (dimensions only; money is int8)
pg.types.setTypeParser(1700, (v) => Number(v));

const g = globalThis as unknown as { __decoratePool?: pg.Pool };

export function pool(): pg.Pool {
  if (!g.__decoratePool) {
    g.__decoratePool = new pg.Pool({ connectionString: env().DATABASE_URL, max: 4, idleTimeoutMillis: 10000 });
  }
  return g.__decoratePool;
}

export async function q<T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool().query<T>(sql, params);
  return r.rows;
}

export async function q1<T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

/** Run fn inside a transaction. Keep it short and DB-only. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
