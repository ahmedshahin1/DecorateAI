/**
 * Generation credits (AI cost control).
 *
 * Ledger flow per job:  reserve(-cost) -> finalize(0)   on success
 *                       reserve(-cost) -> release(+cost) on eligible failure
 * unique(job_id, entry_type) makes every step idempotent, so retries can
 * never double-charge.
 */
import type pg from "pg";
import { env } from "@/config/env";
import { q, q1 } from "@/server/db";

export async function monthlyAllowance(userId: string, c?: pg.PoolClient): Promise<number> {
  const sql = `select (pl.entitlements->>'monthly_credits')::int as credits from subscriptions s join plans pl on pl.code = s.plan_code
                where s.user_id = $1 and s.status = 'active' and (s.current_period_end is null or s.current_period_end > now())
                order by s.created_at desc limit 1`;
  const row = c ? (await c.query<{ credits: number | null }>(sql, [userId])).rows[0] : await q1<{ credits: number | null }>(sql, [userId]);
  return row?.credits ?? env().FREE_PLAN_MONTHLY_CREDITS;
}

const USED_SQL = `select coalesce(-sum(amount), 0)::int as used from usage_ledger
                   where user_id = $1 and entry_type in ('reserve','release','grant') and created_at >= date_trunc('month', now())`;

export async function usageSummary(userId: string) {
  const allowance = await monthlyAllowance(userId);
  const used = (await q1<{ used: number }>(USED_SQL, [userId]))?.used ?? 0;
  return { allowance, used, available: Math.max(0, allowance - used), cost_per_generation: env().GENERATION_CREDIT_COST };
}

export class InsufficientCreditsError extends Error {}

/** Must run inside the job-creation transaction. Locks the profile row to serialise concurrent reservations. */
export async function reserveCredits(c: pg.PoolClient, userId: string, jobId: string, cost: number): Promise<void> {
  if (cost <= 0) return;
  await c.query("select id from profiles where id = $1 for update", [userId]);
  const used = (await c.query<{ used: number }>(USED_SQL, [userId])).rows[0]?.used ?? 0;
  const allowance = await monthlyAllowance(userId, c);
  if (allowance - used < cost) throw new InsufficientCreditsError(`Monthly generation limit reached (${allowance} credits).`);
  await c.query("insert into usage_ledger(user_id, job_id, entry_type, amount, reason) values ($1,$2,'reserve',$3,'generation')", [userId, jobId, -cost]);
}

export async function finalizeCredits(jobId: string): Promise<void> {
  await q(
    `insert into usage_ledger(user_id, job_id, entry_type, amount, reason)
     select user_id, job_id, 'finalize', 0, 'completed' from usage_ledger
      where job_id = $1 and entry_type = 'reserve'
        and not exists (select 1 from usage_ledger r where r.job_id = $1 and r.entry_type = 'release')
     on conflict (job_id, entry_type) do nothing`,
    [jobId],
  );
}

export async function releaseCredits(jobId: string, reason: string): Promise<void> {
  await q(
    `insert into usage_ledger(user_id, job_id, entry_type, amount, reason)
     select user_id, job_id, 'release', -amount, $2 from usage_ledger
      where job_id = $1 and entry_type = 'reserve'
        and not exists (select 1 from usage_ledger f where f.job_id = $1 and f.entry_type = 'finalize')
     on conflict (job_id, entry_type) do nothing`,
    [jobId, reason.slice(0, 200)],
  );
}
