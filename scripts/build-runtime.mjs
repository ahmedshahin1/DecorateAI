/**
 * Bundles the self-contained runtime (src/runtime/*) into dist/*.cjs so the
 * desktop app and the website container can run it with plain Node/Electron
 * (no TypeScript, no tsx). Native/WASM packages stay external.
 */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src", import.meta.url));
const common = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  sourcemap: false,
  logLevel: "warning",
  alias: { "@": src },
  external: ["@electric-sql/pglite", "@electric-sql/pglite-socket", "sharp", "pg", "pg-native", "onnxruntime-node", "@huggingface/transformers"],
};
await build({ ...common, entryPoints: ["src/runtime/start.ts"], outfile: "dist/runtime.cjs" });
await build({ ...common, entryPoints: ["src/runtime/server-entry.ts"], outfile: "dist/server-entry.cjs" });
// Desktop: the worker and the web server run as child processes of the app (see the files' headers).
await build({ ...common, entryPoints: ["src/runtime/worker-entry.ts"], outfile: "dist/worker-entry.cjs" });
await build({ ...common, entryPoints: ["src/runtime/web-entry.ts"], outfile: "dist/web-entry.cjs" });
console.log("[build-runtime] dist/runtime.cjs, dist/server-entry.cjs, dist/worker-entry.cjs, dist/web-entry.cjs");
