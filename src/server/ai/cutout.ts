/**
 * Product cut-outs: isolates the product from its catalog photo so the REAL
 * product can be placed into the client's room photo.
 *
 * Model: BiRefNet-lite (MIT licence), ONNX, run in-process with onnxruntime-node
 * (CPU; Windows/macOS/Linux; no Python). The 224 MB model downloads once from
 * Hugging Face into the models folder. Results are cached per image URL, so each
 * catalog photo is processed only once.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { freemem } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { env } from "@/config/env";
import { safeFetch } from "@/lib/safe-fetch";
import { isChartPhoto } from "@/server/catalog/photo-names";

/**
 * Edge model. BiRefNet full (MIT, 973 MB, sharper edges, ~17–28 s/photo on CPU) peaks at 7.6 GB of RAM while it runs
 * on CPU; BiRefNet-lite (MIT, 224 MB, ~12 s) about 0.75 GB. Both are installed by the setup wizard. The full model
 * is used only when the computer has enough memory free right now (it otherwise got the worker killed for lack
 * of memory on a 16 GB PC with the app and engine running); LOCAL_AI_QUALITY=high|balanced forces one.
 */
// Pinned revisions and SHA-256 (same as local-ai/models-manifest.json): a download is verified before use.
const FULL = { file: "birefnet_full.onnx", sha256: "58f621f00f5d756097615970a88a791584600dcf7c45b18a0a6267535a1ebd3c", url: "https://huggingface.co/onnx-community/BiRefNet-ONNX/resolve/534d3c82d3bb8b2f0867db6dfbc3a525b8e42f67/onnx/model.onnx" };
const LITE = { file: "birefnet_lite.onnx", sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333", url: "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model.onnx" };
export const FULL_MODEL_MIN_FREE = 9 * 1024 ** 3; // measured peak 7.6 GB (Tiba photo, CPU, nothing else running) + margin
/** Memory this process can still use (cgroup-aware on Node 22; falls back to the OS's free memory). */
const freeMemory = () => {
  const avail = (process as { availableMemory?: () => number }).availableMemory?.();
  return avail && avail > 0 && Number.isFinite(avail) ? avail : freemem();
};
type EdgeModel = { file: string; sha256: string; url: string; why: string };
export function chooseEdgeModel(opts: { quality?: string; free: number; has: (file: string) => boolean; canDownload?: boolean }): EdgeModel {
  const pick = (m: typeof FULL, why: string) => ({ ...m, why });
  if (opts.quality === "high") return pick(FULL, "LOCAL_AI_QUALITY=high");
  if (opts.quality === "balanced") return pick(LITE, "LOCAL_AI_QUALITY=balanced");
  const want = opts.free >= FULL_MODEL_MIN_FREE ? FULL : LITE;
  const why = `${Math.round(opts.free / 1024 ** 3)} GB free`;
  if (opts.has(want.file)) return pick(want, why);
  // Too little memory for the full model and the lite one is missing (an older install): fetch the lite one
  // (pinned + hash-checked) where downloads are allowed; never risk the full one being killed mid-job.
  if (want === LITE && opts.canDownload) return pick(LITE, `${why}; downloading ${LITE.file}`);
  const other = want === FULL ? LITE : FULL;
  if (opts.has(other.file)) return pick(other, `${why}; ${want.file} not installed${want === LITE ? " — Settings → Local AI engine → Repair adds it" : ""}`);
  return pick(want, why);
}
let chosen: EdgeModel | null = null;
const MODEL = () =>
  chosen ?? (chosen = chooseEdgeModel({ quality: process.env.LOCAL_AI_QUALITY, free: freeMemory(), has: (f) => existsSync(join(modelsDir(), f)), canDownload: process.env.LOCAL_AI_ALLOW_MODEL_DOWNLOADS === "1" }));
const HF_HOSTS = ["huggingface.co", "cdn-lfs.huggingface.co", "cdn-lfs-us-1.hf.co", "us.aws.cdn.hf.co", "eu.aws.cdn.hf.co", "us.gcp.cdn.hf.co", "cdn.hf.co", "cas-bridge.xethub.hf.co", "transfer.xethub.hf.co"];
const SIZE = 1024;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

export type Cutout = { png: Buffer; width: number; height: number };

const modelsDir = () => resolve(process.env.LOCAL_AI_MODELS_DIR || join(process.env.LOCAL_AI_DATA_DIR || ".data", "models"));
const cacheDir = () => resolve(env().STORAGE_DIR, "cutouts");

/* eslint-disable @typescript-eslint/no-explicit-any -- onnxruntime is loaded lazily (optional native module) */
let sessionPromise: Promise<any> | null = null;

async function ensureModel(): Promise<string> {
  const dir = modelsDir();
  mkdirSync(dir, { recursive: true });
  const { file: name, url, sha256 } = MODEL();
  const file = join(dir, name);
  if (existsSync(file)) return file;
  if (process.env.LOCAL_AI_ALLOW_MODEL_DOWNLOADS !== "1") throw new Error("the product cut-out model is not installed — open Settings → Local AI engine → Repair");
  const res = await safeFetch(url, { allowedHosts: HF_HOSTS, timeoutMs: 30 * 60_000 });
  if (!res.ok || !res.body) throw new Error(`Cut-out model download failed (HTTP ${res.status})`);
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(res.body as any), createWriteStream(tmp));
  const h = createHash("sha256");
  await pipeline(createReadStream(tmp), h);
  const got = h.digest("hex");
  if (got !== sha256) {
    rmSync(tmp, { force: true });
    throw new Error(`Cut-out model download failed its integrity check (${name}: SHA-256 ${got.slice(0, 12)}… ≠ ${sha256.slice(0, 12)}…)`);
  }
  renameSync(tmp, file);
  return file;
}

