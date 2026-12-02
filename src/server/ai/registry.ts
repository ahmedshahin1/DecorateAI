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
import { DemoCompositeProvider, PollinationsAnonProvider, PollinationsEditProvider } from "./providers/image";
import { FailoverImageProvider, HfSpaceEditProvider, KNOWN_SPACES, LocalDiffusionProvider } from "./providers/free-image";
import type { ImageProvider, TextAIProvider } from "./types";

export function getTextProvider(): TextAIProvider | null {
  const e = env();
  if (e.AI_MODE === "mock" || e.LLM_MODE === "rules") return null; // tests: deterministic rules engine
  if (e.LLM_BASE_URL && e.LLM_MODEL) {
    return new OpenAICompatibleProvider({ baseUrl: e.LLM_BASE_URL, apiKey: e.LLM_API_KEY, model: e.LLM_MODEL, vision: e.LLM_VISION !== "false", timeoutMs: e.AI_TIMEOUT_MS });
  }
  return new OpenAICompatibleProvider({
    baseUrl: "https://text.pollinations.ai/openai",
    apiKey: "",
    model: "openai-fast",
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
  for (const spec of KNOWN_SPACES) chain.push(new HfSpaceEditProvider(spec, { token: e.HF_TOKEN || undefined, timeoutMs: e.AI_TIMEOUT_MS }));
  chain.push(new LocalDiffusionProvider({ url: e.LOCAL_AI_URL, timeoutMs: e.AI_TIMEOUT_MS }));
  chain.push(new PollinationsAnonProvider({ timeoutMs: e.AI_TIMEOUT_MS }));
  return chain;
}

export function getImageProvider(): ImageProvider | null {
  const e = env();
  if (e.AI_MODE === "mock" || e.IMAGE_PROVIDER === "mock") return new DemoCompositeProvider();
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
    planner: text ? `AI: ${text.info.model} · ${text.info.label} (rules as backup)` : "Rules-based planner",
    vision: text?.info.capabilities.imageInput ? "enabled" : "off",
    image: image ? (image.info.id === "auto" ? "Free AI chain (FLUX Kontext / Qwen Edit / local engine)" : image.info.label) : imageError ?? "disabled",
    imageMode: image?.info.isMock ? "demo" : image?.info.capabilities.imageEditing ? "room_edit" : image ? "text_only" : "none",
    isMock: env().AI_MODE === "mock" || !!image?.info.isMock,
  };
}
