/**
 * Chooses concrete AI providers from configuration (.env.local).
 *
 *   LLM_BASE_URL + LLM_MODEL set  -> OpenAI-compatible LLM (Pollinations / Gemini / Ollama)
 *   otherwise                     -> null: the rules engine is used, and the UI says so
 *   IMAGE_PROVIDER                -> pollinations | pollinations-anon | mock | none
 *
 * There is no automatic fallback to any paid provider.
 */
import { env } from "@/config/env";
import { OpenAICompatibleProvider } from "./providers/openai-compatible";
import { DemoCompositeProvider, PollinationsAnonProvider, PollinationsEditProvider } from "./providers/image";
import type { ImageProvider, TextAIProvider } from "./types";

export function getTextProvider(): TextAIProvider | null {
  const e = env();
  if (e.AI_MODE === "mock") return null; // tests: deterministic rules engine
  if (!e.LLM_BASE_URL || !e.LLM_MODEL) return null;
  return new OpenAICompatibleProvider({ baseUrl: e.LLM_BASE_URL, apiKey: e.LLM_API_KEY, model: e.LLM_MODEL, vision: e.LLM_VISION !== "false", timeoutMs: e.AI_TIMEOUT_MS });
}

export function getImageProvider(): ImageProvider | null {
  const e = env();
  if (e.AI_MODE === "mock" || e.IMAGE_PROVIDER === "mock") return new DemoCompositeProvider();
  if (e.IMAGE_PROVIDER === "none") return null;
  if (e.IMAGE_PROVIDER === "pollinations") {
    if (!e.POLLINATIONS_API_KEY) throw new Error("IMAGE_PROVIDER=pollinations requires POLLINATIONS_API_KEY (free account at enter.pollinations.ai)");
    return new PollinationsEditProvider({ apiKey: e.POLLINATIONS_API_KEY, model: e.POLLINATIONS_IMAGE_MODEL, timeoutMs: e.AI_TIMEOUT_MS });
  }
  return new PollinationsAnonProvider({ timeoutMs: e.AI_TIMEOUT_MS });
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
    planner: text ? `LLM: ${text.info.model} via ${text.info.label}` : "Rules-based planner (no LLM configured)",
    vision: text?.info.capabilities.imageInput ? "enabled" : "off",
    image: image ? image.info.label : imageError ?? "disabled",
    imageMode: image?.info.capabilities.imageEditing ? "reference_edit" : image?.info.isMock ? "demo" : image ? "text_only" : "none",
    isMock: env().AI_MODE === "mock" || !!image?.info.isMock,
  };
}