async function session(): Promise<any> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const ort = await import("onnxruntime-node");
      chosen = null; // re-decided each time the model is loaded (free memory changes)
      const m = MODEL();
      console.log(`[cutout] edge model ${m.file} (${m.why})`);
      // Low-memory settings: no arena / pattern caching, sequential, bounded threads.
      return ort.InferenceSession.create(await ensureModel(), {
        graphOptimizationLevel: "all",
        enableCpuMemArena: false,
        enableMemPattern: false,
        executionMode: "sequential",
        intraOpNumThreads: Math.max(1, Math.min(4, (await import("node:os")).cpus().length - 1)),
      });
    })().catch((e) => {
      sessionPromise = null;
      throw e;
    });
  }
  return sessionPromise;
}

/**
 * Lifestyle photos can contain several objects. Keep the largest connected
 * region (the product) plus regions at least 60% of its size (multi-part
 * products such as pendant clusters); clear the rest. Works on a 128px grid.
 */
export function keepMainObject(mask: Buffer, size: number) {
  const G = 128;
  const cell = size / G;
  const grid = new Uint8Array(G * G);
  for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) grid[gy * G + gx] = mask[Math.floor((gy + 0.5) * cell) * size + Math.floor((gx + 0.5) * cell)]! > 128 ? 1 : 0;
  const label = new Int32Array(G * G);
  const areas: number[] = [0];
  for (let i = 0; i < G * G; i++) {
    if (!grid[i] || label[i]) continue;
    const id = areas.length;
    let area = 0;
    const stack = [i];
    label[i] = id;
    while (stack.length) {
      const j = stack.pop()!;
      area++;
      const x = j % G, y = (j / G) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= G || ny >= G) continue;
        const k = ny * G + nx;
        if (grid[k] && !label[k]) {
          label[k] = id;
          stack.push(k);
        }
      }
    }
    areas.push(area);
  }
  const biggest = Math.max(0, ...areas.slice(1));
  if (!biggest) return;
  const keep = areas.map((a, id) => id > 0 && a >= biggest * 0.6);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gid = label[Math.min(G - 1, Math.floor(y / cell)) * G + Math.min(G - 1, Math.floor(x / cell))]!;
      // dilate by one cell so soft edges next to a kept region survive
      if (gid && keep[gid]) continue;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1 && !near; dx++) {
        const gx = Math.floor(x / cell) + dx, gy = Math.floor(y / cell) + dy;
        if (gx >= 0 && gy >= 0 && gx < G && gy < G) { const n = label[gy * G + gx]!; if (n && keep[n]) near = true; }
      }
      if (!near) mask[y * size + x] = 0;
    }
  }
}

