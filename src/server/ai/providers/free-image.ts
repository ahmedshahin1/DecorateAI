/**
 * Free image providers that edit the client's REAL room photo, plus the
 * failover chain that tries them in order.
 *
 * - HfSpaceEditProvider: public Hugging Face Spaces on free ZeroGPU
 *   (FLUX.1 Kontext dev, Qwen-Image-Edit). No account needed for a small daily
 *   quota per IP; a FREE Hugging Face token (HF_TOKEN) adds more. Never paid.
 * - LocalDiffusionProvider: our own engine in local-ai/server.py
 *   (LCM-Dreamshaper + ControlNet-Canny). Runs on the PC, unlimited, offline.
 * - FailoverImageProvider: tries each provider; quota/overload errors put a
 *   provider on a short cooldown so the next request goes straight to one that works.
 */
import sharp from "sharp";
import { safeFetch } from "@/lib/safe-fetch";
import type { ImageProvider, ImageRequest, ImageResult, ProviderInfo } from "../types";

const EDIT_CAPS = { structuredOutput: false, imageInput: true, multipleReferenceImages: 0, imageEditing: true, maskEditing: false, imageGeneration: true, maxInputImagePx: 1024 };

/** A known, verified Space with its Gradio endpoint and argument layout. */
export type SpaceSpec = {
  id: string;
  host: string; // e.g. black-forest-labs-flux-1-kontext-dev.hf.space
  label: string;
  model: string;
  /** Builds the Gradio `data` array from the uploaded file and the prompt. */
  args: (file: Record<string, unknown>, prompt: string, seed: number) => unknown[];
};

export const KNOWN_SPACES: SpaceSpec[] = [
  {
    id: "hf-flux-kontext",
    host: "black-forest-labs-flux-1-kontext-dev.hf.space",
    label: "FLUX.1 Kontext (Hugging Face free GPU)",
    model: "black-forest-labs/FLUX.1-Kontext-dev",
    args: (file, prompt, seed) => [file, prompt, seed, false, 2.5, 24],
  },
  {
    id: "hf-qwen-edit-fast",
    host: "multimodalart-qwen-image-edit-fast.hf.space",
    label: "Qwen-Image-Edit (Hugging Face free GPU)",
    model: "Qwen/Qwen-Image-Edit (fast)",
    args: (file, prompt, seed) => [file, prompt, seed, false, 1.0, 8, false],
  },
];

/** Error that means "this provider can't serve right now; try the next one". */
export class ProviderUnavailableError extends Error {
  constructor(message: string, public cooldownMs = 10 * 60_000) {
    super(message);
  }
}

export class HfSpaceEditProvider implements ImageProvider {
  info: ProviderInfo;
  constructor(private spec: SpaceSpec, private cfg: { token?: string; timeoutMs: number }) {
    this.info = { id: spec.id, label: spec.label, model: spec.model, isMock: false, capabilities: EDIT_CAPS };
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { ...(this.cfg.token ? { authorization: `Bearer ${this.cfg.token}` } : {}), ...extra };
  }

  async render(req: ImageRequest): Promise<ImageResult> {
    if (!req.roomImageDataUri) throw new ProviderUnavailableError("needs a room photo", 0);
    const base = `https://${this.spec.host}`;
    const allowed = [this.spec.host];
    const bytes = Buffer.from(req.roomImageDataUri.split(",")[1] ?? "", "base64");

    // 1) upload the room photo to the Space's temp storage
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "room.jpg");
    const up = await safeFetch(`${base}/gradio_api/upload`, { allowedHosts: allowed, timeoutMs: 60_000, init: { method: "POST", body: form, headers: this.headers() } });
    if (!up.ok) throw new ProviderUnavailableError(`upload HTTP ${up.status}`);
    const path = ((await up.json()) as string[])[0];
    if (!path) throw new ProviderUnavailableError("upload returned no path");
    const file = { path, meta: { _type: "gradio.FileData" }, orig_name: "room.jpg", mime_type: "image/jpeg" };

