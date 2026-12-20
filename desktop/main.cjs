/**
 * Decorate AI — desktop app (Electron).
 *
 * Starts the full local stack from runtime.cjs (database, migrations, catalog, worker, web server, local AI engine),
 * then shows the app. On first launch — or whenever the local AI engine is not installed — it opens the in-app
 * setup wizard (/setup): hardware check, verified downloads, engine start. No terminal, Python, Node or Git needed.
 *
 * Security: context isolation + sandboxed pages, a fixed preload API (preload.cjs), every IPC argument validated,
 * only pages from the app's own loopback server may call it, no shell execution reachable from pages, services
 * bound to 127.0.0.1. 3-D renders run in a hidden window of this app's own Chromium (no extra browser).
 */
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require("electron");
const { appendFileSync, existsSync, mkdirSync, writeFileSync, readFileSync } = require("node:fs");
const path = require("node:path");

// Packaged: the full app bundle ships in resources/app-bundle. Dev: run from desktop/stage.
const BUNDLED = path.join(process.resourcesPath || "", "app-bundle");
const APP_DIR = existsSync(path.join(BUNDLED, "runtime", "runtime.cjs")) ? BUNDLED : path.join(__dirname, "..", "stage");
// Tests and portable use can point the data folder elsewhere (a clean folder = a first launch).
if (process.env.DECORATE_USER_DATA) app.setPath("userData", process.env.DECORATE_USER_DATA);
// The 3-D views (product viewer, room editor, offscreen room renderer) need WebGL. On PCs without a usable GPU
// driver Chromium only offers software WebGL (SwiftShader) behind this switch. The app's windows load only its own
// local pages (external links open in the system browser), so allowing the software fallback is safe here.
app.commandLine.appendSwitch("enable-unsafe-swiftshader");
let DATA_DIR;
let LOG_FILE;
let runtime = null;
let mainWindow = null;
let quitting = false;
const t0 = Date.now();

function log(line) {
  try {
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* ignore */
  }
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL().startsWith("file:")) {
    mainWindow.webContents.executeJavaScript(`window.addLog && window.addLog(${JSON.stringify(String(line).slice(0, 300))})`).catch(() => {});
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 380,
    title: "Decorate AI",
    backgroundColor: "#f7f4ee",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, "preload.cjs") },
  });
  // Product links (merchant store) open in the user's normal browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (runtime && !url.startsWith(runtime.url)) {
      e.preventDefault();
      if (/^https:\/\//.test(url)) shell.openExternal(url);
    }
  });
  mainWindow.loadFile(path.join(__dirname, "splash.html"));
}

