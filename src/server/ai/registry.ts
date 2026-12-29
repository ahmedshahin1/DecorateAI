/**
 * Chooses concrete AI providers from configuration (.env.local).
 *
 * Text / vision (LLM_MODE=auto):
 *   1. LLM_BASE_URL + LLM_MODEL if set (Pollinations key, Gemini free tier, Ollama…)
 *   2. otherwise the FREE keyless Pollinations text API (text only, ≤16k chars)
 *   3. any failure → the deterministic rules engine (pipeline/editing handle this)
 *
 * Images (IMAGE_PROVIDER=auto) — a failover chain of FREE providers that use the room photo:
 *   Pollinations edit (only if a free key is set) → FLUX Kontext Space → Qwen-Image-Edit Spaces
 *   → local engine (pnpm ai:local) → keyless Pollinations text-to-image (last resort, labelled)
 *
 * There is no paid provider anywhere in this file, so nothing can fall back to one.
 */
import { env } from "@/config/env";
import { OpenAICompatibleProvider } from "./providers/openai-compatible";
import { DemoCompositeProvider, OpenAIImageEditProvider, PollinationsAnonProvider, PollinationsEditProvider } from "./providers/image";
import { FailoverImageProvider, Flux2KleinReferenceProvider, HfSpaceEditProvider, KNOWN_SPACES, LocalDiffusionProvider } from "./providers/free-image";
import type { ImageProvider, TextAIProvider } from "./types";

/*
 * Room photos and project text stay on this computer until the person who uses them allows online AI (off by default):
 * in the workspace the first time a picture is made, or in Settings. The permission belongs to one account; another
 * account on the same installation is asked again. While it is off, the planner is the local rules engine (or an
 * LLM_BASE_URL on this computer) and the only image provider is the local engine. ONLINE_AI=on (hosted website) lets
 * the planner use the free text service for everyone, but never sends anybody's room photo without their own yes.
 */
let onlineConsent = false;
const operatorOn = () => process.env.ONLINE_AI === "on" && process.env.DECORATE_DESKTOP !== "1";
export function onlineAIAllowed(): boolean {
  return operatorOn() || onlineConsent;
}
/** Room photos: only with the person's own permission. */
export const photosAllowed = () => onlineConsent;
export const consentKey = (userId: string) => `online_ai:${userId}`;
/**
 * Online image service credentials entered by the owner in Settings (server-side only; never sent to the browser).
 * - hfToken: a FREE Hugging Face access token — raises the daily free GPU quota of the public editing Spaces.
 * - imageApi: any OpenAI-compatible `/v1/images/edits` service (Pollinations with a free account key today; a paid
 *   provider later — a configuration change, not a code change).
 */
export type AiServices = { hfToken?: string; imageApi?: { baseUrl: string; apiKey: string; model: string; maxRefs?: number } };
let services: AiServices = {};
/**
 * Loads this person's permission and the owner's services; call it right before choosing providers, with the account the
 * request or job belongs to. Without an account nothing is allowed.
 */
export async function syncOnlineConsent(userId: string | null): Promise<boolean> {
  const { getSetting } = await import("@/server/services/app-settings");
  services = await getSetting<AiServices>("ai_services", {}).catch(() => ({}));
  type Consent = { allowed?: boolean; by?: string };
  // Until 2026-12-29 there was one permission per installation; it still counts for the account that gave it.
  const own = userId ? await getSetting<Consent | null>(consentKey(userId), null) : null, old = userId && !own ? await getSetting<Consent>("online_ai", {}) : null;
  onlineConsent = own ? own.allowed === true : old?.allowed === true && old.by === userId;
  return onlineAIAllowed();
}
const hfToken = () => services.hfToken || env().HF_TOKEN || undefined;
function imageApi(): AiServices["imageApi"] | null {
  const e = env();
  if (services.imageApi?.baseUrl && services.imageApi.apiKey && services.imageApi.model) return services.imageApi;
  if (e.IMAGE_API_BASE_URL && e.IMAGE_API_KEY && e.IMAGE_API_MODEL) return { baseUrl: e.IMAGE_API_BASE_URL, apiKey: e.IMAGE_API_KEY, model: e.IMAGE_API_MODEL };
  if (e.POLLINATIONS_API_KEY) return { baseUrl: "https://gen.pollinations.ai/v1", apiKey: e.POLLINATIONS_API_KEY, model: e.POLLINATIONS_IMAGE_MODEL };
  return null;
}

