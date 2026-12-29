/**
 * Opens the 3-D / AR page in Chromium and checks what a visitor gets. `node scripts/ar/check-page.mjs [folder for screenshots]`
 *   computer: every piece loads at its catalog size, no AR button, no outside requests
 *   phone (simulated): the AR button appears; Android gets a Scene Viewer link, iPhone a USDZ file, both locked to real size
 * This does NOT replace a test on real phones: the camera, floor detection and placing are done by the phone.
 */
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch { pw = createRequire("/opt/node22/lib/node_modules/")("playwright"); }
const root = fileURLToPath(new URL("../../public/view3d", import.meta.url)), shots = process.argv[2];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".glb": "model/gltf-binary" };
const server = http.createServer((req, res) => {
  const f = join(root, new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html"));
  if (!f.startsWith(root) || !existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(f)] ?? "text/plain" }).end(readFileSync(f));
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`, products = JSON.parse(readFileSync(join(root, "products.json"), "utf8"));
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name} ${more}`); };
const browser = await pw.chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const open = async (page, p, lang = "en") => { await page.goto(`${base}/?p=${p}&lang=${lang}`); await page.waitForFunction(() => document.getElementById("viewer").loaded, null, { timeout: 60_000 }); await page.waitForTimeout(500); };
const shown = (page) => page.evaluate(() => document.getElementById("ar").getClientRects().length > 0);

const pc = await browser.newPage({ viewport: { width: 1100, height: 760 } }), outside = [], errors = [];
pc.on("request", (r) => { if (!r.url().startsWith(base) && !/^(blob|data):/.test(r.url())) outside.push(r.url()); });
pc.on("pageerror", (e) => errors.push(String(e)));
for (const p of products) {
  await open(pc, p.slug, p.slug.startsWith("capri") ? "ar" : "en");
  const d = await pc.evaluate(() => { const v = document.getElementById("viewer").getDimensions(); return [v.x, v.z, v.y].map((x) => Math.round(x * 1000) / 10); });
  check(`${p.name}: real size on screen`, [p.size_cm.w, p.size_cm.d, p.size_cm.h].every((x, i) => Math.abs(x - d[i]) < 0.2), d.join(" × ") + " cm");
  check(`${p.name}: no AR button on a computer`, !(await shown(pc)));
  if (shots) await pc.screenshot({ path: join(shots, `view3d-${p.slug}.png`) });
}
check("no outside requests", !outside.length, outside.join(" ")); check("no page errors", !errors.length, errors.join(" "));

const hook = () => { window.__links = []; window.__blobs = {}; const make = URL.createObjectURL; URL.createObjectURL = (b) => { const u = make.call(URL, b); window.__blobs[u] = b; return u; }; // the viewer frees its file right after the launch
  HTMLAnchorElement.prototype.click = function () { window.__links.push({ href: this.href, rel: this.rel }); }; };
const phone = async (options, init) => { const c = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, ...options }); const page = await c.newPage(); await page.addInitScript(hook); if (init) await page.addInitScript(init); return page; };
const slug = products[0].slug;
const android = await phone({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36" });
await open(android, slug);
check("Android: AR button shown", await shown(android));
await android.evaluate(() => { document.getElementById("viewer").arModes = "scene-viewer"; });
await android.waitForTimeout(300); await android.tap("#ar", { timeout: 5000 }); await android.waitForTimeout(500);
const intent = (await android.evaluate(() => window.__links))[0]?.href ?? "";
check("Android: Scene Viewer link with fixed size", /^intent:\/\/arvr\.google\.com\/scene-viewer/.test(intent) && /resizable=false/.test(intent) && intent.includes(`${slug}.glb`), intent.slice(0, 150));
if (shots) await android.screenshot({ path: join(shots, "view3d-phone.png") });

const iphone = await phone({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" }, () => { const s = DOMTokenList.prototype.supports; DOMTokenList.prototype.supports = function (x) { return x === "ar" ? true : s.call(this, x); }; });
await open(iphone, slug);
check("iPhone: AR button shown", await shown(iphone));
await iphone.evaluate(() => { document.getElementById("viewer").arModes = "quick-look"; });
await iphone.waitForTimeout(300); await iphone.tap("#ar", { timeout: 5000 }); await iphone.waitForFunction(() => window.__links.length, null, { timeout: 60_000 }).catch(() => {});
const quick = (await iphone.evaluate(() => window.__links))[0] ?? { href: "", rel: "" };
const usdz = quick.href.startsWith("blob:") ? await iphone.evaluate(async (u) => { const b = new Uint8Array(await window.__blobs[u.split("#")[0]].arrayBuffer()); const text = new TextDecoder("latin1").decode(b); return { bytes: b.length, zip: text.startsWith("PK"), metres: /metersPerUnit = 1\b/.test(text), up: /upAxis = "Y"/.test(text) }; }, quick.href) : null;
check("iPhone: Quick Look file with fixed size", quick.rel === "ar" && /allowsContentScaling=0/.test(quick.href) && !!usdz?.zip && usdz.metres, JSON.stringify(usdz));
await browser.close(); server.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed"); process.exit(failed ? 1 : 0);