/** Frees the edge model now (it is otherwise kept until a minute idle): called before the 3-D builds. */
export async function releaseEdgeModel() {
  const p = sessionPromise;
  sessionPromise = null;
  try {
    await (await p)?.release?.();
  } catch {
    /* already released */
  }
}

let idleTimer: NodeJS.Timeout | null = null;
/** Frees the model (~1–2 GB) after a minute without work, so the PC stays responsive. */
function scheduleRelease() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const p = sessionPromise;
    sessionPromise = null;
    try {
      await (await p)?.release?.();
    } catch {
      /* already released */
    }
  }, 60_000);
  idleTimer.unref?.();
}

/**
 * BiRefNet soft foreground alpha (0–255) for an RGB image, at the image's own size.
 * Used to refine the edges of SAM masks; `segment` below uses it for whole-photo cut-outs.
 */
export async function birefnetAlpha(rgbBase: Buffer, W: number, H: number, keepMain = false): Promise<Buffer> {
  const ort = await import("onnxruntime-node");
  const s = await session();
  scheduleRelease();
  const rgb = await sharp(rgbBase, { raw: { width: W, height: H, channels: 3 } }).resize(SIZE, SIZE, { fit: "fill" }).raw().toBuffer();
  const data = new Float32Array(3 * SIZE * SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) {
    for (let c = 0; c < 3; c++) data[c * SIZE * SIZE + i] = (rgb[i * 3 + c]! / 255 - MEAN[c]!) / STD[c]!;
  }
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, SIZE, SIZE]) });
  const logits = out[s.outputNames[0]].data as Float32Array;
  const mask = Buffer.alloc(SIZE * SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) mask[i] = Math.round(255 / (1 + Math.exp(-logits[i]!)));
  if (keepMain) keepMainObject(mask, SIZE);
  return sharp(mask, { raw: { width: SIZE, height: SIZE, channels: 1 } }).resize(W, H, { fit: "fill" }).extractChannel(0).raw().toBuffer();
}

/** Runs BiRefNet on a whole photo and returns the product as a tightly-cropped RGBA PNG. */
export async function segment(input: Buffer, opts: { crop?: boolean } = {}): Promise<Cutout> {
  // Decode once to plain RGB (EXIF-rotated, transparency flattened on white); use the REAL decoded size.
  const { data: base, info } = await sharp(input).rotate().flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const alpha = await birefnetAlpha(base, W, H, true);
  const rgba = Buffer.alloc(W * H * 4);
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let i = 0; i < W * H; i++) {
    const a = alpha[i]!;
    rgba[i * 4] = base[i * 3]!;
    rgba[i * 4 + 1] = base[i * 3 + 1]!;
    rgba[i * 4 + 2] = base[i * 3 + 2]!;
    rgba[i * 4 + 3] = a < 24 ? 0 : a;
    if (a > 128) {
      const x = i % W;
      const y = (i / W) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0 || (maxX - minX) * (maxY - minY) < W * H * 0.01) throw new Error("No product found in the photo");
  const touches = [minX <= 2, minY <= 2, maxX >= W - 3, maxY >= H - 3].filter(Boolean).length;
  if (!opts.crop && touches >= 3) throw new Error("Photo shows a whole scene, not an isolated product");
  if (!opts.crop && (maxX - minX) * (maxY - minY) > W * H * 0.92 && touches >= 2) throw new Error("Photo shows a whole scene, not an isolated product");
  const pad = 4;
  const left = Math.max(0, minX - pad), top = Math.max(0, minY - pad);
  const width = Math.min(W - left, maxX - minX + 2 * pad), height = Math.min(H - top, maxY - minY + 2 * pad);
  const png = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).extract({ left, top, width, height }).png().toBuffer();
  return { png, width, height };
}

