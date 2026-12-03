/**
 * Image providers.
 *
 * - PollinationsEditProvider (free account key): sends the ROOM PHOTO plus
 *   real PRODUCT PHOTOS as references to an image-editing model. This is the
 *   only mode that tries to preserve the room and the products' look.
 * - PollinationsAnonProvider (no key at all): text-to-image only. The room
 *   photo is NOT used, so results are labelled "concept from text only".
 * - DemoCompositeProvider: deterministic local composite for tests/CI.
 *   Clearly marked DEMO; never allowed in production (see env.ts).
 */
import sharp from "sharp";
import { safeFetch } from "@/lib/safe-fetch";
import type { ImageProvider, ImageRequest, ImageResult, ProviderInfo } from "../types";
import { ProviderUnavailableError } from "./free-image";

const NO_CAPS = { structuredOutput: false, imageInput: false, multipleReferenceImages: 0, imageEditing: false, maskEditing: false, imageGeneration: true, maxInputImagePx: 0 };

export class PollinationsEditProvider implements ImageProvider {
  info: ProviderInfo;
  constructor(private cfg: { apiKey: string; model: string; timeoutMs: number }) {
    this.info = {
      id: "pollinations",
      label: "Pollinations (reference-image editing)",
      model: cfg.model,
      isMock: false,
      // flux.2-klein-4b lists up to 10 reference images; no mask support.
      capabilities: { ...NO_CAPS, imageInput: true, multipleReferenceImages: 9, imageEditing: true },
    };
  }

  async render(req: ImageRequest): Promise<ImageResult> {
    if (!req.roomImageDataUri) throw new Error("Room photo required for reference editing");
    const refs = (req.referenceImageUrls ?? []).slice(0, this.info.capabilities.multipleReferenceImages);
    const images = [{ image_url: req.roomImageDataUri }, ...refs.map((u) => ({ image_url: u }))];
    const res = await safeFetch("https://gen.pollinations.ai/v1/images/edits", {
      allowedHosts: ["gen.pollinations.ai"],
      timeoutMs: this.cfg.timeoutMs,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({ model: this.cfg.model, prompt: req.prompt, image: images, size: `${req.width}x${req.height}`, response_format: "b64_json", seed: req.seed }),
      },
    });
    if (!res.ok) throw new Error(`Image provider HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { data?: { b64_json?: string; url?: string }[] };
    const b64 = data.data?.[0]?.b64_json;
    if (!b64) throw new Error("Image provider returned no image");
    const bytes = Buffer.from(b64, "base64");
    await sharp(bytes).metadata(); // verify it is a real image
    return { bytes, mime: "image/png", fidelity: "reference_edit", provider: this.info.id, model: this.cfg.model, referencesUsed: images.length };
  }
}

export class PollinationsAnonProvider implements ImageProvider {
  info: ProviderInfo = {
    id: "pollinations-anon",
    label: "Pollinations keyless (text-to-image only)",
    model: "default",
    isMock: false,
    capabilities: NO_CAPS,
  };
  constructor(private cfg: { timeoutMs: number }) {}

  async render(req: ImageRequest): Promise<ImageResult> {
    // Text-to-image cannot blend an existing photo; let the chain move on without a cooldown.
    if (req.mode === "harmonize") throw new ProviderUnavailableError("text-only provider cannot blend a photo", 0);
    const prompt = req.prompt.slice(0, 1200);
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${req.width}&height=${req.height}&nologo=true&seed=${req.seed ?? 1}`;
    // Keyless tier: ~1 image / 45 s per IP and sometimes at capacity. Wait as instructed, max 3 tries.
    let res: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await safeFetch(url, { allowedHosts: ["image.pollinations.ai"], timeoutMs: this.cfg.timeoutMs });
      if (res.ok) break;
      const body = await res.text();
      if (![402, 429, 503].includes(res.status) || attempt === 2) throw new Error(`Image provider HTTP ${res.status}: ${body.slice(0, 200)}`);
      const wait = Math.min(60, Number(body.match(/Retry after (\d+)s/i)?.[1] ?? 20) + 2);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
    const bytes = Buffer.from(await res!.arrayBuffer());
    const meta = await sharp(bytes).metadata();
    if (!meta.format) throw new Error("Image provider returned invalid image");
    return { bytes, mime: `image/${meta.format === "jpeg" ? "jpeg" : meta.format}`, fidelity: "text_only_concept", provider: this.info.id, model: "default", referencesUsed: 0 };
  }
}

/** Test/CI only: room photo with a visible DEMO banner. Not an AI render. */
export class DemoCompositeProvider implements ImageProvider {
  info: ProviderInfo = { id: "mock", label: "Demo composite (not AI)", model: "none", isMock: true, capabilities: { ...NO_CAPS, imageInput: true } };

  async render(req: ImageRequest): Promise<ImageResult> {
    const base = req.roomImageDataUri
      ? sharp(Buffer.from(req.roomImageDataUri.split(",")[1] ?? "", "base64")).resize(req.width, req.height, { fit: "cover" })
      : sharp({ create: { width: req.width, height: req.height, channels: 3, background: "#d9d2c5" } });
    const banner = Buffer.from(
      `<svg width="${req.width}" height="64"><rect width="100%" height="100%" fill="#1f1d1a" opacity="0.85"/><text x="24" y="42" font-size="28" font-family="sans-serif" fill="#fff">DEMO OUTPUT — not an AI render</text></svg>`,
    );
    const bytes = await base.composite([{ input: banner, gravity: "south" }]).jpeg({ quality: 85 }).toBuffer();
    return { bytes, mime: "image/jpeg", fidelity: "demo_composite", provider: "mock", model: "none", referencesUsed: 0 };
  }
}
