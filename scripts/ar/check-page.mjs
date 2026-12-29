/**
 * Opens the 3-D / AR page in Chromium and checks what a visitor gets. `node scripts/ar/check-page.mjs [folder for screenshots]`
 *   computer: every piece and size loads at its catalog size, no AR button, no outside requests, honest QR rules
 *   phone (simulated): AR button where AR is possible; Android gets a Scene Viewer link, iPhone our checked USDZ, both
 *   locked to real size; wall pieces ask for a wall; ceiling pieces offer no AR
 *   PAGE=dist-zip/phone-page node scripts/ar/check-page.mjs   checks the packed phone page instead
 * This does NOT replace a test on real phones: the camera, floor detection and placing are done by the phone.
 */
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
let pw; try { pw = require("@playwright/test"); } catch { pw = createRequire("/opt/node22/lib/node_modules/")("playwright"); }
// PAGE=dist-zip/phone-page checks the packed page with the security rules it is sent with (its _headers file).
const root = process.env.PAGE ? resolve(process.env.PAGE) : fileURLToPath(new URL("../../public/view3d", import.meta.url)), shots = process.argv[2];
const csp = existsSync(join(root, "_headers")) ? { "content-security-policy": readFileSync(join(root, "_headers"), "utf8").match(/Content-Security-Policy: (.*)/)[1] } : {};
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".glb": "model/gltf-binary", ".usdz": "model/vnd.usdz+zip", ".mjs": "text/javascript" };
let phoneUrl = "";
const server = http.createServer((req, res) => {
  if (req.url.endsWith("/config.json") && phoneUrl) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ phone_url: phoneUrl }));
  const f = join(root, new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html"));
  if (!f.startsWith(root) || !existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(f)] ?? "text/plain", "cache-control": "no-store", ...csp }).end(readFileSync(f));
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`, products = JSON.parse(readFileSync(join(root, "products.json"), "utf8"));
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name} ${more}`); };
const browser = await pw.chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH || undefined, args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const open = async (page, p, lang = "en") => { await page.goto(`${base}/?p=${p}&lang=${lang}`); await page.waitForFunction(() => document.getElementById("viewer")?.loaded, null, { timeout: 60_000 }); await page.waitForTimeout(150); };
const shown = (page) => page.evaluate(() => document.getElementById("ar").getClientRects().length > 0);

const pc = await browser.newPage({ viewport: { width: 1100, height: 760 } }), outside = [], errors = [];
pc.on("request", (r) => { if (!r.url().startsWith(base) && !/^(blob|data):/.test(r.url())) outside.push(r.url()); });
pc.on("pageerror", (e) => errors.push(String(e)));
const shots3d = shots ? new Set([products[0].id, products.find((p) => p.placement === "ceiling")?.id, products.find((p, i) => products.findIndex((x) => x.slug === p.slug) !== i)?.id]) : new Set();
for (const p of products) {
  await open(pc, p.id, p.slug.startsWith("capri") ? "ar" : "en");
  const d = await pc.evaluate(() => { const v = document.getElementById("viewer").getDimensions(); return [v.x, v.z, v.y].map((x) => Math.round(x * 1000) / 10); });
  const ui = await pc.evaluate(() => ({ note: document.getElementById("note").textContent, how: document.getElementById("how").textContent, qr: !document.getElementById("qr").hidden, place: document.getElementById("viewer").getAttribute("ar-placement") }));
  const ok = [p.size_cm.w, p.size_cm.d, p.size_cm.h].every((x, i) => Math.abs(x - d[i]) < 0.2);
  check(`${p.id}: real size, no AR button, honest notes`, ok && !(await shown(pc)) && !/undefined/.test(ui.note + ui.how) && !ui.qr && ui.place === (p.placement === "wall" ? "wall" : "floor") && (p.placement !== "ceiling" || /ceiling/.test(ui.how)), d.join(" × ") + " cm");
  if (shots3d.has(p.id)) await pc.screenshot({ path: join(shots, `view3d-${p.id}.png`) });
}
phoneUrl = "https://test.example/3d"; // with a phone address: a QR code with nothing but the public product page
await open(pc, products[0].id, "ar"); await pc.waitForSelector("#qr:not([hidden]) svg", { timeout: 5000 }).catch(() => {});
const code = await pc.evaluate(() => document.querySelector("#qr:not([hidden]) .v3d-code")?.dataset.link ?? "");
check("QR code leads to the public product page only", code === `https://test.example/3d/?p=${products[0].id}&lang=ar`, code);
if (shots) await pc.screenshot({ path: join(shots, "view3d-qr.png") });
await open(pc, products.find((p) => p.placement === "ceiling").id); check("no QR code for a ceiling piece", await pc.evaluate(() => document.getElementById("qr").hidden));
phoneUrl = "";
check("no outside requests", !outside.length, outside.join(" ")); check("no page errors", !errors.length, errors.join(" "));