/**
 * The image-editing service for the AI photo render (the default visualization): it receives the room photo with the
 * real product photos placed in it (and, when supported, each product photo as a separate reference) and returns a
 * realistic photo. Order: the configured images/edits API → free Hugging Face Spaces (token if given). Null when the
 * owner has not allowed online services — the app then says so; it never substitutes another kind of picture.
 */
export function getPhotoEditProvider(): ImageProvider | null {
  const e = env();
  if (e.AI_MODE === "mock" || e.IMAGE_PROVIDER === "mock") return new DemoCompositeProvider();
  if (!photosAllowed()) return null;
  const chain: ImageProvider[] = [];
  const api = imageApi();
  if (api) chain.push(new OpenAIImageEditProvider({ ...api, timeoutMs: e.AI_TIMEOUT_MS }));
  for (const spec of KNOWN_SPACES) chain.push(new HfSpaceEditProvider(spec, { token: hfToken(), timeoutMs: e.AI_TIMEOUT_MS }));
  return new FailoverImageProvider(chain);
}

/**
 * The multi-reference photo renderer (default AI photo): room photo + authentic product photos → FLUX.2-klein-4B on
 * the free Hugging Face Space, with the owner's server-side token. Null when online services are off or in tests.
 */
export function getReferenceRenderProvider(): ImageProvider | null {
  const e = env();
  if (e.AI_MODE === "mock" || e.IMAGE_PROVIDER === "mock" || process.env.REFERENCE_RENDER === "off") return null;
  if (!photosAllowed()) return null;
  return new Flux2KleinReferenceProvider({ token: hfToken(), timeoutMs: e.AI_TIMEOUT_MS });
}

/** Non-secret summary of the configured online services (Settings, diagnostics). */
export function describeServices() {
  const api = imageApi();
  return {
    online: onlineAIAllowed(),
    hfToken: hfToken() ? "set" : "none",
    imageApi: api ? { baseUrl: api.baseUrl, model: api.model, key: "set" } : null,
    reference: `FLUX.2-klein-4B (Hugging Face free GPU)${hfToken() ? " (token)" : " (no token)"}`,
    chain: [...(api ? [`${new URL(api.baseUrl).hostname} · ${api.model}`] : []), ...KNOWN_SPACES.map((s) => `${s.label}${hfToken() ? " (token)" : " (no token)"}`)],
  };
}
const isLoopbackUrl = (u: string) => {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(u).hostname);
  } catch {
    return false;
  }
};

/** The keyless free text service answers once per 45 s per network: use it at most once per design, and only where it adds something. */
export const freeTextTier = () => !(env().LLM_BASE_URL && env().LLM_MODEL);

export function getTextProvider(): TextAIProvider | null {
  const e = env();
  if (e.AI_MODE === "mock" || e.LLM_MODE === "rules") return null; // tests: deterministic rules engine
  if (!onlineAIAllowed() && !(e.LLM_BASE_URL && e.LLM_MODEL && isLoopbackUrl(e.LLM_BASE_URL))) return null; // local rules planner
  if (e.LLM_BASE_URL && e.LLM_MODEL) {
    return new OpenAICompatibleProvider({ baseUrl: e.LLM_BASE_URL, apiKey: e.LLM_API_KEY, model: e.LLM_MODEL, vision: e.LLM_VISION !== "false" && (photosAllowed() || isLoopbackUrl(e.LLM_BASE_URL)), timeoutMs: e.AI_TIMEOUT_MS });
  }
  return new OpenAICompatibleProvider({
    baseUrl: "https://text.pollinations.ai/openai",
    apiKey: "",
    model: "openai", // the keyless Classic tier's free model (1 reply / 45 s per network)
    vision: false,
    timeoutMs: 90_000,
    maxInputChars: 15_000,
    label: "Pollinations (free, no key)",
  });
}

