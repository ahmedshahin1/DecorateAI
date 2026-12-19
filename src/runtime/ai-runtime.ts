/**
 * Local AI runtime manager — used by the desktop app (and the dev/CI harness) so nobody runs setup commands.
 *
 *   detectHardware()   OS, CPU, RAM, disk, GPU (NVIDIA name + VRAM via nvidia-smi when present)
 *   install()          one-time provisioning inside the app's data folder, every byte verified:
 *                        1. Python 3.12 (python-build-standalone, PSF/MPL) — pinned build, SHA-256 checked
 *                        2. Python packages from a hash-locked list (pip --require-hashes): CPU or CUDA build
 *                        3. model files from local-ai/models-manifest.json — pinned commit, size + SHA-256,
 *                           resumable (.part files + HTTP Range), retried
 *                        4. an import check of the installed engine
 *   verify()           re-checks every installed file (size + hash) → repair() re-fetches only what is wrong
 *   start()/stop()     runs local-ai/server.py on a free loopback port, health-checks it, restarts it on crash
 *
 * State lives in <dataDir>/ai-runtime/state.json. Nothing here needs a terminal, Python, Node or Git on the PC.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, statfsSync, symlinkSync, writeFileSync } from "node:fs";
import { cpus, freemem, platform, arch, totalmem, release } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createGunzip } from "node:zlib";
import { createServer } from "node:net";

export type Hardware = {
  os: string; osRelease: string; arch: string; cpu: string; cores: number; ramGb: number; freeRamGb: number;
  diskFreeGb: number | null; gpus: { name: string; vramGb: number | null; vendor: string }[]; cuda: boolean;
  recommended: { torch: "cpu" | "cu124"; quality: "fast" | "balanced" | "high"; note: string };
  supported: boolean; limits: string[];
};
export type PackFile = { repo: string; revision: string; path: string; size: number; sha256: string; dest: string; license: string; hfRef?: string };
export type Pack = { id: string; name: string; required: boolean; purpose: string; bytes: number; files: PackFile[] };
export type Manifest = { version: number; packs: Pack[] };
export type Progress = { stage: string; step: number; steps: number; detail: string; bytes?: number; totalBytes?: number; file?: string };
export type AiState = {
  python?: { version: string; sha256: string; installedAt: string };
  packages?: { lock: string; lockSha256: string; torch: "cpu" | "cu124"; installedAt: string };
  packs: Record<string, { installedAt: string; files: number; bytes: number }>;
  checked?: { at: string; ok: boolean; problems: string[] };
};
export type EngineState = "not_installed" | "stopped" | "starting" | "running" | "crashed" | "stopping";

// python-build-standalone 20241206, CPython 3.12.8 "install_only_stripped" (hashes from the release's SHA256SUMS).
const PY_RELEASE = "https://github.com/astral-sh/python-build-standalone/releases/download/20241206";
const PYTHONS: Record<string, { file: string; sha256: string; size: number }> = {
  "win32-x64": { file: "cpython-3.12.8+20241206-x86_64-pc-windows-msvc-install_only_stripped.tar.gz", sha256: "236aaa1b7b7ceecc7f327df50a8a45fbe32e9449427fa18541b94e78873cb513", size: 21_151_903 },
  "linux-x64": { file: "cpython-3.12.8+20241206-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz", sha256: "a19f6765df233ec3943c5e975c104a2ffd60ba1258cb038d7d6b8208308921c0", size: 0 },
  "darwin-arm64": { file: "cpython-3.12.8+20241206-aarch64-apple-darwin-install_only_stripped.tar.gz", sha256: "d6e607f109db29f2e4a00137fde91f29f359709e1815887334305e4f560b19ac", size: 0 },
  "darwin-x64": { file: "cpython-3.12.8+20241206-x86_64-apple-darwin-install_only_stripped.tar.gz", sha256: "2dbebc822dea55d60db64f93f532aa72aea4b5ccb400a1cee4f8b4a489a10ce5", size: 0 },
};
// Approximate download sizes of the package sets (shown before the user agrees; measured from the locked wheels).
const PACKAGE_MB: Record<string, number> = { cpu: 420, cu124: 2750 };
const ALLOWED_HOSTS = [/^github\.com$/, /^objects\.githubusercontent\.com$/, /^release-assets\.githubusercontent\.com$/, /(^|\.)huggingface\.co$/, /(^|\.)hf\.co$/];

const plat = () => `${platform()}-${arch()}`;
const sha256File = (file: string) =>
  new Promise<string>((res, rej) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("end", () => res(h.digest("hex"))).on("error", rej);
  });

export function detectHardware(dataDir: string, gpuHint?: { name: string; vendor: string }[]): Hardware {
  const c = cpus();
  let diskFreeGb: number | null = null;
  try {
    const s = statfsSync(dataDir);
    diskFreeGb = Math.round(((s.bavail * s.bsize) / 1e9) * 10) / 10;
  } catch {
    /* unknown */
  }
  const gpus: Hardware["gpus"] = [];
  let cuda = false;
  const smi = spawnSync("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { encoding: "utf8", timeout: 8000, windowsHide: true });
  if (smi.status === 0 && smi.stdout) {
    for (const line of smi.stdout.trim().split(/\r?\n/)) {
      const [name, mem] = line.split(",").map((s) => s.trim());
      if (name) gpus.push({ name, vramGb: mem ? Math.round((Number(mem) / 1024) * 10) / 10 : null, vendor: "NVIDIA" });
    }
    cuda = gpus.length > 0 && platform() === "win32";
  }
  for (const g of gpuHint ?? []) if (!gpus.some((x) => x.name === g.name)) gpus.push({ name: g.name, vramGb: null, vendor: g.vendor });
  const ramGb = Math.round((totalmem() / 1e9) * 10) / 10;
  const limits: string[] = [];
  const bigGpu = cuda && gpus.some((g) => (g.vramGb ?? 0) >= 6);
  if (ramGb < 8) limits.push(`${ramGb} GB RAM: below the 8 GB minimum — 3-D reconstruction of new products may fail for lack of memory.`);
  else if (ramGb < 16) limits.push(`${ramGb} GB RAM: works; close other apps while products are being rebuilt in 3-D.`);
  if (!bigGpu) limits.push("No NVIDIA GPU with ≥ 6 GB: everything runs on the CPU. First-time 3-D preparation takes about 1–3 minutes per product (about 5 minutes when TripoSR runs); cached rooms render in seconds.");
  if (diskFreeGb !== null && diskFreeGb < 12) limits.push(`${diskFreeGb} GB free disk: the 3-D engine needs about 7 GB (Python packages + 3.3 GB models) plus room for your projects.`);
  const supported = !!PYTHONS[plat()] && ramGb >= 6;
  if (!PYTHONS[plat()]) limits.push(`This system (${plat()}) has no packaged local engine.`);
  return {
    os: platform(), osRelease: release(), arch: arch(), cpu: c[0]?.model?.trim() ?? "unknown", cores: c.length, ramGb, freeRamGb: Math.round((freemem() / 1e9) * 10) / 10,
    diskFreeGb, gpus, cuda,
    recommended: {
      torch: bigGpu ? "cu124" : "cpu",
      quality: bigGpu ? "high" : ramGb >= 16 ? "balanced" : "fast",
      note: bigGpu ? "NVIDIA GPU found: the CUDA build makes 3-D reconstruction several times faster (larger download)." : "CPU build: smaller download, slower first-time product preparation.",
    },
    supported, limits,
  };
}

