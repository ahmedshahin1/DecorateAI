import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript, started by the .cmd file without a build step
import { readMails, readTunnel, servePage } from "../../scripts/phone-test.mjs";
// @ts-expect-error plain JavaScript
import { buildPhonePage } from "../../scripts/ar/phone-page.mjs";

// What Cloudflare's program prints (cloudflared 2026.12.2, quick_tunnel.go). No test here opens a connection.
const PROTECTED = ["INF |  Your protected quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |", "INF |  https://blue-sky-test.trycloudflare.com  |", "INF |  Authentication: One-Time PIN (using Cloudflare Access)  |", "INF |  Allowed recipients: 1 address  |", "INF |  Local origin: http://127.0.0.1:1  |"];
const OPEN = ["INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |", "INF |  https://blue-sky-test.trycloudflare.com  |"];

describe("private phone test", () => {
  it("takes complete addresses only, never a whole domain", () => {
    expect(readMails("a@b.com, c.d@e.org")).toEqual(["a@b.com", "c.d@e.org"]);
    for (const bad of ["", "a@b", "*@b.com", "a@b.com, x", "a@b.com --url"]) expect(readMails(bad)).toBeNull();
  });
  it("believes an address only when the tunnel says that it asks for a PIN", () => {
    expect(readTunnel(PROTECTED.join("\n"))).toEqual({ url: "https://blue-sky-test.trycloudflare.com", isProtected: true });
    expect(readTunnel(OPEN.join("\n")).isProtected).toBe(false);
    expect(readTunnel("failed to request quick Tunnel: Post https://api.trycloudflare.com/tunnel").url).toBeNull();
  });
  it("shares the viewer and the models, nothing else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "phone-")), products = buildPhonePage(dir), s = await servePage(dir), get = (p: string, method = "GET") => fetch(`http://127.0.0.1:${s.port}${p}`, { method });
    try {
      expect((await get("/")).headers.get("content-security-policy")).toContain("default-src 'self'");
      const usdz = await get(`/${products[0].usdz}`, "HEAD");
      expect([usdz.status, usdz.headers.get("content-type")]).toEqual([200, "model/vnd.usdz+zip"]);
      for (const p of ["/../package.json", "/..%2f..%2fetc/passwd", "/.env", "/_headers", "/src/config/env.ts", "/%"]) expect((await get(p)).status, p).toBeGreaterThanOrEqual(400);
      expect((await get("/", "POST")).status).toBe(404);
      expect(JSON.stringify(await (await get("/products.json")).json())).not.toMatch(/sha256|sku|price/);
    } finally { s.close(); }
  });
  it.skipIf(process.platform === "win32")("with a stand-in program: shows the address, and stops at once when it would be open to everybody", async () => {
    const run = (lines: string[]) => new Promise<string>((done) => {
      const exe = join(mkdtempSync(join(tmpdir(), "stub-")), "stub"), config = "public/view3d/config.json";
      writeFileSync(exe, `#!/bin/sh\n${lines.map((l) => `echo "${l}" >&2`).join("\n")}\nexec sleep 30\n`); chmodSync(exe, 0o755);
      const p = spawn(process.execPath, ["scripts/phone-test.mjs"], { env: { ...process.env, CLOUDFLARED: exe } });
      let out = "", during = "";
      p.stdin.write("me@example.com\n");
      p.stdout.on("data", (d) => { out += d; if (/Ready:/.test(out) && !during) { during = readFileSync(config, "utf8"); setTimeout(() => p.kill("SIGTERM"), 300); } });
      p.on("exit", (code) => done(`${out}\nexit ${code}\nduring ${during}\nafter ${readFileSync(config, "utf8")}`));
    });
    const good = await run(PROTECTED), open = await run(OPEN);
    expect(good).toMatch(/Ready: https:\/\/blue-sky-test\.trycloudflare\.com[\s\S]*Stopped[\s\S]*during \{"phone_url":"https:\/\/blue-sky-test\.trycloudflare\.com\/"[\s\S]*after \{ "phone_url": "" \}/);
    expect(open).toMatch(/would not have been private[\s\S]*exit 1[\s\S]*after \{ "phone_url": "" \}/);
    expect(open).not.toMatch(/Ready:/);
  }, 20_000);
});