// ---------- 3-D renderer: a hidden window of this app's Chromium, files served from memory ----------
let renderWin = null;
let renderQueue = Promise.resolve();
let currentFiles = null;
let renderAssets = null;
function renderBackend() {
  const ses = session.fromPartition("decorate-render3d");
  ses.protocol.handle("http", async (req) => {
    const u = new URL(req.url);
    if (!renderAssets || `${u.protocol}//${u.host}` !== renderAssets.origin) return new Response("blocked", { status: 403 });
    const p = decodeURIComponent(u.pathname);
    try {
      if (p === "/" || p === "/index.html") return new Response(renderAssets.page, { headers: { "content-type": "text/html" } });
      if (p === "/renderer.js") return new Response(readFileSync(renderAssets.rendererJs), { headers: { "content-type": "text/javascript" } });
      if (p.startsWith("/three/")) {
        const f = path.resolve(renderAssets.threeDir, "." + p.slice("/three".length));
        if (!f.startsWith(renderAssets.threeDir)) return new Response("", { status: 403 });
        return new Response(readFileSync(f), { headers: { "content-type": "text/javascript" } });
      }
      const f = currentFiles && currentFiles.get(u.pathname);
      if (f) return new Response(f.body, { headers: { "content-type": f.type } });
    } catch {
      /* fall through */
    }
    return new Response("", { status: 404 });
  });
  const ensureWin = () => {
    if (renderWin && !renderWin.isDestroyed()) return renderWin;
    // Hidden helper window: it must never take keyboard focus from the app window (on Windows a new window
    // can, and typing in the app then goes nowhere until the user clicks it again).
    const hadFocus = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused();
    renderWin = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      width: 64,
      height: 64,
      webPreferences: { partition: "decorate-render3d", offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    if (hadFocus && !mainWindow.isDestroyed() && !mainWindow.isFocused()) mainWindow.focus();
    return renderWin;
  };
  globalThis.__decorate3dBackend = {
    render: (spec, files, assets) => {
      const job = renderQueue.then(async () => {
        renderAssets = { ...assets, threeDir: path.resolve(assets.threeDir) };
        currentFiles = files;
        const win = ensureWin();
        await win.loadURL(`${assets.origin}/`);
        const start = Date.now();
        while (!(await win.webContents.executeJavaScript("window.__decorate3dReady === true").catch(() => false))) {
          if (Date.now() - start > 60_000) throw new Error("3-D renderer page did not load");
          await new Promise((r) => setTimeout(r, 50));
        }
        try {
          return await win.webContents.executeJavaScript(`window.__decorate3d.render(${JSON.stringify(spec)})`, true);
        } finally {
          currentFiles = null;
        }
      });
      renderQueue = job.catch(() => {});
      return job;
    },
  };
}

// ---------- IPC: validated, only from the app's own pages ----------
const fromApp = (e) => {
  const url = e.senderFrame && e.senderFrame.url;
  return !!url && ((runtime && url.startsWith(runtime.url + "/")) || url.startsWith("file:"));
};
const TORCH = new Set(["cpu", "cu124"]);
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, arg) => {
    if (!fromApp(e)) throw new Error("not allowed");
    return fn(arg ?? {});
  });
}
const packIds = (packs) => {
  const known = new Set(runtime.ai.manifest().packs.map((p) => p.id));
  return Array.isArray(packs) ? packs.filter((p) => typeof p === "string" && known.has(p)).slice(0, 8) : [];
};
let gpuInfo = [];
function registerIpc() {
  handle("app:info", () => ({
    version: app.getVersion(), dataDir: DATA_DIR, logFile: LOG_FILE, startupMs: runtime ? runtime.startupMs : null, platform: process.platform, arch: process.arch,
    electron: process.versions.electron, packaged: app.isPackaged,
  }));
  handle("ai:status", () => ({ ...runtime.ai.status(), hardware: runtime.hardware(gpuInfo) }));
  handle("ai:plan", ({ torch, packs }) => runtime.ai.plan(TORCH.has(torch) ? torch : "cpu", packIds(packs)));
  handle("ai:install", async ({ torch, packs }) => {
    const t = TORCH.has(torch) ? torch : "cpu";
    runtime.ai
      .install({ torch: t, packs: packIds(packs) })
      .then(() => runtime.ai.start())
      .catch((e) => log(`[ai] install failed: ${e.message}`));
    return { started: true };
  });
  handle("ai:cancel", () => (runtime.ai.cancel(), { ok: true }));
  handle("ai:verify", () => runtime.ai.verify());
  handle("ai:repair", async () => {
    runtime.ai.repair().catch((e) => log(`[ai] repair failed: ${e.message}`));
    return { started: true };
  });
  handle("ai:start", async () => (await runtime.ai.start(), runtime.ai.status()));
  handle("ai:stop", async () => (await runtime.ai.stop(), runtime.ai.status()));
  handle("ai:restart", async () => (await runtime.ai.restart(), runtime.ai.status()));
  handle("app:metrics", async () => {
    const m = app.getAppMetrics().map((x) => ({ type: x.type, pid: x.pid, cpu: Math.round(x.cpu.percentCPUUsage * 10) / 10, memMb: Math.round(x.memory.workingSetSize / 1024) }));
    return { app: m, engine: await runtime.ai.health(), uptimeS: Math.round((Date.now() - t0) / 1000) };
  });
  handle("app:open", ({ what }) => shell.openPath(what === "log" ? LOG_FILE : DATA_DIR));
  handle("app:setup-done", () => ({ ok: true }));
  // Exports: the page names a path on this app's own server; main downloads it and saves where the user chooses.
  handle("file:save", async ({ path: p, suggestedName }) => {
    if (typeof p !== "string" || !p.startsWith("/") || p.startsWith("//") || p.length > 500) throw new Error("bad path");
    const name = String(suggestedName || "export").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 120);
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath("documents"), name) });
    if (r.canceled || !r.filePath) return { saved: false };
    const cookies = await mainWindow.webContents.session.cookies.get({ url: runtime.url });
    const res = await fetch(runtime.url + p, { headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") } });
    if (!res.ok) throw new Error(`export failed (HTTP ${res.status})`);
    writeFileSync(r.filePath, Buffer.from(await res.arrayBuffer()));
    return { saved: true, file: r.filePath };
  });
  // Bytes made in the page (the editor's GLB). Written only where the user picks in the save dialog; size-capped.
  handle("file:bytes", async ({ data, suggestedName }) => {
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) throw new Error("bad data");
    if (data.byteLength > 512 * 1024 * 1024) throw new Error("file too large");
    const name = String(suggestedName || "export").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 120);
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath("documents"), name) });
    if (r.canceled || !r.filePath) return { saved: false };
    writeFileSync(r.filePath, Buffer.from(ArrayBuffer.isView(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data));
    return { saved: true, file: r.filePath };
  });
  // Printable app page (e.g. a quote) → PDF, rendered by Chromium in a hidden window of the same session.
  handle("file:pdf", async ({ path: p, suggestedName }) => {
    if (typeof p !== "string" || !p.startsWith("/api/designs/") || p.length > 500) throw new Error("bad path");
    const name = String(suggestedName || "quote.pdf").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 120);
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath("documents"), name), filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (r.canceled || !r.filePath) return { saved: false };
    const w = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: { session: mainWindow.webContents.session, sandbox: true, contextIsolation: true, javascript: false } });
    try {
      await w.loadURL(runtime.url + p);
      const pdf = await w.webContents.printToPDF({ pageSize: "A4", printBackground: true, margins: { marginType: "default" } });
      writeFileSync(r.filePath, pdf);
      return { saved: true, file: r.filePath };
    } finally {
      w.destroy();
    }
  });
}

