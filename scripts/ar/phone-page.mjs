/**
 * The phone test page as a small folder and zip, ready to be dropped on any free static host:
 *   pnpm ar:phone-page   →  dist-zip/phone-page/  and  dist-zip/decorate-ai-phone-page.zip
 *
 * It holds the 3-D viewer and the approved product models, nothing else: a fixed list of files, never "everything in the folder".
 * No app code, no database, no customer data, no keys, no room photos. Search engines are told to stay away.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const from = fileURLToPath(new URL("../../public/view3d", import.meta.url));
const page = ["index.html", "view3d.js", "view3d.css", "viewer.js", "viewer.css", "vendor/model-viewer-4.4.0.min.js", "vendor/LICENSE-model-viewer.txt", "vendor/qrcode-generator-2.0.4.mjs"];
/** What the page shows. Prices, internal checks and file fingerprints stay in the app. */
const shown = ["id", "slug", "name", "name_ar", "role", "variant", "url", "size_cm", "depth_from", "placement", "ar", "model", "usdz", "bytes", "usdz_bytes", "limits", "method"];
/** Writes the page into the folder `out` and returns its products. */
export function buildPhonePage(out) {
  const products = JSON.parse(readFileSync(join(from, "products.json"), "utf8")).filter((p) => p.status === "approved");
  for (const p of products) {
    const sum = createHash("sha256").update(readFileSync(join(from, p.model))).digest("hex");
    if (sum !== p.sha256) throw new Error(`${p.id}: the model is not the checked one`);
  }
  rmSync(out, { recursive: true, force: true });
  for (const f of [...page, ...products.flatMap((p) => [p.model, p.usdz].filter(Boolean))]) { mkdirSync(dirname(join(out, f)), { recursive: true }); cpSync(join(from, f), join(out, f)); }
  writeFileSync(join(out, "products.json"), JSON.stringify(products.map((p) => Object.fromEntries(shown.map((k) => [k, p[k]])))));
  writeFileSync(join(out, "config.json"), '{ "phone_url": "" }\n');
  writeFileSync(join(out, "robots.txt"), "User-agent: *\nDisallow: /\n");
  // Cloudflare Pages and Netlify read this file: the right types for iPhone and Android, no search engines, no outside scripts.
  writeFileSync(join(out, "_headers"), `/*
  X-Robots-Tag: noindex, nofollow
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'
/models/*.usdz
  Content-Type: model/vnd.usdz+zip
/models/*.glb
  Content-Type: model/gltf-binary
`);
  return products;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve("dist-zip/phone-page"), zip = resolve("dist-zip/decorate-ai-phone-page.zip"), products = buildPhonePage(out);
  const list = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(d, e.name)) : [join(d, e.name)]));
  const files = list(out), bytes = files.reduce((s, f) => s + statSync(f).size, 0);
  rmSync(zip, { force: true });
  execFileSync("zip", ["-qr", zip, "."], { cwd: out });
  console.log(`${products.length} models of ${new Set(products.map((p) => p.slug)).size} products, ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB\n${zip}`);
}