/** Minimal streaming .tar reader (ustar + pax + GNU long names) — enough for python-build-standalone archives. */
export async function extractTarGz(archive: string, outDir: string, strip = 0): Promise<number> {
  const root = resolve(outDir);
  mkdirSync(root, { recursive: true });
  let buf: Buffer = Buffer.alloc(0);
  let pending: { name: string; size: number; type: string; mode: number; linkname: string } | null = null;
  let remaining = 0;
  let out: ReturnType<typeof createWriteStream> | null = null;
  let longName: string | null = null;
  let paxPath: string | null = null;
  let meta: Buffer[] | null = null;
  let files = 0;
  const target = (name: string) => {
    const parts = name.split("/").filter(Boolean).slice(strip);
    if (!parts.length) return null;
    const p = resolve(root, ...parts);
    if (p !== root && !p.startsWith(root + sep)) throw new Error(`unsafe path in archive: ${name}`);
    return p;
  };
  const writes: Promise<void>[] = [];
  const handleHeader = (h: Buffer) => {
    const str = (o: number, n: number) => h.subarray(o, o + n).toString("utf8").replace(/\0.*$/s, "");
    const oct = (o: number, n: number) => parseInt(str(o, n).trim() || "0", 8);
    const prefix = str(345, 155);
    let name = str(0, 100);
    if (prefix) name = `${prefix}/${name}`;
    const type = str(156, 1) || "0";
    const size = oct(124, 12);
    if (paxPath) (name = paxPath), (paxPath = null);
    if (longName) (name = longName), (longName = null);
    pending = { name, size, type, mode: oct(100, 8), linkname: str(157, 100) };
    remaining = size;
    if (type === "x" || type === "L" || type === "g") meta = [];
    else if (type === "0" || type === "7") {
      const p = target(name);
      if (p) {
        mkdirSync(dirname(p), { recursive: true });
        out = createWriteStream(p, { mode: pending.mode & 0o777 ? pending.mode & 0o777 : 0o644 });
        const o = out;
        writes.push(new Promise((r, j) => o.on("close", () => r()).on("error", j)));
        files++;
      }
    } else if (type === "5") {
      const p = target(name);
      if (p) mkdirSync(p, { recursive: true });
    } else if (type === "2" && platform() !== "win32") {
      const p = target(name);
      if (p) {
        mkdirSync(dirname(p), { recursive: true });
        try {
          rmSync(p, { force: true });
          symlinkSync(pending.linkname, p);
        } catch {
          /* ignore */
        }
      }
    }
    if (remaining === 0) finishEntry();
  };
  const finishEntry = () => {
    if (out) out.end();
    out = null;
    if (meta && pending) {
      const body = Buffer.concat(meta).toString("utf8");
      if (pending.type === "L") longName = body.replace(/\0.*$/s, "");
      else if (pending.type === "x") {
        for (const rec of body.split("\n")) {
          const m = /^\d+ path=(.*)$/.exec(rec);
          if (m) paxPath = m[1]!;
        }
      }
    }
    meta = null;
    pending = null;
  };
  let padding = 0;
  await new Promise<void>((res, rej) => {
    const gz = createReadStream(archive).pipe(createGunzip());
    gz.on("data", (chunk: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        if (padding) {
          const n = Math.min(padding, buf.length);
          buf = buf.subarray(n);
          padding -= n;
          if (padding) return;
        }
        if (pending && remaining > 0) {
          const n = Math.min(remaining, buf.length);
          if (!n) return;
          const part = buf.subarray(0, n);
          if (out) out.write(Buffer.from(part));
          else if (meta) meta.push(Buffer.from(part));
          buf = buf.subarray(n);
          remaining -= n;
          if (remaining === 0) {
            const size = pending.size;
            finishEntry();
            padding = (512 - (size % 512)) % 512;
          }
          continue;
        }
        if (buf.length < 512) return;
        const h = buf.subarray(0, 512);
        buf = buf.subarray(512);
        if (h.every((b) => b === 0)) continue;
        handleHeader(Buffer.from(h));
      }
    });
    gz.on("end", () => res());
    gz.on("error", rej);
  });
  await Promise.all(writes);
  return files;
}

