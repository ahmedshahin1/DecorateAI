/**
 * The only bridge between the app's pages and the desktop process. Pages get a fixed set of
 * functions (no shell, no file system, no arbitrary IPC); every argument is validated again in main.cjs.
 */
const { contextBridge, ipcRenderer } = require("electron");

const call = (channel, arg) => ipcRenderer.invoke(channel, arg);

contextBridge.exposeInMainWorld("decorateDesktop", {
  isDesktop: true,
  info: () => call("app:info"),
  // Local AI engine: setup wizard + lifecycle
  aiStatus: () => call("ai:status"),
  aiPlan: (torch, packs) => call("ai:plan", { torch, packs }),
  aiInstall: (torch, packs) => call("ai:install", { torch, packs }),
  aiCancel: () => call("ai:cancel"),
  aiVerify: () => call("ai:verify"),
  aiRepair: () => call("ai:repair"),
  aiStart: () => call("ai:start"),
  aiStop: () => call("ai:stop"),
  aiRestart: () => call("ai:restart"),
  metrics: () => call("app:metrics"),
  // Files: native save dialog for an export produced by the app's own server (path on this app only)
  saveExport: (path, suggestedName) => call("file:save", { path, suggestedName }),
  saveBytes: (data, suggestedName) => call("file:bytes", { data, suggestedName }),
  savePdf: (path, suggestedName) => call("file:pdf", { path, suggestedName }),
  openDataFolder: () => call("app:open", { what: "data" }),
  openLogFile: () => call("app:open", { what: "log" }),
  setupDone: () => call("app:setup-done"),
});
