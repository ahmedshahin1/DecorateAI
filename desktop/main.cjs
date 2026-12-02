/**
 * Decorate AI — desktop app (Electron).
 *
 * Starts the full local stack (database, worker, web server, optional local AI
 * engine) from runtime.cjs, then shows the app in a window. Everything runs on
 * this computer; data lives in the user's app-data folder. No account, no cost.
 */
const { app, BrowserWindow, Menu, dialog, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const { appendFileSync, existsSync, mkdirSync } = require("node:fs");
const path = require("node:path");

// Packaged: the full app bundle ships in resources/app-bundle. Dev: run from desktop/stage.
const BUNDLED = path.join(process.resourcesPath || "", "app-bundle");
const APP_DIR = existsSync(path.join(BUNDLED, "runtime", "runtime.cjs")) ? BUNDLED : path.join(__dirname, "..", "stage");
let DATA_DIR;
let LOG_FILE;
let runtime = null;
let mainWindow = null;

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
    width: 1400,
    height: 900,
    minWidth: 380,
    title: "Decorate AI",
    backgroundColor: "#f7f4ee",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Product links (merchant store) open in the user's normal browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (runtime && !url.startsWith(runtime.url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
  mainWindow.loadFile(path.join(__dirname, "splash.html"));
}

/** One-time install of the free local AI image engine (Python venv + models, ~5 GB). */
async function installLocalAI() {
  const ok = await dialog.showMessageBox(mainWindow, {
    type: "question",
    buttons: ["Install", "Cancel"],
    defaultId: 0,
    message: "Install the free local AI image engine?",
    detail:
      "Downloads PyTorch and two open models (~5 GB) so room pictures can be generated on this computer with no account and no limits.\n\nRequires Python 3.10–3.13 (python.org — tick “Add python.exe to PATH”). Takes 10–30 minutes. You can keep using the app meanwhile.",
  });
  if (ok.response !== 0) return;
  const isWin = process.platform === "win32";
  const sys = (isWin ? ["py -3", "python", "python3"] : ["python3", "python"]).find((c) => spawnSync(`${c} --version`, { shell: true }).status === 0);
  if (!sys) {
    dialog.showErrorBox("Python not found", "Install Python 3.12 from https://www.python.org/downloads/ (tick “Add python.exe to PATH”), then try again.");
    shell.openExternal("https://www.python.org/downloads/");
    return;
  }
  const venv = path.join(DATA_DIR, "ai-venv");
  const py = path.join(venv, isWin ? "Scripts/python.exe" : "bin/python");
  const gpu = spawnSync("nvidia-smi", { shell: true }).status === 0;
  const steps = [
    existsSync(py) ? null : `${sys} -m venv "${venv}"`,
    `"${py}" -m pip install --upgrade pip`,
    `"${py}" -m pip install --index-url https://download.pytorch.org/whl/${gpu ? "cu124" : "cpu"} torch==2.5.1`,
    `"${py}" -m pip install -r "${path.join(APP_DIR, "local-ai", "requirements.txt")}"`,
    `"${py}" "${path.join(APP_DIR, "local-ai", "download_models.py")}"`,
  ].filter(Boolean);
  log(`[ai-setup] starting (${gpu ? "NVIDIA GPU" : "CPU"}) — progress is written to ${LOG_FILE}`);
  for (const cmd of steps) {
    log(`[ai-setup] ${cmd}`);
    const code = await new Promise((resolve) => {
      const p = spawn(cmd, { shell: true, windowsHide: true, env: { ...process.env, HF_HUB_DISABLE_XET: "1", LOCAL_AI_MODELS_DIR: path.join(DATA_DIR, "models") } });
      p.stdout.on("data", (d) => log(`[ai-setup] ${String(d).trim()}`));
      p.stderr.on("data", (d) => log(`[ai-setup] ${String(d).trim()}`));
      p.on("exit", resolve);
    });
    if (code !== 0) {
      dialog.showErrorBox("AI engine setup failed", `Step failed:\n${cmd}\n\nDetails are in:\n${LOG_FILE}`);
      return;
    }
  }
  const restart = await dialog.showMessageBox(mainWindow, { buttons: ["Restart now", "Later"], message: "The local AI engine is installed.", detail: "Restart Decorate AI to start using it." });
  if (restart.response === 0) {
    app.relaunch();
    app.quit();
  }
}

function buildMenu() {
  const template = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    {
      label: "AI",
      submenu: [
        { label: "Install free local AI engine…", click: () => installLocalAI() },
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
    try {
      const { startRuntime } = require(path.join(APP_DIR, "runtime", "runtime.cjs"));
      runtime = await startRuntime({ dataDir: DATA_DIR, appDir: APP_DIR, nodeExec: process.execPath, log });
      mainWindow.loadURL(`${runtime.url}/`);
    } catch (e) {
      log(`[desktop] startup failed: ${e && e.stack ? e.stack : e}`);
      dialog.showErrorBox("Decorate AI could not start", `${e && e.message ? e.message : e}\n\nLog: ${LOG_FILE}`);
    }
  });

  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => {
    if (runtime) runtime.stop();
  });
}