function freeChain(): ImageProvider[] {
  const e = env();
  const chain: ImageProvider[] = [];
  if (e.POLLINATIONS_API_KEY) chain.push(new PollinationsEditProvider({ apiKey: e.POLLINATIONS_API_KEY, model: e.POLLINATIONS_IMAGE_MODEL, timeoutMs: e.AI_TIMEOUT_MS }));
  for (const spec of KNOWN_SPACES) chain.push(new HfSpaceEditProvider(spec, { token: hfToken(), timeoutMs: e.AI_TIMEOUT_MS }));
  chain.push(new LocalDiffusionProvider({ url: e.LOCAL_AI_URL, timeoutMs: e.AI_TIMEOUT_MS }));
  chain.push(new PollinationsAnonProvider({ timeoutMs: e.AI_TIMEOUT_MS }));
  return chain;
}

export function getImageProvider(): ImageProvider | null {
  const e = env();
  if (e.AI_MODE === "mock" || e.IMAGE_PROVIDER === "mock") return new DemoCompositeProvider();
  if (!photosAllowed() && e.IMAGE_PROVIDER !== "none") return new LocalDiffusionProvider({ url: e.LOCAL_AI_URL, timeoutMs: e.AI_TIMEOUT_MS });
  switch (e.IMAGE_PROVIDER) {
    case "none":
      return null;
    case "pollinations":
      if (!e.POLLINATIONS_API_KEY) throw new Error("IMAGE_PROVIDER=pollinations requires POLLINATIONS_API_KEY (free account at enter.pollinations.ai)");
      return new PollinationsEditProvider({ apiKey: e.POLLINATIONS_API_KEY, model: e.POLLINATIONS_IMAGE_MODEL, timeoutMs: e.AI_TIMEOUT_MS });
    case "pollinations-anon":
      return new PollinationsAnonProvider({ timeoutMs: e.AI_TIMEOUT_MS });
    case "hf-space":
      return new FailoverImageProvider(KNOWN_SPACES.map((s) => new HfSpaceEditProvider(s, { token: e.HF_TOKEN || undefined, timeoutMs: e.AI_TIMEOUT_MS })));
    case "local":
      return new LocalDiffusionProvider({ url: e.LOCAL_AI_URL, timeoutMs: e.AI_TIMEOUT_MS });
    default:
      return new FailoverImageProvider(freeChain());
  }
}

/** Public, non-secret description of the active AI setup (shown in the UI). */
export function describeAIMode() {
  const text = getTextProvider();
  let image: ImageProvider | null = null;
  let imageError: string | null = null;
  try {
    image = getImageProvider();
  } catch (e) {
    imageError = (e as Error).message;
  }
  return {
    planner: text ? `AI: ${text.info.model} · ${text.info.label} (rules as backup)` : onlineAIAllowed() ? "Rules-based planner" : "Rules-based planner (on this computer; online AI is off in Settings)",
    online: onlineAIAllowed(),
    vision: text?.info.capabilities.imageInput ? "enabled" : "off",
    image: image ? (image.info.id === "auto" ? "Free AI chain (FLUX Kontext / Qwen Edit / local engine)" : image.info.label) : imageError ?? "disabled",
    imageMode: image?.info.isMock ? "demo" : image?.info.capabilities.imageEditing ? "room_edit" : image ? "text_only" : "none",
    isMock: env().AI_MODE === "mock" || !!image?.info.isMock,
  };
}
