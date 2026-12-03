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
import { claimJob, completeJob, failJob, recoverStaleJobs, type JobRow } from "./queue";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function execute(job: JobRow) {
  if (job.kind === "design") return runDesignJob(job);
  if (job.kind === "render") {
    const versionId = String((job.payload as { versionId?: string }).versionId ?? job.design_version_id ?? "");
    if (!versionId) throw new Error("render job without version");
    const style = (job.payload as { style?: string }).style === "concept" ? "concept" : "products";
    return renderVersion(job, versionId, style);
  }
  throw new Error(`Unknown job kind ${job.kind}`);
}

/** Errors worth one retry: network, timeouts, provider 5xx/429. */
function isRetryable(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e);
  return /timeout|ECONN|ENOTFOUND|fetch failed|HTTP 5\d\d|HTTP 429|aborted/i.test(m);
}

export async function runWorker(opts: { once?: boolean; log?: (m: string) => void } = {}) {
  const log = opts.log ?? ((m: string) => console.log(`[worker] ${m}`));
  const id = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const slots = env().WORKER_CONCURRENCY;
  log(`started ${id} with ${slots} slot(s)`);
  let stopping = false;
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
        if (!(retry && job.attempts < job.max_attempts)) {
          await addMessage(job.room_id, "assistant", `Sorry — that generation failed (${msg.slice(0, 160)}). Your credits for it were released. You can try again.`).catch(() => {});
        }
      }
      if (opts.once) return;
    }
  };
  await Promise.all(Array.from({ length: slots }, loop));
}
