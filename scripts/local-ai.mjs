/**
 * Free local image engine — setup and start (Windows / macOS / Linux).
 *
 *   pnpm ai:setup   one time: creates .data/ai-venv, installs PyTorch (CUDA build if an
 *                   NVIDIA GPU is found, else CPU build) + diffusers, downloads ~4.7 GB of models
 *   pnpm ai:local   starts the engine on http://127.0.0.1:7861 (pnpm dev starts it automatically
 *                   once setup has been done)
 *
 * Needs Python 3.10–3.13 (python.org on Windows; tick "Add python.exe to PATH").
 * Override the interpreter with LOCAL_AI_PYTHON=/path/to/python.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const isWin = process.platform === "win32";
const venv = join(".data", "ai-venv");
const venvPy = join(venv, isWin ? "Scripts/python.exe" : "bin/python");
const mode = process.argv[2] ?? "start";

function findSystemPython() {
  for (const cmd of isWin ? ["py -3", "python", "python3"] : ["python3", "python"]) {
    const r = spawnSync(`${cmd} --version`, { shell: true, encoding: "utf8" });
    if (r.status === 0) return cmd;
  }
  return null;
}

const run = (cmd) => {
  console.log(`[ai] ${cmd}`);
  const r = spawnSync(cmd, { shell: true, stdio: "inherit", env: { ...process.env, HF_HUB_DISABLE_XET: "1" } });
  if (r.status !== 0) {
    console.error(`[ai] failed: ${cmd}`);
    process.exit(1);
  }
};

const python = () => process.env.LOCAL_AI_PYTHON || (existsSync(venvPy) ? venvPy : null);

if (mode === "setup") {
  const sys = findSystemPython();
  if (!sys) {
    console.error("[ai] Python not found. Install Python 3.12 from https://www.python.org/downloads/ (tick 'Add python.exe to PATH'), then rerun: pnpm ai:setup");
    process.exit(1);
  }
  if (!existsSync(venvPy)) run(`${sys} -m venv "${venv}"`);
  const hasNvidia = spawnSync("nvidia-smi", { shell: true }).status === 0;
  const index = hasNvidia ? "https://download.pytorch.org/whl/cu124" : "https://download.pytorch.org/whl/cpu";
  run(`"${venvPy}" -m pip install --upgrade pip`);
  run(`"${venvPy}" -m pip install --index-url ${index} torch==2.5.1`);
  run(`"${venvPy}" -m pip install -r local-ai/requirements.txt`);
  run(`"${venvPy}" local-ai/download_models.py`);
  console.log(`[ai] ready (${hasNvidia ? "NVIDIA GPU" : "CPU"}). Start with: pnpm ai:local  — or just pnpm dev`);
} else {
  const py = python();
  if (!py) {
    console.error("[ai] Local engine not set up. Run once: pnpm ai:setup");
    process.exit(1);
  }
  const p = spawn(`"${py}" local-ai/server.py`, { shell: true, stdio: "inherit", env: { ...process.env, HF_HUB_OFFLINE: "1" } });
  p.on("exit", (c) => process.exit(c ?? 0));
}
