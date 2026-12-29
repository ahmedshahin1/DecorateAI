/**
 * Pictures of every model from six sides, next to its product photo cut-out, to look at before a model is approved.
 *   node scripts/ar/sheet.mjs <output folder> [id …]
 */
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch { pw = createRequire("/opt/node22/lib/node_modules/")("playwright"); }
const root = fileURLToPath(new URL("../../public/view3d", import.meta.url)), refs = fileURLToPath(new URL("../../catalog-data/shaheen-farouk-designs/refs", import.meta.url));
const [out, ...only] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const entries = JSON.parse(readFileSync(join(refs, "manifest.json"), "utf8")).entries;
const dir = join(root, "models"), ids = only.length ? only : JSON.parse(readFileSync(join(root, "products.json"), "utf8")).map((p) => p.id);
const VIEWS = ["0deg 84deg", "60deg 75deg", "120deg 75deg", "180deg 80deg", "30deg 40deg", "0deg 8deg"];
const types = { ".js": "text/javascript", ".glb": "model/gltf-binary", ".webp": "image/webp" };
const page = (id) => `<!doctype html><script type="module" src="/vendor/model-viewer-4.4.0.min.js"></script><style>body{margin:0;display:grid;grid-template-columns:repeat(7,330px);background:#dfe3e8}img{width:330px;height:380px;object-fit:contain}model-viewer{width:330px;height:380px}</style>
<img src="/ref/${entries.find((e) => id.startsWith(e.slug) && !e.variantKey)?.file}">${VIEWS.map((v) => `<model-viewer src="/models/${id}.glb" camera-orbit="${v} auto" min-camera-orbit="auto 0deg auto" shadow-intensity="1" tone-mapping="neutral" environment-image="neutral" interaction-prompt="none" loading="eager"></model-viewer>`).join("")}`;
const server = http.createServer((q, r) => {
  const p = new URL(q.url, "http://x").pathname;
  if (p.startsWith("/sheet/")) return r.writeHead(200, { "content-type": "text/html" }).end(page(p.slice(7)));
  const f = p.startsWith("/ref/") ? join(refs, p.slice(5)) : p.startsWith("/models/") ? join(dir, p.slice(8)) : join(root, p);
  if (!existsSync(f) || p.includes("..")) return r.writeHead(404).end();
  r.writeHead(200, { "content-type": types[extname(f)] ?? "text/plain" }).end(readFileSync(f));
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const b = await pw.chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 2310, height: 380 } });
for (const id of ids) {
  if (!existsSync(join(dir, `${id}.glb`))) { console.log(`${id}: no model`); continue; }
  await p.goto(`http://127.0.0.1:${server.address().port}/sheet/${id}`);
  await p.waitForFunction(() => [...document.querySelectorAll("model-viewer")].every((v) => v.loaded), null, { timeout: 25_000 }); await p.waitForTimeout(1200);
  writeFileSync(join(out, `${id}.jpg`), await p.screenshot({ type: "jpeg", quality: 88 })); console.log(id);
}
await b.close(); server.close();
