/**
 * Generation worker loop. Run separately from the web app:
 *   pnpm worker:dev
 * Polls the queue, claims one job at a time per slot, executes the AI
 * pipeline and records the outcome. Safe to run several instances.
 */
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { env } from "@/config/env";
import { addMessage } from "@/server/services/conversations";
import { releaseCredits } from "@/server/services/usage";
import { runDesignJob, renderVersion } from "@/server/ai/orchestration/pipeline";
import { claimJob, completeJob, failJob, recoverStaleJobs, renewLease, type JobRow } from "./queue";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function execute(job: JobRow) {
  if (job.kind === "design") return runDesignJob(job);
  if (job.kind === "render") {
    const versionId = String((job.payload as { versionId?: string }).versionId ?? job.design_version_id ?? "");
    if (!versionId) throw new Error("render job without version");
    const style = "products" as const; // catalog-only: the former "concept" style is disabled
    const m = (job.payload as { mode?: string }).mode;
    const mode = m === "2d_preview" || m === "3d" ? m : "ai_photo"; // default: the lightweight AI photo
    return renderVersion(job, versionId, style, mode);
  }
  if (job.kind === "prepare_mesh") {
    const { productId, variantId, force } = job.payload as { productId: string; variantId?: string | null; force?: boolean };
    const { prepareProductMesh } = await import("@/server/services/asset-prep");
    const { reportProgress } = await import("./queue");
    let last = "Preparing the product photo";
    let pct = 5;
    await reportProgress(job.id, pct, last);
    // Heartbeat: one CPU reconstruction can outlast the job lease, so keep the lease alive while it runs.
    const beat = setInterval(() => void reportProgress(job.id, pct, last).catch(() => {}), 60_000);
    try {
      const r = await prepareProductMesh({
        productId, variantId, force, retry: force,
        log: (m) => {
          jobLog?.(`job ${job.id}: ${m.slice(0, 200)}`);
          last = m.slice(0, 160);
          pct = Math.min(95, pct + 8);
          void reportProgress(job.id, pct, last).catch(() => {});
        },
      });
      return { status: r.status, reason: r.reason ?? null, seconds: r.seconds, cached: r.cached, mesh: r.mesh?.meshPath ?? null, refund: true };
    } finally {
      clearInterval(beat);
    }
  }
  throw new Error(`Unknown job kind ${job.kind}`);
}

/** Errors worth one retry: network, timeouts, provider 5xx/429. */
function isRetryable(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e);
  return /timeout|ECONN|ENOTFOUND|fetch failed|HTTP 5\d\d|HTTP 429|aborted/i.test(m);
}

let stopping = false;
let jobLog: ((m: string) => void) | null = null;
/** Lets the current job finish, then stops the loop (desktop app shutdown). */
export function stopWorker() {
  stopping = true;
}

export async function runWorker(opts: { once?: boolean; log?: (m: string) => void } = {}) {
  const log = opts.log ?? ((m: string) => console.log(`[worker] ${m}`));
  jobLog = log;
  const id = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const slots = env().WORKER_CONCURRENCY;
  log(`started ${id} with ${slots} slot(s)`);
  if (process.env.WORKER_MEM_LOG === "1") {
    const mb = (n: number) => Math.round(n / 1048576);
    setInterval(() => {
      const m = process.memoryUsage();
      log(`mem rss=${mb(m.rss)}MB heap=${mb(m.heapUsed)}MB external=${mb(m.external)}MB buffers=${mb(m.arrayBuffers)}MB`);
    }, 20_000).unref();
  }
  stopping = false;
  process.on("SIGINT", () => (stopping = true));
  process.on("SIGTERM", () => (stopping = true));

  const loop = async () => {
    while (!stopping) {
      let job: JobRow | null = null;
      try {
        await recoverStaleJobs();
        job = await claimJob(id);
      } catch (e) {
        log(`queue error: ${(e as Error).message}`);
        await sleep(3000);
        continue;
      }
      if (!job) {
        if (opts.once) return;
        await sleep(1500);
        continue;
      }
      log(`job ${job.id} (${job.kind}) attempt ${job.attempts}`);
      const jobId = job.id;
      const beat = setInterval(() => void renewLease(jobId, id).catch(() => {}), 60_000);
      try {
        const meta = (await execute(job)) ?? {};
        await completeJob(job.id, meta);
        if ((meta as { refund?: boolean }).refund) await releaseCredits(job.id, "render failed; plan kept");
        log(`job ${job.id} completed`);
      } catch (e) {
        const msg = (e as Error).message ?? String(e);
        const retry = isRetryable(e);
        await failJob(job, msg, retry);
        log(`job ${job.id} ${retry && job.attempts < job.max_attempts ? "will retry" : "failed"}: ${msg}`);
        if (!(retry && job.attempts < job.max_attempts) && job.room_id) {
          await addMessage(job.room_id, "assistant", `Sorry — that generation failed (${msg.slice(0, 160)}). Your credits for it were released. You can try again.`).catch(() => {});
        }
      } finally {
        clearInterval(beat);
      }
      if (opts.once) return;
    }
  };
  await Promise.all(Array.from({ length: slots }, loop));
}
