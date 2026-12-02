/**
 * Website entry point (Docker / Hugging Face Space / any server):
 *   node desktop/stage/runtime/server-entry.cjs
 * Env: DATA_DIR (default ./data), PORT (default 7860), APP_DIR (default: the bundle root).
 */
import { join } from "node:path";
import { startRuntime } from "./start";

async function main() {
  const handle = await startRuntime({
    dataDir: process.env.DATA_DIR || "./data",
    appDir: process.env.APP_DIR || join(__dirname, ".."),
    webPort: Number(process.env.PORT || 7860),
    webHost: "0.0.0.0",
  });
  console.log(`[server] Decorate AI is running on port ${process.env.PORT || 7860} (${handle.url})`);
  const stop = () => handle.stop().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e) => {
  console.error("[server] failed to start:", e);
  process.exit(1);
});