    // 2) find the endpoint index and join the queue
    const cfgRes = await safeFetch(`${base}/config`, { allowedHosts: allowed, timeoutMs: 30_000, init: { headers: this.headers() } });
    if (!cfgRes.ok) throw new ProviderUnavailableError(`config HTTP ${cfgRes.status}`);
    const config = (await cfgRes.json()) as { dependencies: { id: number; api_name?: string }[] };
    const fn = config.dependencies.find((d) => d.api_name === "infer")?.id;
    if (fn === undefined) throw new ProviderUnavailableError("Space API changed (no /infer)", 60 * 60_000);
    const session = `dec${Math.random().toString(36).slice(2, 12)}`;
    const join = await safeFetch(`${base}/gradio_api/queue/join`, {
      allowedHosts: allowed,
      timeoutMs: 30_000,
      init: {
        method: "POST",
        headers: this.headers({ "content-type": "application/json" }),
        body: JSON.stringify({ data: this.spec.args(file, req.prompt, req.seed ?? 1), fn_index: fn, session_hash: session, event_data: null, trigger_id: null }),
      },
    });
    if (!join.ok) throw new ProviderUnavailableError(`queue HTTP ${join.status}`);

    // 3) read the server-sent events until the job completes
    const stream = await safeFetch(`${base}/gradio_api/queue/data?session_hash=${session}`, { allowedHosts: allowed, timeoutMs: this.cfg.timeoutMs, init: { headers: this.headers({ accept: "text/event-stream" }) } });
    if (!stream.ok || !stream.body) throw new ProviderUnavailableError(`stream HTTP ${stream.status}`);
    const text = await stream.text();
    let result: { url?: string; path?: string } | null = null;
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      let msg: { msg?: string; success?: boolean; output?: { error?: string; data?: unknown[] }; title?: string };
      try {
        msg = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      if (msg.msg !== "process_completed") continue;
      if (!msg.success) {
        const err = msg.output?.error ?? msg.title ?? "failed";
        // Quota errors: skip this Space for a while (quota refills over the day).
        throw new ProviderUnavailableError(`${this.spec.id}: ${err}`.slice(0, 200), /quota|limit/i.test(err) ? 30 * 60_000 : 5 * 60_000);
      }
      result = (msg.output?.data?.[0] ?? null) as { url?: string; path?: string } | null;
    }
    if (!result) throw new ProviderUnavailableError(`${this.spec.id}: no result`);
    const url = result.url ?? (result.path ? `${base}/gradio_api/file=${result.path}` : null);
    if (!url) throw new ProviderUnavailableError(`${this.spec.id}: no image url`);
    const img = await safeFetch(url, { allowedHosts: allowed, timeoutMs: 60_000, init: { headers: this.headers() } });
    if (!img.ok) throw new ProviderUnavailableError(`download HTTP ${img.status}`);
    const out = Buffer.from(await img.arrayBuffer());
    const meta = await sharp(out).metadata();
    if (!meta.format) throw new ProviderUnavailableError("invalid image returned");
    const jpg = await sharp(out).jpeg({ quality: 90 }).toBuffer();
    return { bytes: jpg, mime: "image/jpeg", fidelity: "room_edit", provider: this.spec.id, model: this.spec.model, referencesUsed: 1 };
  }
}

export class LocalDiffusionProvider implements ImageProvider {
  info: ProviderInfo;
  constructor(private cfg: { url: string; timeoutMs: number }) {
    this.info = { id: "local", label: "Local engine (LCM-Dreamshaper + ControlNet, on this PC)", model: "lcm-dreamshaper-v7+controlnet-canny", isMock: false, capabilities: EDIT_CAPS };
  }

  private host() {
    return new URL(this.cfg.url).hostname;
  }

  async available(): Promise<boolean> {
    try {
      const r = await safeFetch(`${this.cfg.url}/health`, { allowHttpHosts: [this.host()], timeoutMs: 2000 });
      return r.ok;
    } catch {
      return false;
    }
  }

  async render(req: ImageRequest): Promise<ImageResult> {
    if (!req.roomImageDataUri) throw new ProviderUnavailableError("needs a room photo", 0);
    if (!(await this.available())) throw new ProviderUnavailableError("local AI engine not running — start it in Settings → AI engine (desktop app)", 60_000);
    // SD-1.5 family works best near 512–768 px; keep aspect ratio, multiples of 8.
    const scale = 768 / Math.max(req.width, req.height);
    const width = Math.round((req.width * scale) / 8) * 8;
    const height = Math.round((req.height * scale) / 8) * 8;
    const res = await safeFetch(`${this.cfg.url}/render`, {
      allowHttpHosts: [this.host()],
      timeoutMs: this.cfg.timeoutMs,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          image_b64: req.roomImageDataUri,
          prompt: (req.descriptivePrompt ?? req.prompt).slice(0, 1500),
          width,
          height,
          seed: req.seed ?? 1,
          // harmonize: light touch that keeps the composed photo (and its edges) intact
          ...(req.mode === "harmonize" ? { strength: 0.35, control_scale: 1.0, control_end: 1.0, steps: 8, guidance: 1.5 } : {}),
        }),
      },
    });
    if (!res.ok) throw new ProviderUnavailableError(`local engine HTTP ${res.status}`, 60_000);
    const bytes = Buffer.from(await res.arrayBuffer());
    const jpg = await sharp(bytes).jpeg({ quality: 90 }).toBuffer();
    return { bytes: jpg, mime: "image/jpeg", fidelity: "room_edit", provider: "local", model: res.headers.get("x-model") ?? this.info.model, referencesUsed: 1 };
  }
}

