/**
 * Private phone test of the 3-D / AR page ("Test on my phone.cmd"). Costs nothing, needs no account and no hosting.
 *
 * What is shared: only the 3-D viewer and the approved product models (see scripts/ar/phone-page.mjs), served by a small read-only server
 * on 127.0.0.1. Never the app itself, its database, projects, room photos or keys.
 * Who can open it: only the e-mail addresses typed in. Cloudflare's free "quick tunnel" gives a temporary https address and asks every
 * visitor for a one-time PIN sent to that address (cloudflared --allowed-mail). If the tunnel is not protected, it is closed at once.
 * When it ends: with this window. The next start gets a new address.
 */
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildPhonePage } from "./ar/phone-page.mjs";

const here = fileURLToPath(new URL("..", import.meta.url)), config = join(here, "public", "view3d", "config.json");
/** Cloudflare's official program, one fixed version; the file is used only when its SHA-256 is right. */
export const VERSION = "2026.12.2", PROGRAMS = {
  "win32-x64": ["cloudflared-windows-amd64.exe", "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264"],
  "linux-x64": ["cloudflared-linux-amd64", "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2"],
};
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
/** Exact addresses only: "*" or a whole domain would open the page to people the owner does not know. */
export const readMails = (s) => { const l = s.split(/[,;\s]+/).filter(Boolean); return l.length && l.length <= 10 && l.every((m) => /^[^\s@*,'"]+@[^\s@*,'"]+\.[a-z]{2,}$/i.test(m)) ? l : null; };
/** The tunnel's address from its own words, and only when it says that it is protected. */
export const readTunnel = (log) => ({ url: log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null, isProtected: /protected quick Tunnel has been created/i.test(log) && /One-Time PIN/i.test(log) });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain", ".glb": "model/gltf-binary", ".usdz": "model/vnd.usdz+zip" };
/** Read-only server for one folder, this computer only. */
export function servePage(dir) {
  const root = resolve(dir), csp = readFileSync(join(root, "_headers"), "utf8").match(/Content-Security-Policy: (.*)/)[1];
  const server = http.createServer((req, res) => {
    let path; try { path = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { return void res.writeHead(400).end(); }
    const file = join(root, path.endsWith("/") ? `${path}index.html` : path), type = TYPES[extname(file)];
    if (!["GET", "HEAD"].includes(req.method) || !file.startsWith(root + sep) || !type || !existsSync(file)) return void res.writeHead(404).end();
    const body = readFileSync(file);
    res.writeHead(200, { "content-type": type, "content-length": body.length, "content-security-policy": csp, "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
    res.end(req.method === "HEAD" ? undefined : body);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ port: server.address().port, close: () => server.close() })));
}

async function program(say, ask) {
  const own = process.env.CLOUDFLARED;
  if (own) return own;
  const p = PROGRAMS[`${process.platform}-${process.arch}`];
  if (!p) throw new Error("This test is prepared for Windows (64-bit) only.");
  const dir = join(here, ".data", "tools"), file = join(dir, `${VERSION}-${p[0]}`);
  if (existsSync(file) && sha256(readFileSync(file)) === p[1]) return file;
  if (!/^y/i.test((await ask("\nThe free program \"cloudflared\" from Cloudflare is needed once (about 55 MB). Download it now? (y/n) ")).trim())) return null;
  say("Downloading …");
  const r = await fetch(`https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${p[0]}`);
  if (!r.ok) throw new Error(`The download failed (HTTP ${r.status}). Please try again later.`);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (sha256(bytes) !== p[1]) throw new Error("The downloaded file is not the expected one. It was thrown away.");
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${file}.part`, bytes); renameSync(`${file}.part`, file); chmodSync(file, 0o755);
  return file;
}

async function sheet(url, mails) {
  const { default: qrcode } = await import(pathToFileURL(join(here, "public", "view3d", "vendor", "qrcode-generator-2.0.4.mjs")).href);
  const qr = qrcode(0, "M"); qr.addData(`${url}/`); qr.make();
  const file = join(here, ".data", "phone-test.html");
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>Decorate AI – phone test</title><body style="font:18px/1.6 system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem;text-align:center"><h1>Test on your phone</h1><div style="width:18rem;margin:auto">${qr.createSvgTag({ scalable: true, margin: 4 })}</div><ol style="text-align:start"><li>Scan this code with the phone's camera.</li><li>Type your e-mail address (${mails.map((m) => m.replace(/[<&]/g, "")).join(", ")}), then the PIN Cloudflare sends you.</li><li>Choose a product and tap <b>View in your space</b>.</li></ol><p dir="rtl">امسح الكود بكاميرا الموبايل، اكتب بريدك ثم الرقم الذي يصلك، اختر منتجًا واضغط «شاهده في مساحتك».</p><p><small>${url}<br>Works only while the black window is open.</small></p>`);
  return file;
}

async function main() {
  const rl = createInterface({ input: process.stdin, output: process.stdout }), say = console.log, ask = (q) => rl.question(q);
  say("Decorate AI – test the 3-D products on your phone\n\nThis makes a temporary private web address for the 3-D product page (12 products of Shaheen Farouk Designs).\nYour projects, room photos and the app itself are NOT shared. Only the e-mail addresses you type can open the page.\nThe address and the visits go through Cloudflare. Everything stops when you close this window.\n");
  let mails = null;
  while (!mails) { mails = readMails(await ask("Your e-mail address (more than one: separate with a comma): ")); if (!mails) say("Please type a complete e-mail address, for example name@example.com"); }
  const exe = await program(say, ask);
  rl.close();
  if (!exe) return say("Nothing was downloaded or shared.");
  const dir = join(here, ".data", "phone-page"); buildPhonePage(dir);
  const page = await servePage(dir);
  // The app's own QR codes use this address while it lives (`at` is renewed every minute; an old one is ignored).
  const setPhone = (url) => writeFileSync(config, url ? `${JSON.stringify({ phone_url: url, at: Date.now() })}\n` : '{ "phone_url": "" }\n');
  let renew;
  const t = spawn(exe, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${page.port}`, ...mails.flatMap((m) => ["--allowed-mail", m])], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let log = "", ready = false, ended = false;
  const end = (code, why) => { if (ended) return; ended = true; clearInterval(renew); setPhone(""); page.close(); t.kill(); if (why) say(`\n${why}`); process.exitCode = code; };
  const slow = setTimeout(() => { if (!ready) end(1, "No address after 60 seconds. Is the internet connection or a firewall blocking Cloudflare? Nothing is shared."); }, 60_000);
  const read = async (d) => {
    if (ready || ended) return;
    log += d;
    const { url, isProtected } = readTunnel(log);
    if (!url || !/Local origin:|Visit it at/.test(log)) return;
    if (!isProtected) { if (/Your quick Tunnel has been created/.test(log)) end(1, "The address would not have been private, so it was closed at once."); return; }
    ready = true; clearTimeout(slow); setPhone(`${url}/`); renew = setInterval(() => setPhone(`${url}/`), 60_000);
    const file = await sheet(url, mails);
    say(`\nReady: ${url}\nScan the code in the browser window that opens now. In the app, the QR code of a 3-D product works too.\nClose this window to stop.`);
    if (process.platform === "win32") spawnSync("cmd", ["/c", "start", "", file], { windowsHide: true });
    else say(file);
  };
  t.stdout.on("data", read); t.stderr.on("data", read);
  t.on("error", (e) => { clearTimeout(slow); end(1, `Cloudflare's program could not start: ${e.message}`); });
  t.on("exit", () => { clearTimeout(slow); end(ready ? 0 : 1, ready ? "Stopped. The address no longer works." : `Cloudflare's program stopped: ${log.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}`); });
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { clearTimeout(slow); end(0, "Stopped. The address no longer works."); });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(`\n${e.message}`); process.exitCode = 1; });
