/**
 * Assembles desktop/stage/ — the complete, self-contained app used by:
 *   - the desktop installer (electron-builder packages this folder)
 *   - the website container (Dockerfile copies this folder)
 * Run after `next build` and `node scripts/build-runtime.mjs`:
 *   node scripts/stage-app.mjs [--no-install]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";

const root = process.cwd();
const stage = join(root, "desktop", "stage");
const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const need = (p) => {
  if (!existsSync(p)) throw new Error(`missing ${p} — run pnpm build and node scripts/build-runtime.mjs first`);
  return p;
};

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const copy = (from, to) => cpSync(need(join(root, from)), join(stage, to), { recursive: true, dereference: true });

// Next.js standalone server + its static assets
copy(".next/standalone", "web");
copy(".next/static", "web/.next/static");
if (existsSync(join(root, "public"))) copy("public", "web/public");
// Runtime bundles, SQL, local AI engine sources, desktop shell
copy("dist/runtime.cjs", "runtime/runtime.cjs");
copy("dist/server-entry.cjs", "runtime/server-entry.cjs");
copy("dist/worker-entry.cjs", "runtime/worker-entry.cjs");
copy("dist/web-entry.cjs", "runtime/web-entry.cjs");
copy("supabase/migrations", "supabase/migrations");
copy("supabase/seed.sql", "supabase/seed.sql");
copy("catalog-data", "catalog-data");
// Local AI engine: sources, vendored TripoSR, hash-locked package lists, the one bundled wheel, the model manifest.
for (const f of ["server.py", "reconstruct3d.py", "mesh_strategies.py", "requirements.txt", "download_models.py", "models-manifest.json", "locks", "wheels"]) copy(`local-ai/${f}`, `local-ai/${f}`);
cpSync(join(root, "local-ai", "triposr"), join(stage, "local-ai", "triposr"), { recursive: true, filter: (src) => !/__pycache__|\.pyc$/.test(src) });
// 3-D renderer page assets (served from memory to the app's hidden render window)
copy("src/server/render3d/browser/renderer.js", "render3d/renderer.js");
copy("node_modules/three/build/three.module.js", "render3d/three/build/three.module.js");
copy("node_modules/three/examples/jsm/loaders/GLTFLoader.js", "render3d/three/examples/jsm/loaders/GLTFLoader.js");
copy("node_modules/three/examples/jsm/utils/BufferGeometryUtils.js", "render3d/three/examples/jsm/utils/BufferGeometryUtils.js");
copy("node_modules/three/examples/jsm/environments/RoomEnvironment.js", "render3d/three/examples/jsm/environments/RoomEnvironment.js");
copy("node_modules/three/LICENSE", "render3d/three/LICENSE");

// Minimal package.json: only the native/WASM packages the runtime keeps external.
const deps = Object.fromEntries(["@electric-sql/pglite", "@electric-sql/pglite-socket", "sharp", "pg", "onnxruntime-node", "@huggingface/transformers"].map((d) => [d, rootPkg.dependencies[d]]));
// (in runtime/ — installers drop a node_modules folder at the bundle root, nested ones are kept)
writeFileSync(
  join(stage, "runtime", "package.json"),
  JSON.stringify({ name: "decorate-ai-bundle", private: true, version: rootPkg.version, dependencies: deps }, null, 2),
);
if (!process.argv.includes("--no-install")) {
  execSync("npm install --omit=dev --no-audit --no-fund", { cwd: join(stage, "runtime"), stdio: "inherit" });
}
// Trim AI runtimes to this platform's CPU build (installers are built per OS): other platforms' binaries,
// GPU provider libraries and the browser-only WebAssembly builds are not needed and add ~500 MB.
if (!process.argv.includes("--no-install")) {
  const nm = join(stage, "runtime", "node_modules");
  const bin = join(nm, "onnxruntime-node", "bin");
  if (existsSync(bin)) {
    for (const napi of readdirSync(bin)) {
      for (const plat of readdirSync(join(bin, napi))) {
        if (plat !== process.platform) rmSync(join(bin, napi, plat), { recursive: true, force: true });
        else for (const arch of readdirSync(join(bin, napi, plat))) {
          if (arch !== process.arch) rmSync(join(bin, napi, plat, arch), { recursive: true, force: true });
          else for (const f of readdirSync(join(bin, napi, plat, arch))) if (/cuda|tensorrt|dml/i.test(f)) rmSync(join(bin, napi, plat, arch, f), { force: true });
        }
      }
    }
  }
  const webDist = join(nm, "onnxruntime-web", "dist");
  if (existsSync(webDist)) for (const f of readdirSync(webDist)) if (f.endsWith(".wasm")) rmSync(join(webDist, f), { force: true });
}

// Electron shell (tiny, no dependencies); the bundle above ships next to it as an extra resource.
const shell = join(root, "desktop", "shell-stage");
rmSync(shell, { recursive: true, force: true });
mkdirSync(shell, { recursive: true });
cpSync(join(root, "desktop", "main.cjs"), join(shell, "main.cjs"));
cpSync(join(root, "desktop", "splash.html"), join(shell, "splash.html"));
cpSync(join(root, "desktop", "preload.cjs"), join(shell, "preload.cjs"));
writeFileSync(join(shell, "package.json"), JSON.stringify({ name: "decorate-ai", productName: "Decorate AI", version: rootPkg.version, description: "AI interior design with real, shoppable products", author: "X Tech Agency", main: "main.cjs" }, null, 2));
console.log(`[stage] ready: ${stage} (+ desktop shell ${shell})`);
