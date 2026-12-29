/**
 * PostgreSQL-backed job queue for long-running AI work.
 *
 * States: QUEUED -> PROCESSING -> COMPLETED | FAILED | CANCELLED
 * - atomic claim with FOR UPDATE SKIP LOCKED
 * - worker lease: a crashed worker's job is re-claimed after the lease expires
 * - idempotency_key: the same client request never creates two jobs
 * - credits reserved in the same transaction that creates the job
 */
import { randomUUID } from "node:crypto";
import { env } from "@/config/env";
import { q, q1, tx } from "@/server/db";
import { HttpError } from "@/server/http-error";
import { InsufficientCreditsError, finalizeCredits, releaseCredits, reserveCredits } from "@/server/services/usage";

export type JobKind = "design" | "render" | "prepare_mesh";
export type JobRow = {
  id: string;
  kind: JobKind;
  status: string;
  owner_user_id: string;
  room_id: string;
  design_version_id: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  progress: number;
  progress_message: string | null;
  error: string | null;
  created_at: string;
};

const LEASE_SECONDS = 240;
const MAX_ACTIVE_PER_USER = 2;

export async function enqueueJob(input: { kind: JobKind; userId: string; roomId: string | null; versionId?: string | null; payload: Record<string, unknown>; idempotencyKey: string; priority?: number }): Promise<JobRow> {
  const key = `${input.userId}:${input.idempotencyKey}`.slice(0, 200);
  const existing = await q1<JobRow>("select * from generation_jobs where idempotency_key = $1", [key]);
  if (existing) return existing;
  try {
    return await tx(async (c) => {
      const prep = input.kind === "prepare_mesh";
      if (!prep) {
        const active = await c.query<{ n: number }>("select count(*)::int as n from generation_jobs where owner_user_id = $1 and kind <> 'prepare_mesh' and status in ('QUEUED','PROCESSING')", [input.userId]);
        if ((active.rows[0]?.n ?? 0) >= MAX_ACTIVE_PER_USER) throw new HttpError(429, "Please wait for your current generation to finish.");
        const { DAILY_JOBS_PER_USER: mine, DAILY_JOBS_TOTAL: all } = env();
        if (mine || all) {
          const day = (await c.query<{ mine: number; everyone: number }>("select count(*) filter (where owner_user_id = $1)::int as mine, count(*)::int as everyone from generation_jobs where kind <> 'prepare_mesh' and created_at > now() - interval '1 day'", [input.userId])).rows[0]!;
          if (mine && day.mine >= mine) throw new HttpError(429, `You have used today's ${mine} designs and pictures. Please come back tomorrow.`);
          if (all && day.everyone >= all) throw new HttpError(429, "The free test has reached its limit for today. Please come back tomorrow.");
        }
      }
      const id = randomUUID();
      const r = await c.query<JobRow>(
        `insert into generation_jobs(id, kind, owner_user_id, room_id, design_version_id, payload, idempotency_key, priority, max_attempts)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
        [id, input.kind, input.userId, input.roomId, input.versionId ?? null, JSON.stringify(input.payload), key, prep ? (input.priority ?? 0) : 100, prep ? 1 : 2],
      );
      // 3-D preparation runs on this computer and is free: no credits are reserved.
      if (!prep) await reserveCredits(c, input.userId, id, env().GENERATION_CREDIT_COST);
      return r.rows[0]!;
    });
  } catch (e) {
    if (e instanceof InsufficientCreditsError) throw new HttpError(402, e.message);
    // Lost a race on the idempotency key: return the winner.
    if ((e as { code?: string }).code === "23505") {
      const again = await q1<JobRow>("select * from generation_jobs where idempotency_key = $1", [key]);
      if (again) return again;
    }
    throw e;
  }
}

/** Fails jobs whose lease expired after their final attempt (crashed worker). */
export async function recoverStaleJobs(): Promise<void> {
  const dead = await q<{ id: string }>(
    `update generation_jobs set status='FAILED', error='Worker stopped responding', finished_at=now(), locked_by=null
      where status='PROCESSING' and lease_expires_at < now() and attempts >= max_attempts returning id`,
  );
  for (const d of dead) await releaseCredits(d.id, "worker timeout");
}

export async function claimJob(workerId: string): Promise<JobRow | null> {
  return q1<JobRow>(
    `update generation_jobs j set status='PROCESSING', attempts = j.attempts + 1, locked_by=$1,
            lease_expires_at = now() + interval '${LEASE_SECONDS} seconds', started_at = coalesce(j.started_at, now()), error = null
      where j.id = (
        select id from generation_jobs
         where (status = 'QUEUED' or (status = 'PROCESSING' and lease_expires_at < now() and attempts < max_attempts))
           and (kind <> 'prepare_mesh' or not coalesce((select (value->>'paused')::boolean from app_settings where key = 'prep_queue'), false))
         order by priority desc, created_at for update skip locked limit 1)
      returning j.*`,
    [workerId],
  );
}

/** Heartbeat: keeps the lease of a job this worker is still running (a single 3-D model build can outlast it). */
export async function renewLease(jobId: string, workerId: string): Promise<void> {
  await q(`update generation_jobs set lease_expires_at = now() + interval '${LEASE_SECONDS} seconds' where id=$1 and status='PROCESSING' and locked_by=$2`, [jobId, workerId]);
}

export async function reportProgress(jobId: string, progress: number, message: string, payloadPatch?: Record<string, unknown>): Promise<void> {
  await q(
    `update generation_jobs set progress=$2, progress_message=$3, lease_expires_at = now() + interval '${LEASE_SECONDS} seconds',
            payload = payload || $4::jsonb where id=$1 and status='PROCESSING'`,
    [jobId, Math.max(0, Math.min(100, Math.round(progress))), message.slice(0, 200), JSON.stringify(payloadPatch ?? {})],
  );
}

export async function completeJob(jobId: string, costMeta: Record<string, unknown>): Promise<void> {
  await q("update generation_jobs set status='COMPLETED', progress=100, finished_at=now(), locked_by=null, cost_meta=$2 where id=$1", [jobId, JSON.stringify(costMeta)]);
  if (!costMeta.refund) await finalizeCredits(jobId);
}

/** Retries transient errors once; otherwise fails and refunds the reserved credits. */
export async function failJob(job: JobRow, error: string, retryable: boolean): Promise<void> {
  if (retryable && job.attempts < job.max_attempts) {
    await q("update generation_jobs set status='QUEUED', locked_by=null, lease_expires_at=null, error=$2 where id=$1", [job.id, error.slice(0, 500)]);
    return;
  }
  await q("update generation_jobs set status='FAILED', error=$2, finished_at=now(), locked_by=null where id=$1", [job.id, error.slice(0, 500)]);
  await releaseCredits(job.id, "generation failed");
}

export async function cancelJob(jobId: string, userId: string): Promise<boolean> {
  const r = await q1<{ id: string }>("update generation_jobs set status='CANCELLED', finished_at=now() where id=$1 and owner_user_id=$2 and status='QUEUED' returning id", [jobId, userId]);
  if (r) await releaseCredits(jobId, "cancelled");
  return !!r;
}