/** Process-wide cooldowns so a quota-exhausted provider is skipped for a while. */
const cooldown = new Map<string, number>();

export class FailoverImageProvider implements ImageProvider {
  info: ProviderInfo;
  constructor(private providers: ImageProvider[]) {
    const first = providers[0];
    this.info = {
      id: "auto",
      label: `Auto (${providers.map((p) => p.info.id).join(" → ")})`,
      model: "auto",
      isMock: providers.every((p) => p.info.isMock),
      capabilities: first?.info.capabilities ?? EDIT_CAPS,
    };
  }

  async render(req: ImageRequest): Promise<ImageResult> {
    const errors: string[] = [];
    const now = Date.now();
    const ready = this.providers.filter((p) => (cooldown.get(p.info.id) ?? 0) <= now);
    // If everything is cooling down, try them all anyway rather than fail.
    for (const p of ready.length ? ready : this.providers) {
      // Text-only providers can't use the photo; only use them as the very last resort.
      try {
        const out = await p.render(req);
        cooldown.delete(p.info.id);
        return { ...out, tried: errors } as ImageResult;
      } catch (e) {
        const msg = (e as Error).message;
        errors.push(`${p.info.id}: ${msg.slice(0, 140)}`);
        const ms = e instanceof ProviderUnavailableError ? e.cooldownMs : 2 * 60_000;
        if (ms > 0) cooldown.set(p.info.id, Date.now() + ms);
      }
    }
    throw new Error(`All free image providers failed — ${errors.join(" | ")}`);
  }
}

/**
 * Multi-reference photo render (founder-approved PoC, 2026-12-21): FLUX.2-klein-4B on its official free Hugging Face
 * Space. Image 1 = the client's room photo, images 2… = the merchant's authentic product photos. The model redraws
 * each product in 3-D with the room's perspective, light and shadows. Uses the owner's server-side HF token (never sent
 * to the browser). Free account quota ≈ 5 GPU-minutes a day (≈ 15 s per image).
 */
export const KLEIN_SPACE = { id: "hf-flux2-klein-4b", host: "black-forest-labs-flux-2-klein-4b.hf.space", model: "black-forest-labs/FLUX.2-klein-4B" };
export const KLEIN_MAX_REFS = 5;