const hook = () => { window.__links = []; window.__blobs = {}; const make = URL.createObjectURL; URL.createObjectURL = (b) => { const u = make.call(URL, b); window.__blobs[u] = b; return u; }; // the viewer frees its file right after the launch
  HTMLAnchorElement.prototype.click = function () { window.__links.push({ href: this.href, rel: this.rel }); }; };
const phone = async (options, init) => { const c = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, ...options }); const page = await c.newPage(); await page.addInitScript(hook); if (init) await page.addInitScript(init); return page; };
const slug = products[0].id, wall = products.find((p) => p.placement === "wall").id, ceiling = products.find((p) => p.placement === "ceiling").id;
const android = await phone({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36" });
await open(android, slug);
check("Android: AR button shown", await shown(android));
await android.evaluate(() => { document.getElementById("viewer").arModes = "scene-viewer"; });
await android.waitForTimeout(300); await android.tap("#ar", { timeout: 5000 }); await android.waitForTimeout(500);
const intent = (await android.evaluate(() => window.__links))[0]?.href ?? "";
check("Android: Scene Viewer link with fixed size", /^intent:\/\/arvr\.google\.com\/scene-viewer/.test(intent) && /resizable=false/.test(intent) && intent.includes(`${slug}.glb`), intent.slice(0, 150));
if (shots) await android.screenshot({ path: join(shots, "view3d-phone.png") });
await open(android, wall); await android.evaluate(() => { window.__links.length = 0; document.getElementById("viewer").arModes = "scene-viewer"; });
await android.waitForTimeout(300); await android.tap("#ar", { timeout: 5000 }); await android.waitForTimeout(500);
check("Android: wall piece asks for a wall", /enable_vertical_placement=true/.test((await android.evaluate(() => window.__links))[0]?.href ?? ""));
await open(android, ceiling); check("Android: ceiling piece has no AR button", !(await shown(android)));

const iphone = await phone({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" }, () => { const s = DOMTokenList.prototype.supports; DOMTokenList.prototype.supports = function (x) { return x === "ar" ? true : s.call(this, x); }; });
await open(iphone, slug);
check("iPhone: AR button shown", await shown(iphone));
await iphone.evaluate(() => { document.getElementById("viewer").arModes = "quick-look"; });
await iphone.waitForTimeout(300); await iphone.tap("#ar", { timeout: 5000 }); await iphone.waitForFunction(() => window.__links.length, null, { timeout: 60_000 }).catch(() => {});
const quick = (await iphone.evaluate(() => window.__links))[0] ?? { href: "", rel: "" };
check("iPhone: opens our checked file at fixed size", quick.rel === "ar" && quick.href.endsWith(`/models/${slug}.usdz#allowsContentScaling=0`), quick.href);
await open(iphone, ceiling); check("iPhone: ceiling piece has no AR button", !(await shown(iphone)));
await browser.close(); server.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed"); process.exit(failed ? 1 : 0);
