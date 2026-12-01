/**
 * Text/vision provider for any OpenAI-compatible chat-completions API.
 * Free options verified for the prototype:
 *  - Pollinations (free account key)  https://gen.pollinations.ai/v1
 *  - Gemini free tier (AI Studio key) https://generativelanguage.googleapis.com/v1beta/openai
 *  - Ollama / LM Studio on the founder's PC (no key, http://127.0.0.1)
 */
import { safeFetch } from "@/lib/safe-fetch";
import type { JsonRequest, ProviderInfo, TextAIProvider } from "../types";

type Msg = { role: "system" | "user"; content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] };

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : text;
  const start = body.search(/[{[]/);
  const end = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
  if (start < 0 || end < start) throw new Error("Model returned no JSON");
  return JSON.parse(body.slice(start, end + 1));
}

export class OpenAICompatibleProvider implements TextAIProvider {
  info: ProviderInfo;
  constructor(private cfg: { baseUrl: string; apiKey: string; model: string; vision: boolean; timeoutMs: number }) {
    const host = new URL(cfg.baseUrl).hostname;
    this.info = {
      id: `openai-compatible:${host}`,
      label: host,
      model: cfg.model,
      isMock: false,
      capabilities: { structuredOutput: true, imageInput: cfg.vision, multipleReferenceImages: cfg.vision ? 4 : 0, imageEditing: false, maskEditing: false, imageGeneration: false, maxInputImagePx: 1536 },
    };
  }

  async generateJSON<T>(req: JsonRequest<T>): Promise<T> {
    const userContent: Msg["content"] =
      req.images?.length && this.cfg.vision
        ? [{ type: "text", text: req.user }, ...req.images.map((url) => ({ type: "image_url" as const, image_url: { url } }))]
        : req.user;
    const messages: Msg[] = [
      { role: "system", content: `${req.system}\n\nRespond with ONLY a JSON object of this shape:\n${req.shapeHint}` },
      { role: "user", content: userContent },
    ];
    const url = new URL(this.cfg.baseUrl);
    const isLocal = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    let lastErr: unknown;
    // One retry: covers invalid JSON / transient 5xx without runaway cost.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await safeFetch(`${this.cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
          allowHttpHosts: isLocal ? [url.hostname] : undefined,
          timeoutMs: this.cfg.timeoutMs,
          init: {
            method: "POST",
            headers: { "content-type": "application/json", ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}) },
            body: JSON.stringify({ model: this.cfg.model, messages, response_format: { type: "json_object" }, max_tokens: req.maxTokens ?? 1800, temperature: 0.4 }),
          },
        });
        if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        const content = data.choices?.[0]?.message?.content ?? "";
        return req.schema.parse(extractJson(content));
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }
}
