/**
 * Entry point for the separately deployable generation worker.
 * Local:  pnpm worker:dev   (also started automatically by `pnpm dev`)
 * Server: any always-on Node host (NOT Vercel functions) with DATABASE_URL set.
 */
import "@/config/load-env";
import { runWorker } from "@/server/jobs/worker";

await runWorker();
process.exit(0);