function buildMenu() {
  const go = (p) => runtime && mainWindow && mainWindow.loadURL(`${runtime.url}${p}`);
  const template = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    {
      label: "AI engine",
      submenu: [
        { label: "Engine status and settings", click: () => go("/en/settings") },
        { label: "Optional 3-D engine: set up / repair…", click: () => go("/en/setup") },
        { label: "Open data folder", click: () => shell.openPath(DATA_DIR) },
        { label: "Open log file", click: () => shell.openPath(LOG_FILE) },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    DATA_DIR = path.join(app.getPath("userData"), "data");
    mkdirSync(DATA_DIR, { recursive: true });
    LOG_FILE = path.join(DATA_DIR, "decorate.log");
    buildMenu();
    createWindow();
    renderBackend();
    app.getGPUInfo("basic").then((g) => (gpuInfo = (g.gpuDevice || []).map((d) => ({ name: `${d.vendorId === 0x10de ? "NVIDIA" : d.vendorId === 0x1002 ? "AMD" : d.vendorId === 0x8086 ? "Intel" : "GPU"} device ${d.deviceId}`, vendor: d.vendorId === 0x10de ? "NVIDIA" : d.vendorId === 0x1002 ? "AMD" : d.vendorId === 0x8086 ? "Intel" : "other" })))).catch(() => {});
    registerIpc();
    try {
      const { startRuntime } = require(path.join(APP_DIR, "runtime", "runtime.cjs"));
      runtime = await startRuntime({ dataDir: DATA_DIR, appDir: APP_DIR, nodeExec: process.execPath, log, startEngine: true });
      runtime.startupMs = Date.now() - t0;
      log(`[desktop] started in ${runtime.startupMs} ms`);
      // Next.js writes every 127.0.0.1 URL as "localhost" (its URL normalisation), so its redirects would move the
      // window to another origin, which the app does not trust (IPC bridge, cookies). Bring them back before they leave.
      const port = new URL(runtime.url).port;
      mainWindow.webContents.session.webRequest.onBeforeRequest({ urls: [`http://localhost:${port}/*`] }, (d, cb) =>
        cb({ redirectURL: runtime.url + d.url.slice(`http://localhost:${port}`.length) }),
      );
      // No local AI yet (first launch, or removed/damaged): the setup wizard, not a silent 2-D app.
      // The app opens directly: the local 3-D engine is optional (Settings → Local AI engine → Open setup).
      mainWindow.loadURL(`${runtime.url}/`);
    } catch (e) {
      log(`[desktop] startup failed: ${e && e.stack ? e.stack : e}`);
      dialog.showErrorBox("Decorate AI could not start", `${e && e.message ? e.message : e}\n\nLog: ${LOG_FILE}`);
    }
  });

  app.on("window-all-closed", () => app.quit());
  // Closing from the OS (logoff/shutdown, kill): the same clean stop as File → Quit.
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => app.quit());
  // Graceful shutdown: stop the engine, the web server and the worker, then close the database (flushes writes).
  app.on("before-quit", (e) => {
    if (quitting || !runtime) return;
    e.preventDefault();
    quitting = true;
    // 1) Write the login cookies and page storage to disk while the app is still fully alive.
    // 2) Stop the engine, web server and worker; close the database (flushes writes).
    // 3) End the process in the same tick. After step 2 the main thread can stall (seen with software rendering),
    //    and Chromium's own teardown (app.exit) can hang for minutes, so nothing asynchronous is left after it.
    const s = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.session : session.defaultSession;
    const end = () => {
      // The app's own Chromium helpers (GPU, renderers, utilities) are ended too, so none is left orphaned.
      try {
        for (const m of app.getAppMetrics()) if (m.pid !== process.pid) process.kill(m.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
      process.reallyExit(0);
    };
    const hard = setTimeout(() => (log("[desktop] stop timed out"), end()), 15_000);
    Promise.race([Promise.all([s.cookies.flushStore(), Promise.resolve(s.flushStorageData())]), new Promise((r) => setTimeout(r, 2000))])
      .catch(() => {})
      .then(() => runtime.stop())
      .catch((err) => log(`[desktop] stop: ${err.message}`))
      .finally(() => {
        clearTimeout(hard);
        log("[desktop] stopped cleanly");
        end();
      });
  });
}