export class Flux2KleinReferenceProvider implements ImageProvider {
  info: ProviderInfo;
  constructor(private cfg: { token?: string; timeoutMs: number; host?: string }) {
    this.info = {
      id: KLEIN_SPACE.id, label: "FLUX.2-klein-4B (Hugging Face free GPU)", model: KLEIN_SPACE.model, isMock: false,
      capabilities: { ...EDIT_CAPS, multipleReferenceImages: KLEIN_MAX_REFS },
    };
  }
  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { ...(this.cfg.token ? { authorization: `Bearer ${this.cfg.token}` } : {}), ...extra };
  }

  async render(req: ImageRequest): Promise<ImageResult> {
    if (!req.roomImageDataUri) throw new ProviderUnavailableError("needs a room photo", 0);
    const refs = req.referenceImages ?? [];
    if (refs.length > KLEIN_MAX_REFS) throw new ProviderUnavailableError(`at most ${KLEIN_MAX_REFS} product photos per call`, 0);
    const host = this.cfg.host ?? KLEIN_SPACE.host;
    const base = `https://${host}`;
    const allowed = [host];
    const form = new FormData();
    [req.roomImageDataUri, ...refs].forEach((uri, i) => {
      const bytes = Buffer.from(uri.split(",")[1] ?? "", "base64");
      form.append("files", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), `img${i}.jpg`);
    });
    const up = await safeFetch(`${base}/gradio_api/upload`, { allowedHosts: allowed, timeoutMs: 60_000, init: { method: "POST", body: form, headers: this.headers() } });
    if (!up.ok) throw new ProviderUnavailableError(`upload HTTP ${up.status}`);
    const paths = (await up.json()) as string[];
    if (paths.length !== refs.length + 1) throw new ProviderUnavailableError("upload returned the wrong number of files");
    const gallery = paths.map((path, i) => ({ image: { path, meta: { _type: "gradio.FileData" }, orig_name: `img${i}.jpg`, mime_type: "image/jpeg" }, caption: null }));

    const cfgRes = await safeFetch(`${base}/config`, { allowedHosts: allowed, timeoutMs: 30_000, init: { headers: this.headers() } });
    if (!cfgRes.ok) throw new ProviderUnavailableError(`config HTTP ${cfgRes.status}`);
    const config = (await cfgRes.json()) as { dependencies: { id: number; api_name?: string }[] };
    const fn = config.dependencies.find((d) => d.api_name === "infer")?.id;
    if (fn === undefined) throw new ProviderUnavailableError("Space API changed (no /infer)", 60 * 60_000);
    // Output size: the room's aspect ratio, longest side 1024, multiples of 16.
    const s = 1024 / Math.max(req.width, req.height);
    const width = Math.round((req.width * s) / 16) * 16;
    const height = Math.round((req.height * s) / 16) * 16;
    const session = `dec${Math.random().toString(36).slice(2, 12)}`;
    const data = [req.prompt, gallery, "Distilled (4 steps)", req.seed ?? 7, false, width, height, 4, 1.0, false];
    const join = await safeFetch(`${base}/gradio_api/queue/join`, {
      allowedHosts: allowed, timeoutMs: 30_000,
      init: { method: "POST", headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify({ data, fn_index: fn, session_hash: session, event_data: null, trigger_id: null }) },
    });
    if (!join.ok) throw new ProviderUnavailableError(`queue HTTP ${join.status}`);
    const stream = await safeFetch(`${base}/gradio_api/queue/data?session_hash=${session}`, { allowedHosts: allowed, timeoutMs: this.cfg.timeoutMs, init: { headers: this.headers({ accept: "text/event-stream" }) } });
    if (!stream.ok || !stream.body) throw new ProviderUnavailableError(`stream HTTP ${stream.status}`);
    const out = parseGradioResult(await stream.text(), KLEIN_SPACE.id);
    const url = out.url ?? (out.path ? `${base}/gradio_api/file=${out.path}` : null);
    if (!url) throw new ProviderUnavailableError(`${KLEIN_SPACE.id}: no image url`);
    const img = await safeFetch(url, { allowedHosts: allowed, timeoutMs: 60_000, init: { headers: this.headers() } });
    if (!img.ok) throw new ProviderUnavailableError(`download HTTP ${img.status}`);
    const buf = Buffer.from(await img.arrayBuffer());
    if (!(await sharp(buf).metadata()).format) throw new ProviderUnavailableError("invalid image returned");
    const jpg = await sharp(buf).jpeg({ quality: 90 }).toBuffer();
    return { bytes: jpg, mime: "image/jpeg", fidelity: "reference_edit", provider: KLEIN_SPACE.id, model: KLEIN_SPACE.model, referencesUsed: refs.length };
  }
}

/** Reads a Gradio SSE transcript; returns the first output image (plain image, gallery or tuple). Exported for tests. */
export function parseGradioResult(text: string, id: string): { url?: string; path?: string } {
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let msg: { msg?: string; success?: boolean; output?: { error?: string; data?: unknown[] }; title?: string };
    try {
      msg = JSON.parse(line.slice(5));
    } catch {
      continue;
    }
    if (msg.msg !== "process_completed") continue;
    if (!msg.success) {
      const err = msg.output?.error ?? msg.title ?? "failed";
      const quota = /quota|limit/i.test(err);
      throw new ProviderUnavailableError(`${id}: ${quota ? "free GPU quota used up — " : ""}${err}`.slice(0, 240), quota ? 30 * 60_000 : 5 * 60_000);
    }
    let v: unknown = msg.output?.data?.[0];
    while (Array.isArray(v)) v = v[0];
    if (v && typeof v === "object" && "image" in v) v = (v as { image: unknown }).image;
    if (v && typeof v === "object") return v as { url?: string; path?: string };
  }
  throw new ProviderUnavailableError(`${id}: no result`);
}
