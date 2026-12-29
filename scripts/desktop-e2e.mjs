/**
 * End-to-end test of the PACKAGED desktop app (the real Electron executable, not the dev server), driven with
 * Playwright's Electron support. Starts from an empty data folder, like a fresh install:
 *
 *   1. first launch → setup wizard (hardware check, sizes) → in-app install of the local AI engine (verified
 *      downloads) → engine running
 *   2. owner account → Settings (engine state, verify files, stop/start) → 3-D Assets (build one product's model
 *      through the preparation queue, interactive viewer)
 *   3. project → room photo → chat → real catalog design → 3-D render (or an explicit, reported failure)
 *   4. exports through the native save dialog (CSV, quote PDF), project backup
 *   5. quit → the engine process is gone
 *
 * Usage: node scripts/desktop-e2e.mjs <path to Decorate AI executable> <output dir> [--skip-install-if-present]
 * Writes <out>/report.json and screenshots. Exit code 0 only if every required step passed.
 */
import { _electron as electron } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const exe = resolve(process.argv[2] ?? "");
const out = resolve(process.argv[3] ?? "desktop-e2e-out");
const dataDir = process.env.DECORATE_USER_DATA || mkdtempSync(join(tmpdir(), "decorate-e2e-"));
const fixture = resolve(process.env.ROOM_FIXTURE ?? "tests/e2e/fixtures/room.jpg");
mkdirSync(out, { recursive: true });
const steps = [];
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} s] ${m}`);
const report = () => writeFileSync(join(out, "report.json"), JSON.stringify({ exe, dataDir, platform: process.platform, arch: process.arch, steps, harnessNotes, totalSeconds: (Date.now() - t0) / 1000 }, null, 2));
// Typing into a field. Seen on the Windows runner only: Playwright's own pre-check ("wait for the pending
// navigation to finish") can hang after a page load. When that happens the stuck URL is logged, recorded in the
// report as a test-harness note, and the fill is retried without that pre-check (the field itself is still checked).
// Narrow windows (below 1024 px, e.g. the Windows runner's 1024×768 screen) show the room workspace as tabs
// (Design · Assistant · Products). Open whichever tab holds the element; a wide window has no tabs.
/** The 3-D tools are in the closed "Advanced" part under the picture. */
async function openAdvanced() {
  await page.getByTestId("advanced").evaluate((d) => { d.open = true; });
}
async function reveal(selector) {
  const el = page.locator(selector).first();
  await el.waitFor({ state: "attached", timeout: 60_000 });
  if (await el.isVisible()) return;
  const tabs = page.getByRole("tab");
  for (let i = 0; i < (await tabs.count()); i++) {
    if (!(await tabs.nth(i).isVisible())) continue;
    await tabs.nth(i).click();
    if (await el.isVisible()) return;
  }
}
const harnessNotes = [];
async function fillIn(selector, text) {
  try {
    await page.fill(selector, text, { timeout: 30_000 });
  } catch (e) {
    const msg = String(e?.message ?? e);
    const nav = /waiting for(.*?)navigation to finish/.exec(msg);
    log(`   fill(${selector}) did not complete: ${msg.slice(0, 1500).replace(/\s+/g, " ")}`);
    const probe = await page.evaluate(() => ({ url: location.href, ready: document.readyState, visibility: document.visibilityState })).catch((x) => ({ error: String(x) }));
    log(`   page: ${JSON.stringify(probe)}`);
    if (!nav) throw e;
    harnessNotes.push({ selector, pendingNavigation: nav[1].trim() || "(unknown)", page: probe });
    process.env.PLAYWRIGHT_SKIP_NAVIGATION_CHECK = "1";
    try {
      await page.fill(selector, text, { timeout: 30_000 });
    } finally {
      delete process.env.PLAYWRIGHT_SKIP_NAVIGATION_CHECK;
    }
  }
}
async function step(name, fn, { required = true } = {}) {
  const s = Date.now();
  log(`▶ ${name}`);
  try {
    const detail = await Promise.race([fn(), appGone]); // a crashed app fails the step at once
    const shown = detail && typeof detail === "object" && "_guid" in detail ? null : (detail ?? null); // a Page is not a result
    steps.push({ name, ok: true, seconds: (Date.now() - s) / 1000, detail: shown });
    log(`✔ ${name} (${((Date.now() - s) / 1000).toFixed(1)} s)${shown ? ` — ${JSON.stringify(shown).slice(0, 300)}` : ""}`);
    report();
    return detail;
  } catch (e) {
    steps.push({ name, ok: false, required, seconds: (Date.now() - s) / 1000, error: String(e?.message ?? e).slice(0, 2000) });
    log(`✘ ${name}: ${String(e?.message ?? e).slice(0, 4000)}`);
    // What the window showed (CI logs are the only view when artifacts can't be fetched).
    if (typeof page !== "undefined" && page && !exited) {
      const seen = await page.evaluate(() => ({ url: location.href, focus: document.hasFocus(), active: document.activeElement?.outerHTML?.slice(0, 120) ?? null, text: document.body?.innerText?.slice(0, 1200) ?? "" })).catch(() => null);
      const wins = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ id: w.id, visible: w.isVisible(), focused: w.isFocused(), focusable: w.isFocusable() }))).catch(() => null);
      if (seen) log(`   window: ${seen.url} · page has focus: ${seen.focus} · active: ${seen.active}\n   windows: ${JSON.stringify(wins)}\n   text: ${seen.text.replace(/\s+/g, " ")}`);
    }
    report();
    if (required) throw e;
    return null;
  }
}

if (!existsSync(exe)) {
  console.error(`executable not found: ${exe}`);
  process.exit(2);
}
log(`app ${exe}\n data ${dataDir}`);
// Linux containers run as root, where Chromium refuses to start without --no-sandbox.
const args = process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : [];
const app = await electron.launch({ executablePath: exe, args, env: { ...process.env, DECORATE_USER_DATA: dataDir }, timeout: 180_000 });
// The app process ending before the quit step is a crash: fail the running step instead of waiting out its timeouts.
let quitting = false;
const appGone = new Promise((_, reject) =>
  app.process().once("exit", (code, signal) => {
    if (!quitting) reject(new Error(`the app process ended unexpectedly (${signal ?? `exit code ${code}`}) — see decorate.log`));
  }),
);
appGone.catch(() => {});
let exited = false;
app.process().once("exit", () => (exited = true));
// Remember the engine's pid as the test goes, to check after quit (or a crash) that it did not keep running.
let enginePid = null;
const pidTimer = setInterval(() => {
  page?.evaluate(() => window.decorateDesktop?.aiStatus().then((s) => s.pid)).then((p) => p && (enginePid = p), () => {});
}, 5000);
let page;
let failed = false;
const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) }).catch(() => {});
try {
  page = await step("first launch opens the app window", async () => {
    const w = await app.firstWindow();
    // E2E_WINDOW=WxH forces the window's content size (e.g. 1024x655 = what the Windows runner's 1024×768 screen
    // leaves), so small-screen layouts can be checked on any machine.
    const forced = /^(\d+)x(\d+)$/.exec(process.env.E2E_WINDOW ?? "");
    if (forced) await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows().find((x) => x.isVisible())?.setContentSize(cw, ch), [Number(forced[1]), Number(forced[2])]);
    // The splash is replaced by the app URL once the local server is up.
    await w.waitForURL(/127\.0\.0\.1:\d+\//, { timeout: 300_000 });
    // The start page must arrive on a real page (/en/… or /ar/…), not stop at "/" with a server error.
    await w.waitForURL(/127\.0\.0\.1:\d+\/(en|ar)(\/|\?|$)/, { timeout: 30_000 }).catch(() => {
      throw new Error(`start page stuck at ${w.url()}`);
    });
    const body = await w.locator("body").innerText();
    if (/Internal Server Error|Application error/i.test(body)) throw new Error(`start page shows an error: ${body.slice(0, 200)}`);
    return w;
  });
  await page.waitForLoadState("domcontentloaded");
  const info = await step("desktop bridge present (version, packaged)", () => page.evaluate(() => window.decorateDesktop?.info()));
  writeFileSync(join(out, "app-info.json"), JSON.stringify(info, null, 2));

  await step("optional 3-D engine setup page (hardware check and sizes)", async () => {
    // The app opens directly (the 3-D engine is optional); the test then opens its setup page like a user would.
    if (/\/setup/.test(page.url())) throw new Error("first run must open the app, not the optional 3-D setup");
    const st = await page.evaluate(() => window.decorateDesktop.aiStatus());
    if (st.installed) return { alreadyInstalled: true };
    await page.goto(new URL("/en/setup", page.url()).toString());
    await page.getByTestId("download-size").waitFor({ timeout: 60_000 });
    await shot("01-setup");
    return { size: await page.getByTestId("download-size").textContent() };
  });

  await step("in-app install of the local AI engine (verified downloads) → engine running", async () => {
    const st0 = await page.evaluate(() => window.decorateDesktop.aiStatus());
    if (!st0.installed) {
      await page.getByTestId("torch-cpu").check().catch(() => {});
      await page.getByTestId("setup-install").click();
      const until = Date.now() + 90 * 60_000;
      let last = "";
      for (;;) {
        const st = await page.evaluate(() => window.decorateDesktop.aiStatus());
        const p = st.progress ? `${st.progress.stage} ${st.progress.step}/${st.progress.steps} ${st.progress.detail}` : "";
        if (p && p !== last) log(`   ${p.slice(0, 160)}`);
        last = p;
        if (st.installed && st.engine === "running") break;
        if (!st.installing && st.lastError && !st.installed) throw new Error(`install failed: ${st.lastError}`);
        if (Date.now() > until) throw new Error("install timed out");
        await page.waitForTimeout(3000);
      }
    }
    // Installed earlier: the engine starts with the app — wait for it (or a reported failure).
    let st = await page.evaluate(() => window.decorateDesktop.aiStatus());
    for (const until = Date.now() + 180_000; st.engine === "starting" && Date.now() < until; ) {
      await page.waitForTimeout(2000);
      st = await page.evaluate(() => window.decorateDesktop.aiStatus());
    }
    await shot("02-installed");
    if (st.engine !== "running") throw new Error(`engine state ${st.engine}: ${st.lastError}`);
    return { engine: st.engine, python: st.python?.version, torch: st.packages?.torch, packs: st.packs.filter((x) => x.installed).map((x) => x.id) };
  });

  const email = `owner${Date.now()}@example.com`;
  await step("open the app and create the owner account", async () => {
    const base = new URL(page.url()).origin;
    await page.goto(`${base}/en/sign-up`);
    await fillIn("#name", "Founder");
    await fillIn("#email", email);
    await fillIn("#password", "correct-horse-1");
    await page.click('button:has-text("Create account")');
    await page.waitForURL(/\/projects/, { timeout: 60_000 });
    return { email };
  });
  const base = new URL(page.url()).origin;

  await step("Settings: engine running, verify files, stop and start", async () => {
    await page.goto(`${base}/en/settings`);
    await page.getByTestId("engine-state").waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => document.querySelector('[data-testid="engine-state"]')?.getAttribute("data-state") === "running", null, { timeout: 120_000 });
    await page.getByTestId("engine-verify").click();
    await page.getByTestId("settings-msg").waitFor({ timeout: 600_000 });
    const verify = await page.getByTestId("settings-msg").textContent();
    if (!/verified/i.test(verify ?? "")) throw new Error(`verify: ${verify}`);
    await page.getByTestId("engine-stop").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="engine-state"]')?.getAttribute("data-state") === "stopped", null, { timeout: 60_000 });
    await page.getByTestId("engine-start").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="engine-state"]')?.getAttribute("data-state") === "running", null, { timeout: 300_000 });
    await shot("03-settings");
    // Privacy: online AI services are off until the owner turns them on.
    await page.getByTestId("set-online-ai").waitFor({ state: "attached" });
    if (await page.getByTestId("set-online-ai").isChecked()) throw new Error("Online AI is on by default");
    return { verify, onlineAI: "off by default", version: await page.getByTestId("app-version").textContent() };
  });

  await step("3-D Assets: strict CSV catalog listed", async () => {
    await page.goto(`${base}/en/assets`);
    await page.getByTestId("asset-card").first().waitFor({ timeout: 600_000 }); // first-run catalog import
    return { policy: await page.getByTestId("catalog-policy").textContent(), cards: await page.getByTestId("asset-card").count() };
  });

  await step("3-D Assets: build one product's model through the queue and view it", async () => {
    await page.getByTestId("assets-search").fill("Side Table");
    await page.waitForTimeout(2000);
    await page.getByTestId("asset-open").first().click();
    await page.getByTestId("asset-detail").waitFor();
    const name = await page.locator('[data-testid="asset-detail"] h2').textContent();
    await page.getByTestId("rebuild").first().click();
    const until = Date.now() + 40 * 60_000;
    let outcome = null;
    for (;;) {
      // The job's recorded outcome (model built, or why not); reopen the panel so it is current.
      outcome = await page.locator('[data-testid="job-result"][data-status="COMPLETED"], [data-testid="job-result"][data-status="FAILED"]').first().textContent({ timeout: 1000 }).catch(() => null);
      if (outcome) break;
      if (Date.now() > until) throw new Error("model build timed out");
      await page.waitForTimeout(10_000);
      await page.getByTestId("asset-open").first().click().catch(() => {});
    }
    log(`   job: ${outcome.slice(0, 200)}`);
    const status = await page.locator('[data-testid="variant-mesh"]').first().getByTestId("mesh-status").textContent();
    const viewer = await page.getByTestId("mesh-viewer").first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (viewer) await page.waitForSelector('[data-testid="mesh-viewer"][data-ready="1"]', { timeout: 60_000 }).catch(() => {});
    await shot("04-asset");
    if (!/Ready|Approximate|Needs review/.test(status ?? "")) throw new Error(`no 3-D model: ${outcome}`);
    return { product: name, status, job: outcome, viewer, dims: await page.getByTestId("mesh-dims").first().textContent().catch(() => null) };
  });

  const room = await step("project → room photo → chat → design from the real catalog", async () => {
    await page.goto(`${base}/en/projects`);
    await fillIn("#budget", "150000");
    await page.click('button:has-text("Create and open")');
    await page.waitForURL(/\/rooms\//);
    await page.setInputFiles("[data-testid=upload-input]", fixture);
    await page.getByTestId("design-image").waitFor({ state: "attached", timeout: 60_000 });
    await reveal("[data-testid=chat-input]");
    await fillIn("[data-testid=chat-input]", "Modern living room with a coffee table, a side table and a planter. Budget 150000 EGP");
    await page.click("[data-testid=chat-send]");
    await page.getByTestId("product-item").first().waitFor({ state: "attached", timeout: 900_000 });
    return { url: page.url(), items: await page.getByTestId("product-item").count() };
  });

  await step("default AI photo with online AI off → explicit reason and recovery, no substitute picture", async () => {
    await page.waitForFunction(() => !document.querySelector('[data-testid="job-status"]'), null, { timeout: 30 * 60_000 });
    const kind = await page.getByTestId("render-error").getAttribute("data-kind").catch(() => null);
    const fid = await page.getByTestId("fidelity").textContent().catch(() => null);
    if (fid) return { fidelity: fid }; // online AI allowed on this machine: a real AI photo
    if (kind !== "online_ai_off") throw new Error(`expected the online-AI-off reason, got ${kind ?? "nothing"}`);
    await page.getByTestId("allow-online-ai").waitFor({ timeout: 10_000 });
    return { kind };
  });

  await step("optional 3-D render of the room (real result or explicitly reported failure — never a silent 2-D picture)", async () => {
    await page.waitForFunction(() => !document.querySelector('[data-testid="job-status"]'), null, { timeout: 90 * 60_000 });
    let fid = await page.getByTestId("fidelity").textContent().catch(() => null);
    if (!fid?.includes("3-D render")) {
      const failedKind = await page.getByTestId("render-error").getAttribute("data-kind").catch(() => null);
      if (!failedKind || ["online_ai_off", "ai_service_unavailable"].includes(failedKind)) {
        await openAdvanced();
        await reveal('[data-testid="render-products-btn"]');
        await page.getByTestId("render-products-btn").click();
        await page.getByTestId("job-status").waitFor({ state: "attached", timeout: 30_000 }).catch(() => {});
        await page.waitForFunction(() => !document.querySelector('[data-testid="job-status"]'), null, { timeout: 90 * 60_000 });
        fid = await page.getByTestId("fidelity").textContent().catch(() => null);
      }
    }
    await reveal('[data-testid="fidelity"]').catch(() => {});
    await shot("05-render");
    const failed = await page.getByTestId("render-error").textContent().catch(() => null);
    if (fid && /2D Preview|not a 3-D render/.test(fid)) throw new Error(`2-D picture shown without being chosen: ${fid}`);
    if (!fid?.includes("3-D render")) throw new Error(`no 3-D render: ${failed ?? "(no message)"}`);
    return { fidelity: fid };
  });

  await step("interactive 3-D editor: select, rotate, duplicate, undo, save", async () => {
    await openAdvanced();
    await reveal('[data-testid="edit-3d-btn"]');
    await page.getByTestId("edit-3d-btn").click();
    await page.getByTestId("room-editor").waitFor();
    await page.waitForTimeout(5000);
    await page.getByTestId("editor-canvas").scrollIntoViewIfNeeded();
    const box = await page.getByTestId("editor-canvas").boundingBox();
    const vh = page.viewportSize()?.height ?? (await page.evaluate(() => window.innerHeight));
    if (box.y < 0 || box.y + box.height > vh) throw new Error(`editor canvas not fully visible (y ${Math.round(box.y)}, height ${Math.round(box.height)}, window ${vh})`);
    let picked = false;
    for (const fy of [0.75, 0.7, 0.8, 0.65, 0.85]) {
      for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7]) {
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
        if (!/Nothing selected/.test((await page.getByTestId("editor-selected").textContent()) ?? "")) {
          picked = true;
          break;
        }
      }
      if (picked) break;
    }
    // Clicking a small piece in the picture can miss; the editor's piece list selects by name (as a user can).
    if (!picked) {
      const first = await page.getByTestId("editor-pick").locator("option").nth(1).getAttribute("value");
      if (first) await page.getByTestId("editor-pick").selectOption(first);
      picked = !/Nothing selected/.test((await page.getByTestId("editor-selected").textContent()) ?? "");
    }
    if (!picked) throw new Error("could not select a piece");
    const before = await page.getByTestId("editor-count").textContent();
    await page.getByTestId("editor-rotr").click();
    await page.getByTestId("editor-dup").click();
    const dup = await page.getByTestId("editor-count").textContent();
    await page.getByTestId("editor-undo").click();
    const undone = await page.getByTestId("editor-count").textContent();
    await shot("06-editor");
    await page.getByTestId("editor-save").click();
    await page.getByTestId("toast").waitFor({ timeout: 60_000 });
    return { before, dup, undone, saved: await page.getByTestId("toast").textContent() };
  });

  await step("exports through the native save dialog (CSV, quote PDF)", async () => {
    const results = {};
    for (const [fmt, file] of [["csv", "products.csv"], ["quote", "quote.pdf"]]) {
      const target = join(out, file);
      await app.evaluate(({ dialog }, p) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
      }, target);
      await page.goto(room.url);
      await reveal('[data-testid="export-select"]');
      await page.selectOption('[data-testid="export-select"]', fmt);
      const until = Date.now() + 60_000;
      while (!existsSync(target) && Date.now() < until) await page.waitForTimeout(500);
      if (!existsSync(target)) throw new Error(`${fmt} not written`);
      results[fmt] = statSync(target).size;
    }
    const pdf = readFileSync(join(out, "quote.pdf")).subarray(0, 5).toString();
    if (pdf !== "%PDF-") throw new Error("quote is not a PDF");
    return results;
  });
} catch {
  failed = true;
} finally {
  clearInterval(pidTimer);
  quitting = true;
  const pid = (page && !exited ? await page.evaluate(() => window.decorateDesktop.aiStatus().then((s) => s.pid)).catch(() => null) : null) ?? enginePid;
  await step("quit: app closes and stops the engine", async () => {
    const proc = app.process();
    if (exited) {
      // Crashed earlier: the engine (and the app's other helpers) must still have ended with it.
      await new Promise((r) => setTimeout(r, 3000));
      let alive = false;
      try {
        if (pid) (process.kill(pid, 0), (alive = true));
      } catch {}
      throw new Error(`the app had already ended before quit${alive ? `; engine process ${pid} was left running` : "; no engine process left running"}`);
    }
    await Promise.race([app.close(), new Promise((_, rej) => setTimeout(() => rej(new Error("app did not exit within 30 s of quitting")), 30_000))]).catch((e) => {
      proc.kill("SIGKILL");
      throw e;
    });
    if (pid) {
      try {
        process.kill(pid, 0);
        throw new Error(`engine process ${pid} still running`);
      } catch (e) {
        if (String(e.message).includes("still running")) throw e;
      }
    }
    return { enginePid: pid };
  }, { required: false }).catch(() => {});
  report();
}
const bad = steps.filter((s) => !s.ok && s.required !== false);
log(`${steps.filter((s) => s.ok).length}/${steps.length} steps passed`);
if (harnessNotes.length) log(`test-harness notes (not app failures): ${JSON.stringify(harnessNotes)}`);
process.exit(failed || bad.length ? 1 : 0);
