/**
 * Client for the local image engine's masked generation endpoint (local-ai/server.py POST /inpaint):
 * Stable Diffusion 1.5 (LCM Dreamshaper v7) with depth + edge ControlNets, free and offline.
 * Runs on an NVIDIA GPU when present (seconds) or on the CPU (1–3 minutes per pass).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { env } from "@/config/env";
import { safeFetch } from "@/lib/safe-fetch";

export type InpaintInput = {
  image: Buffer; // RGB
  mask: Buffer; // white = regenerate
  depth?: Buffer | null; // near = white
  prompt: string;
  negativePrompt?: string;
  width: number; // working size (multiples of 8)
  height: number;
  strength?: number;
  depthScale?: number;
  edgeScale?: number;
  edgesOutsideMaskOnly?: boolean;
  steps?: number;
  guidance?: number;
  seed?: number;
};

const host = () => new URL(env().LOCAL_AI_URL).hostname;

/** Engine running and new enough to have /inpaint. */
export async function engineStatus(): Promise<{ ok: boolean; device: string | null; reason?: string }> {
  try {
    const r = await safeFetch(`${env().LOCAL_AI_URL}/health`, { allowHttpHosts: [host()], timeoutMs: 2500 });
    if (!r.ok) return { ok: false, device: null, reason: `engine HTTP ${r.status}` };
    const j = (await r.json()) as { device?: string; inpaint?: boolean; refine_installed?: boolean };
    if (j.refine_installed === false) return { ok: false, device: j.device ?? null, reason: "photo-refinement models not installed (optional pack — add it in Settings → AI engine)" };
    if (!j.inpaint) return { ok: false, device: j.device ?? null, reason: "local engine is an older version (no /inpaint) — restart it in Settings → AI engine, or repair it there" };
    return { ok: true, device: j.device ?? null };
  } catch {
    return { ok: false, device: null, reason: "local AI engine not running — start it in Settings → AI engine (desktop app)" };
  }
}

const png = (b: Buffer) => sharp(b).png().toBuffer().then((x) => `data:image/png;base64,${x.toString("base64")}`);

/**
 * POST to the engine with node:http: a CPU pass can take several minutes before the first response byte, longer
 * than fetch()'s fixed 5-minute header timeout. Only the configured engine URL is ever called.
 */
export function postJson(url: string, body: string, timeoutMs: number): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolveP, reject) => {
    const u = new URL(url);
    if (u.protocol !== "http:") return reject(new Error("local engine must be an http://localhost URL"));
    const req = request({ hostname: u.hostname, port: u.port || 80, path: u.pathname, method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolveP({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])), body: Buffer.concat(chunks) }));
    });
    req.on("timeout", () => req.destroy(new Error(`local engine timed out after ${Math.round(timeoutMs / 1000)} s`)));
    req.on("error", reject);
    req.end(body);
  });
}

export async function engineInpaint(i: InpaintInput): Promise<{ image: Buffer; seconds: number; model: string }> {
  const t0 = Date.now();
  const body = JSON.stringify({
    image_b64: await png(i.image),
    mask_b64: await png(i.mask),
    depth_b64: i.depth ? await png(i.depth) : null,
    prompt: i.prompt.slice(0, 1900),
    ...(i.negativePrompt ? { negative_prompt: i.negativePrompt.slice(0, 990) } : {}),
    width: i.width,
    height: i.height,
    strength: i.strength ?? 1,
    depth_scale: i.depthScale ?? 0.7,
    edge_scale: i.edgeScale ?? 0.5,
    edges_outside_mask_only: i.edgesOutsideMaskOnly ?? true,
    steps: i.steps ?? 6,
    guidance: i.guidance ?? 1.6,
    seed: i.seed ?? 1,
  });
  // Same inputs → same output (fixed seed): cached on disk, so an edit that leaves the background unchanged
  // (e.g. swapping a product in front of the sofa) reuses the slow illustrative pass.
  const dir = resolve(env().STORAGE_DIR, "engine-cache");
  const file = join(dir, `${createHash("sha1").update(body).digest("hex")}.png`);
  if (existsSync(file)) return { image: readFileSync(file), seconds: 0, model: "local (cached)" };
  const res = await postJson(`${env().LOCAL_AI_URL.replace(/\/$/, "")}/inpaint`, body, env().LOCAL_AI_REFINE_TIMEOUT_MS);
  if (res.status !== 200) throw new Error(`local engine /inpaint HTTP ${res.status}: ${res.body.toString().slice(0, 200)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, res.body);
  return { image: res.body, seconds: (Date.now() - t0) / 1000, model: res.headers["x-model"] ?? "local" };
}

/** SD-1.5 working size for a photo: longest side ~768, multiples of 8. */
export function workingSize(W: number, H: number, longest = 768): { width: number; height: number } {
  const s = longest / Math.max(W, H);
  return { width: Math.max(256, Math.round((W * s) / 8) * 8), height: Math.max(256, Math.round((H * s) / 8) * 8) };
}