/** Cut-out for a catalog image URL (cached on disk; downloads only from https). */
export async function productCutout(imageUrl: string): Promise<Cutout> {
  const dir = cacheDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${createHash("sha1").update(imageUrl).digest("hex")}.png`);
  if (existsSync(file)) {
    const png = await readFile(file);
    const m = await sharp(png).metadata();
    return { png, width: m.width!, height: m.height! };
  }
  const failMarker = file.replace(/\.png$/, ".fail");
  if (existsSync(failMarker)) throw new Error((await readFile(failMarker, "utf8")) || "No clean product in this photo");
  const host = new URL(imageUrl).hostname;
  const res = await safeFetch(imageUrl, { allowedHosts: [host], timeoutMs: 60_000 });
  if (!res.ok) throw new Error(`Product image HTTP ${res.status}`);
  try {
    const cut = await segment(Buffer.from(await res.arrayBuffer()));
    await writeFile(file, cut.png);
    return cut;
  } catch (e) {
    // Remember photos without a clean product (only content problems, not model/download errors).
    if (/No product|whole scene/.test((e as Error).message)) await writeFile(failMarker, (e as Error).message);
    throw e;
  }
}

/**
 * How "studio-like" a photo is: low colour variation along the borders means a plain
 * background (catalog shot) — those cut out cleanly. Lower score = better.
 */
export async function backgroundScore(buf: Buffer): Promise<number> {
  const { data, info } = await sharp(buf).rotate().flatten({ background: "#ffffff" }).resize(96, 96, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px: number[][] = [];
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (x > 4 && y > 4 && x < info.width - 5 && y < info.height - 5) continue; // border band only
    const i = (y * info.width + x) * 3;
    px.push([data[i]!, data[i + 1]!, data[i + 2]!]);
  }
  const mean = [0, 1, 2].map((c) => px.reduce((s, p) => s + p[c]!, 0) / px.length);
  const std = Math.sqrt(px.reduce((s, p) => s + (p[0]! - mean[0]!) ** 2 + (p[1]! - mean[1]!) ** 2 + (p[2]! - mean[2]!) ** 2, 0) / px.length);
  const brightness = (mean[0]! + mean[1]! + mean[2]!) / 3;
  return std + (255 - brightness) * 0.15; // plain light backgrounds win
}

/**
 * Picks the product photo that cuts out best (plain studio shots first; dimension
 * drawings skipped) and returns its cut-out. The choice is cached.
 */
export async function bestCutout(urls: string[]): Promise<{ cut: Cutout; url: string } | null> {
  const list = [...new Set(urls)].filter((u) => !isChartPhoto(u)).slice(0, 7);
  if (!list.length) return null;
  const dir = cacheDir();
  mkdirSync(dir, { recursive: true });
  const choiceFile = join(dir, `best-${createHash("sha1").update(list.join("|")).digest("hex")}.txt`);
  if (existsSync(choiceFile)) {
    const url = (await readFile(choiceFile, "utf8")).trim();
    if (!url) return null;
    try {
      return { cut: await productCutout(url), url };
    } catch {
      /* fall through and choose again */
    }
  }
  const scored: { url: string; score: number }[] = [];
  for (const url of list) {
    try {
      const res = await safeFetch(url, { allowedHosts: [new URL(url).hostname], timeoutMs: 45_000 });
      if (!res.ok) continue;
      scored.push({ url, score: await backgroundScore(Buffer.from(await res.arrayBuffer())) });
    } catch {
      /* unreachable photo: skip */
    }
  }
  scored.sort((a, b) => a.score - b.score);
  for (const { url } of scored.slice(0, 4)) {
    try {
      const cut = await productCutout(url);
      await writeFile(choiceFile, url);
      return { cut, url };
    } catch {
      /* try the next photo */
    }
  }
  await writeFile(choiceFile, "");
  return null;
}

/** Downloads the cut-out model in the background so the first real-product render is fast. */
export function prefetchCutoutModel(log: (m: string) => void = () => {}) {
  ensureModel()
    .then((f) => log(`[cutout] model ready (${f})`))
    .catch((e) => log(`[cutout] model download will retry later: ${(e as Error).message}`));
}

/**
 * The product as ONE instance (or its pieces, for a set), from the best of its photos:
 *  1. detect the product type in every photo (Grounding DINO)
 *  2. score photos: detection confidence, plain background, product not cut off by the frame
 *  3. crop to the chosen instance (+margin) and remove the background (BiRefNet)
 * Falls back to whole-photo cut-outs when nothing is detected. Results are cached.
 */
export async function productInstanceCutout(urls: string[], role: string, productName: string): Promise<{ cut: Cutout; url: string; method: string } | null> {
  const { detect, pickProductBox, ROLE_QUERY } = await import("./detect");
  const isSet = /\bset\b/i.test(productName);
  const list = [...new Set(urls)].filter((u) => !isChartPhoto(u)).slice(0, 5);
  if (!list.length) return null;
  const dir = cacheDir();
  mkdirSync(dir, { recursive: true });
  const key = createHash("sha1").update(`v2|${role}|${isSet}|${list.join("|")}`).digest("hex");
  const pngFile = join(dir, `inst-${key}.png`);
  const metaFile = join(dir, `inst-${key}.json`);
  if (existsSync(pngFile) && existsSync(metaFile)) {
    const png = await readFile(pngFile);
    const m = await sharp(png).metadata();
    const meta = JSON.parse(await readFile(metaFile, "utf8")) as { url: string; method: string };
    return { cut: { png, width: m.width!, height: m.height! }, ...meta };
  }
  const query = ROLE_QUERY[role] ?? "a piece of furniture";
  const scored: { url: string; buf: Buffer; box: { xmin: number; ymin: number; xmax: number; ymax: number } | null; score: number }[] = [];
  for (const url of list) {
    try {
      const res = await safeFetch(url, { allowedHosts: [new URL(url).hostname], timeoutMs: 45_000 });
      if (!res.ok) continue;
      const buf = await sharp(Buffer.from(await res.arrayBuffer())).rotate().flatten({ background: "#ffffff" }).jpeg({ quality: 95 }).toBuffer();
      const meta = await sharp(buf).metadata();
      const W = meta.width!, H = meta.height!;
      const pick = pickProductBox(await detect(buf, [query]), isSet);
      const bg = await backgroundScore(buf);
      let score = -bg * 0.2;
      if (pick) {
        const b = pick.box;
        const cut = [b.xmin < W * 0.01, b.ymin < H * 0.01, b.xmax > W * 0.99, b.ymax > H * 0.99].filter(Boolean).length;
        const frac = ((b.xmax - b.xmin) * (b.ymax - b.ymin)) / (W * H);
        score += pick.score * 100 - cut * 18 + (frac > 0.08 ? 10 : frac * 100);
      }
      scored.push({ url, buf, box: pick?.box ?? null, score });
    } catch {
      /* unusable photo */
    }
  }
  scored.sort((a, b) => b.score - a.score);
  for (const c of scored.slice(0, 3)) {
    try {
      let cut: Cutout;
      let method = "whole-photo";
      if (c.box) {
        const meta = await sharp(c.buf).metadata();
        const W = meta.width!, H = meta.height!;
        const mx = (c.box.xmax - c.box.xmin) * 0.08, my = (c.box.ymax - c.box.ymin) * 0.08;
        const left = Math.max(0, Math.floor(c.box.xmin - mx)), top = Math.max(0, Math.floor(c.box.ymin - my));
        const width = Math.min(W - left, Math.ceil(c.box.xmax - c.box.xmin + 2 * mx)), height = Math.min(H - top, Math.ceil(c.box.ymax - c.box.ymin + 2 * my));
        cut = await segment(await sharp(c.buf).extract({ left, top, width, height }).jpeg({ quality: 95 }).toBuffer(), { crop: true });
        method = isSet ? "detected-set" : "detected-instance";
      } else {
        cut = await segment(c.buf);
      }
      await writeFile(pngFile, cut.png);
      await writeFile(metaFile, JSON.stringify({ url: c.url, method }));
      return { cut, url: c.url, method };
    } catch {
      /* next photo */
    }
  }
  return null;
}