/** Download with resume (HTTP Range on a .part file), host allowlist, size + SHA-256 check. */
export async function download(
  url: string, dest: string, expect: { sha256: string; size?: number },
  opts: { signal?: AbortSignal; onBytes?: (got: number, total: number | null) => void; fetchImpl?: typeof fetch } = {},
): Promise<void> {
  if (existsSync(dest) && (!expect.size || statSync(dest).size === expect.size) && (await sha256File(dest)) === expect.sha256) return;
  const host = new URL(url).hostname;
  if (!ALLOWED_HOSTS.some((r) => r.test(host))) throw new Error(`download host not allowed: ${host}`);
  mkdirSync(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const f = opts.fetchImpl ?? fetch;
  for (let attempt = 1; ; attempt++) {
    let have = existsSync(part) ? statSync(part).size : 0;
    if (expect.size && have > expect.size) (rmSync(part, { force: true }), (have = 0));
    try {
      if (!(expect.size && have === expect.size)) {
        const res = await f(url, { headers: have ? { Range: `bytes=${have}-` } : {}, redirect: "follow", signal: opts.signal });
        const finalHost = new URL(res.url || url).hostname;
        if (!ALLOWED_HOSTS.some((r) => r.test(finalHost))) throw new Error(`redirected to a host that is not allowed: ${finalHost}`);
        if (res.status === 416) {
          rmSync(part, { force: true });
          throw new Error("range not satisfiable (restarting)");
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        if (have && res.status !== 206) have = 0; // server ignored Range: start over
        const total = expect.size ?? (Number(res.headers.get("content-length")) || 0) + have;
        const ws = createWriteStream(part, { flags: have ? "a" : "w" });
        let got = have;
        const reader = res.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            got += value.length;
            if (!ws.write(value)) await new Promise<void>((r) => ws.once("drain", () => r()));
            opts.onBytes?.(got, total || null);
          }
        } finally {
          await new Promise<void>((r) => ws.end(() => r()));
        }
      }
      const size = statSync(part).size;
      if (expect.size && size !== expect.size) throw new Error(`size ${size} ≠ expected ${expect.size}`);
      const sum = await sha256File(part);
      if (sum !== expect.sha256) {
        rmSync(part, { force: true });
        throw new Error(`SHA-256 mismatch (got ${sum.slice(0, 12)}…, expected ${expect.sha256.slice(0, 12)}…) — file discarded`);
      }
      rmSync(dest, { force: true });
      renameSync(part, dest);
      return;
    } catch (e) {
      if (opts.signal?.aborted) throw new Error("cancelled");
      if (attempt >= 4) throw new Error(`${url.split("/").pop()}: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

const freePort = () =>
  new Promise<number>((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });

export class AiRuntime {
  readonly dir: string;
  readonly modelsDir: string;
  readonly appDir: string;
  private log: (l: string) => void;
  private proc: ChildProcess | null = null;
  private engineState: EngineState = "stopped";
  private lastError: string | null = null;
  private crashes = 0;
  private abort: AbortController | null = null;
  private installing: Promise<void> | null = null;
  private progress: Progress | null = null;
  private logs: string[] = [];
  port = 0;
  startedAt: number | null = null;

  constructor(opts: { dataDir: string; appDir: string; modelsDir?: string; log?: (l: string) => void }) {
    this.dir = join(opts.dataDir, "ai-runtime");
    this.modelsDir = opts.modelsDir ?? join(opts.dataDir, "models");
    this.appDir = opts.appDir;
    this.log = opts.log ?? ((l) => console.log(l));
    mkdirSync(this.dir, { recursive: true });
  }

  private say(line: string) {
    this.logs.push(`${new Date().toISOString().slice(11, 19)} ${line}`);
    if (this.logs.length > 400) this.logs.splice(0, this.logs.length - 400);
    this.log(`[ai] ${line}`);
  }

  manifest(): Manifest {
    return JSON.parse(readFileSync(join(this.appDir, "local-ai", "models-manifest.json"), "utf8")) as Manifest;
  }
  state(): AiState {
    try {
      return JSON.parse(readFileSync(join(this.dir, "state.json"), "utf8")) as AiState;
    } catch {
      return { packs: {} };
    }
  }
  private save(s: AiState) {
    writeFileSync(join(this.dir, "state.json"), JSON.stringify(s, null, 1));
  }
  pythonExe(): string {
    return platform() === "win32" ? join(this.dir, "python", "python.exe") : join(this.dir, "python", "bin", "python3");
  }
  /** Installed = Python + packages + every required pack recorded. */
  installed(): boolean {
    const s = this.state();
    return !!s.python && !!s.packages && existsSync(this.pythonExe()) && this.manifest().packs.filter((p) => p.required).every((p) => !!s.packs[p.id]);
  }

  plan(torch: "cpu" | "cu124", packIds: string[]) {
    const s = this.state();
    const py = PYTHONS[plat()];
    const packs = this.manifest().packs.filter((p) => p.required || packIds.includes(p.id));
    const items = [
      { id: "python", label: "Python 3.12 runtime", mb: s.python ? 0 : py ? Math.round((py.size || 22e6) / 1e6) : 0, installed: !!s.python },
      { id: "packages", label: `AI packages (PyTorch ${torch === "cu124" ? "CUDA 12.4" : "CPU"}, 3-D tools)`, mb: s.packages?.torch === torch ? 0 : PACKAGE_MB[torch]!, installed: s.packages?.torch === torch },
      ...packs.map((p) => ({ id: p.id, label: p.name, mb: s.packs[p.id] ? 0 : Math.round(p.bytes / 1e6), installed: !!s.packs[p.id] })),
    ];
    const downloadMb = items.reduce((a, i) => a + i.mb, 0);
    return { items, downloadMb, diskMb: Math.round(downloadMb * 1.9) };
  }

  status() {
    const s = this.state();
    return {
      installed: this.installed(),
      installing: !!this.installing,
      progress: this.progress,
      engine: this.engineState,
      port: this.port,
      url: this.port ? `http://127.0.0.1:${this.port}` : null,
      pid: this.proc?.pid ?? null,
      lastError: this.lastError,
      startedAt: this.startedAt,
      python: s.python ?? null,
      packages: s.packages ?? null,
      packs: this.manifest().packs.map((p) => ({ id: p.id, name: p.name, required: p.required, purpose: p.purpose, bytes: p.bytes, files: p.files.length, installed: s.packs[p.id] ?? null, licenses: [...new Set(p.files.map((f) => `${f.repo} (${f.license})`))] })),
      checked: s.checked ?? null,
      logs: this.logs.slice(-80),
    };
  }

  cancel() {
    this.abort?.abort();
  }

  install(opts: { torch: "cpu" | "cu124"; packs?: string[]; fetchImpl?: typeof fetch }): Promise<void> {
    if (this.installing) return this.installing;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.lastError = null;
    this.installing = this.doInstall(opts, signal)
      .catch((e) => {
        this.lastError = (e as Error).message;
        this.say(`setup stopped: ${this.lastError}`);
        throw e;
      })
      .finally(() => {
        this.installing = null;
        this.abort = null;
        this.progress = null;
      });
    return this.installing;
  }

  private async doInstall(opts: { torch: "cpu" | "cu124"; packs?: string[]; fetchImpl?: typeof fetch }, signal: AbortSignal) {
    const py = PYTHONS[plat()];
    if (!py) throw new Error(`no packaged local engine for ${plat()}`);
    const packs = this.manifest().packs.filter((p) => p.required || (opts.packs ?? []).includes(p.id));
    const steps = 3 + packs.length;
    let step = 0;
    const set = (p: Omit<Progress, "step" | "steps">) => (this.progress = { ...p, step, steps });
    if (this.engineState === "running" || this.engineState === "starting") await this.stop();

    // 1) Python
    step = 1;
    let s = this.state();
    if (!s.python || !existsSync(this.pythonExe())) {
      set({ stage: "python", detail: "Downloading Python 3.12 (verified build)" });
      const tgz = join(this.dir, "downloads", py.file);
      await download(`${PY_RELEASE}/${encodeURIComponent(py.file)}`, tgz, { sha256: py.sha256, size: py.size || undefined }, {
        signal, fetchImpl: opts.fetchImpl, onBytes: (b, t) => set({ stage: "python", detail: "Downloading Python 3.12", bytes: b, totalBytes: t ?? undefined }),
      });
      set({ stage: "python", detail: "Unpacking Python" });
      rmSync(join(this.dir, "python"), { recursive: true, force: true });
      const n = await extractTarGz(tgz, join(this.dir, "python"), 1);
      if (!existsSync(this.pythonExe())) throw new Error("Python archive did not contain the interpreter");
      s = this.state();
      s.python = { version: "3.12.8", sha256: py.sha256, installedAt: new Date().toISOString() };
      this.save(s);
      rmSync(tgz, { force: true });
      this.say(`Python 3.12.8 installed (${n} files)`);
    }

    // 2) Packages (hash-locked)
    step = 2;
    const lockName = `${plat()}-${opts.torch}.txt`;
    const lock = join(this.appDir, "local-ai", "locks", lockName);
    if (!existsSync(lock)) throw new Error(`no package lock for ${lockName}`);
    const lockSha = createHash("sha256").update(readFileSync(lock)).digest("hex");
    s = this.state();
    if (s.packages?.lockSha256 !== lockSha) {
      set({ stage: "packages", detail: `Installing AI packages (${opts.torch === "cu124" ? "CUDA" : "CPU"} build) — about ${PACKAGE_MB[opts.torch]} MB` });
      const index = opts.torch === "cu124" ? "https://download.pytorch.org/whl/cu124" : "https://download.pytorch.org/whl/cpu";
      await this.runPy(
        ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--require-hashes", "--no-deps", "--only-binary=:all:", "--progress-bar", "off",
          "--index-url", "https://pypi.org/simple", "--extra-index-url", index,
          // antlr4-python3-runtime 4.9.3 (omegaconf) is published only as source; its pure-Python wheel ships with the app
          "--find-links", join(this.appDir, "local-ai", "wheels"), "-r", lock],
        signal,
        (line) => {
          const m = /^(Collecting|Downloading|Installing collected packages|Successfully installed)\s*(.*)$/.exec(line.trim());
          if (m) set({ stage: "packages", detail: `${m[1]} ${m[2]!.slice(0, 90)}` });
        },
      );
      s = this.state();
      s.packages = { lock: lockName, lockSha256: lockSha, torch: opts.torch, installedAt: new Date().toISOString() };
      this.save(s);
      this.say(`packages installed from ${lockName}`);
    }

    // 3..) Models
    for (const p of packs) {
      step++;
      const total = p.bytes;
      let doneBytes = 0;
      for (const f of p.files) {
        const dest = join(this.modelsDir, ...f.dest.split("/"));
        const url = `https://huggingface.co/${f.repo}/resolve/${f.revision}/${f.path.split("/").map(encodeURIComponent).join("/")}`;
        const base = doneBytes;
        await download(url, dest, { sha256: f.sha256, size: f.size }, {
          signal, fetchImpl: opts.fetchImpl,
          onBytes: (b) => set({ stage: p.id, detail: `${p.name}: ${f.repo.split("/")[1]} ${f.path.split("/").pop()}`, bytes: base + b, totalBytes: total, file: f.path }),
        });
        set({ stage: p.id, detail: `${p.name}: ${f.path.split("/").pop()} verified`, bytes: base + f.size, totalBytes: total });
        doneBytes += f.size;
        if (f.hfRef) {
          // Hugging Face offline mode resolves "main" through refs/main → this pinned snapshot.
          mkdirSync(join(this.modelsDir, f.hfRef, "refs"), { recursive: true });
          writeFileSync(join(this.modelsDir, f.hfRef, "refs", "main"), f.revision);
        }
      }
      s = this.state();
      s.packs[p.id] = { installedAt: new Date().toISOString(), files: p.files.length, bytes: p.bytes };
      this.save(s);
      this.say(`${p.name} installed and verified (${(p.bytes / 1e9).toFixed(2)} GB)`);
    }

    // Final: the engine's own imports
    step++;
    set({ stage: "verify", detail: "Checking the installed engine" });
    const out = await this.runPy(["-c", "import torch, trimesh, skimage, scipy, xatlas, fastapi, uvicorn, einops, omegaconf, transformers, PIL; print('torch', torch.__version__, 'cuda', torch.cuda.is_available())"], signal);
    this.say(`engine check: ${out.trim().split("\n").pop()}`);
  }

  private runPy(args: string[], signal?: AbortSignal, onLine?: (l: string) => void): Promise<string> {
    return new Promise((res, rej) => {
      const p = spawn(this.pythonExe(), args, { env: this.pyEnv() as unknown as NodeJS.ProcessEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let tail = "";
      const on = (d: Buffer) => {
        const t = d.toString();
        out += t;
        tail = (tail + t).slice(-4000);
        for (const l of t.split(/\r?\n/)) if (l.trim()) (onLine?.(l), this.logs.push(l.slice(0, 200)));
        if (this.logs.length > 400) this.logs.splice(0, this.logs.length - 400);
      };
      p.stdout.on("data", on);
      p.stderr.on("data", on);
      const kill = () => p.kill();
      signal?.addEventListener("abort", kill);
      p.on("error", rej);
      p.on("exit", (code) => {
        signal?.removeEventListener("abort", kill);
        if (signal?.aborted) return rej(new Error("cancelled"));
        if (code === 0) res(out);
        else rej(new Error(`Python step failed (exit ${code}): ${tail.trim().split("\n").slice(-3).join(" | ").slice(0, 400)}`));
      });
    });
  }

  private pyEnv(): Record<string, string> {
    const keep = ["PATH", "SYSTEMROOT", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "PIP_CERT", "NODE_EXTRA_CA_CERTS"];
    const env: Record<string, string> = {};
    for (const k of keep) if (process.env[k]) env[k] = process.env[k]!;
    if (!env.PIP_CERT && process.env.NODE_EXTRA_CA_CERTS) env.PIP_CERT = process.env.NODE_EXTRA_CA_CERTS;
    return { ...env, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1", PIP_NO_CACHE_DIR: "1" };
  }

  /** Re-checks every installed model file (size + SHA-256) and the Python interpreter. */
  /** Files a newer app version added to a pack that is already installed (e.g. the lite cut-out model). */
  missingPackFiles(): string[] {
    const s = this.state();
    return this.manifest().packs.filter((p) => s.packs[p.id]).flatMap((p) => p.files.filter((f) => !existsSync(join(this.modelsDir, ...f.dest.split("/")))).map((f) => f.dest));
  }

  /**
   * After an app update: fetch only the files an installed pack gained (pinned, size + SHA-256 checked, same as the
   * setup wizard). Packs the owner did not install are never touched. Returns what was added.
   */
  async completeInstalledPacks(): Promise<string[]> {
    const missing = this.missingPackFiles();
    const s = this.state();
    if (!missing.length || !s.packages || this.installing) return [];
    this.say(`installed packs gained ${missing.length} file(s) in this version (${missing.join(", ")}) — downloading them`);
    await this.install({ torch: s.packages.torch, packs: Object.keys(s.packs) });
    return missing;
  }

  async verify(): Promise<{ ok: boolean; problems: string[] }> {
    const s = this.state();
    const problems: string[] = [];
    if (!existsSync(this.pythonExe())) problems.push("Python runtime missing");
    for (const p of this.manifest().packs) {
      if (!s.packs[p.id]) {
        if (p.required) problems.push(`${p.name} not installed`);
        continue;
      }
      for (const f of p.files) {
        const dest = join(this.modelsDir, ...f.dest.split("/"));
        this.progress = { stage: "verify", step: 1, steps: 1, detail: `Checking ${f.path.split("/").pop()}`, file: f.path };
        if (!existsSync(dest)) problems.push(`${p.name}: ${f.path} missing`);
        else if (statSync(dest).size !== f.size) problems.push(`${p.name}: ${f.path} has the wrong size`);
        else if ((await sha256File(dest)) !== f.sha256) problems.push(`${p.name}: ${f.path} is damaged (hash mismatch)`);
      }
      if (problems.some((x) => x.startsWith(`${p.name}:`))) delete s.packs[p.id];
    }
    this.progress = null;
    if (problems.some((x) => x.startsWith("Python"))) delete s.python;
    s.checked = { at: new Date().toISOString(), ok: !problems.length, problems };
    this.save(s);
    this.say(problems.length ? `check found ${problems.length} problem(s)` : "check: every file verified");
    return { ok: !problems.length, problems };
  }

  /** Verify, then re-install only what is missing or damaged. */
  async repair(torch?: "cpu" | "cu124") {
    await this.stop();
    const { problems } = await this.verify();
    const s = this.state();
    if (problems.length || !s.packages) {
      if (problems.some((p) => p.startsWith("Python"))) {
        rmSync(join(this.dir, "python"), { recursive: true, force: true });
        delete s.packages;
        this.save(s);
      }
      await this.install({ torch: torch ?? s.packages?.torch ?? "cpu", packs: Object.keys(s.packs) });
    }
    await this.start();
  }

  async start(): Promise<void> {
    if (!this.installed()) {
      this.engineState = "not_installed";
      return;
    }
    if (this.proc && (this.engineState === "running" || this.engineState === "starting")) return;
    this.port = this.port || (await freePort());
    this.engineState = "starting";
    this.lastError = null;
    const s = this.state();
    const env = {
      ...this.pyEnv(),
      LOCAL_AI_PORT: String(this.port),
      LOCAL_AI_MODELS_DIR: this.modelsDir,
      HF_HUB_CACHE: this.modelsDir,
      HF_HUB_OFFLINE: "1",
      TRANSFORMERS_OFFLINE: "1",
      LOCAL_AI_PRELOAD: s.packs.refine2d ? "1" : "0",
      // The engine stops when this process ends (app closed or crashed), so it never keeps running alone.
      LOCAL_AI_PARENT_PID: String(process.pid),
    };
    const p = spawn(this.pythonExe(), [join(this.appDir, "local-ai", "server.py")], { env: env as unknown as NodeJS.ProcessEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], cwd: join(this.appDir, "local-ai") });
    this.proc = p;
    this.startedAt = Date.now();
    const on = (d: Buffer) => {
      for (const l of d.toString().split(/\r?\n/)) if (l.trim()) this.say(`engine: ${l.slice(0, 300)}`);
    };
    p.stdout?.on("data", on);
    p.stderr?.on("data", on);
    p.on("exit", (code) => {
      const wanted = this.engineState === "stopping";
      this.proc = null;
      if (wanted) {
        this.engineState = "stopped";
        return;
      }
      this.engineState = "crashed";
      this.lastError = `engine exited (code ${code})`;
      this.say(this.lastError);
      if (++this.crashes <= 3) setTimeout(() => void this.start().catch(() => {}), 3000 * this.crashes);
    });
    const ok = await this.waitHealthy(180_000);
    if (ok) {
      this.engineState = "running";
      this.crashes = 0;
      this.say(`engine running on 127.0.0.1:${this.port} (${ok.device})`);
    } else if (this.engineState === "starting") {
      this.lastError = "engine did not answer its health check within 3 minutes";
      this.say(this.lastError);
    }
  }

  async health(): Promise<{ ok: boolean; device?: string; rssMb?: number; cpu?: number } | null> {
    if (!this.port) return null;
    try {
      const r = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2500) });
      if (!r.ok) return null;
      const j = (await r.json()) as { ok: boolean; device?: string; rss_mb?: number; cpu_percent?: number };
      return { ok: j.ok, device: j.device, rssMb: j.rss_mb, cpu: j.cpu_percent };
    } catch {
      return null;
    }
  }

  private async waitHealthy(ms: number) {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (!this.proc) return null;
      const h = await this.health();
      if (h?.ok) return h;
      await new Promise((r) => setTimeout(r, 800));
    }
    return null;
  }

  async stop(): Promise<void> {
    const p = this.proc;
    if (!p) {
      if (this.engineState !== "not_installed") this.engineState = "stopped";
      return;
    }
    this.engineState = "stopping";
    await new Promise<void>((res) => {
      const t = setTimeout(() => {
        try {
          p.kill("SIGKILL");
        } catch {
          /* gone */
        }
        res();
      }, 5000);
      p.once("exit", () => (clearTimeout(t), res()));
      p.kill();
    });
    this.engineState = "stopped";
    this.say("engine stopped");
  }

  async restart() {
    await this.stop();
    this.crashes = 0;
    await this.start();
  }
}
