/**
 * Server-side environment configuration, validated once at startup.
 *
 * Everything is optional for local zero-cost mode. In production
 * (NODE_ENV=production) a missing AUTH_SECRET or AI_MODE=mock fails loudly.
 * Change provider choices here via .env.local — never in code.
 */
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().default("postgres://postgres:postgres@127.0.0.1:54329/postgres"),
  AUTH_SECRET: z.string().default("dev-only-insecure-secret-change-me"),
  STORAGE_DIR: z.string().default("./storage"),
  AI_MODE: z.enum(["auto", "mock"]).default("auto"),
  LLM_BASE_URL: z.string().optional().default(""),
  LLM_API_KEY: z.string().optional().default(""),
  LLM_MODEL: z.string().optional().default(""),
  LLM_VISION: z.string().optional().default("true"),
  /** LLM_MODE=auto uses LLM_* if set, else the free keyless Pollinations text API, else rules. */
  LLM_MODE: z.enum(["auto", "rules"]).default("auto"),
  /** auto = free failover chain (see registry.ts). Or pin one provider. */
  IMAGE_PROVIDER: z.enum(["auto", "hf-space", "local", "pollinations-anon", "pollinations", "mock", "none"]).default("auto"),
  /** Optional FREE Hugging Face token (huggingface.co/settings/tokens, "read") — more free GPU quota. */
  HF_TOKEN: z.string().optional().default(""),
  /** Local image engine started by `pnpm ai:local` (local-ai/server.py). */
  LOCAL_AI_URL: z.string().default("http://127.0.0.1:7861"),
  /** Local refinement pass timeout (CPU passes take 1–3 min; a GPU takes seconds). */
  /** Real-product renders in 3-D (reconstructed catalog meshes, real camera/light/shadows) when the local engine
   *  and Chromium are available; "off" = always the 2-D preview. */
  RENDER_3D: z.enum(["auto", "off"]).default("auto"),
  LOCAL_AI_REFINE_TIMEOUT_MS: z.coerce.number().int().default(900000),
  POLLINATIONS_API_KEY: z.string().optional().default(""),
  /** Any OpenAI-compatible images/edits API (e.g. https://gen.pollinations.ai/v1, or a paid provider later). */
  IMAGE_API_BASE_URL: z.string().optional().default(""),
  IMAGE_API_KEY: z.string().optional().default(""),
  IMAGE_API_MODEL: z.string().optional().default(""),
  POLLINATIONS_IMAGE_MODEL: z.string().default("black-forest-labs/flux.2-klein-4b"),
  GENERATION_CREDIT_COST: z.coerce.number().int().min(0).default(1),
  FREE_PLAN_MONTHLY_CREDITS: z.coerce.number().int().min(0).default(30),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  AI_TIMEOUT_MS: z.coerce.number().int().default(300000),
  /** AI pictures per render at most: the first one plus corrections (each uses the free daily quota). */
  AI_MAX_GENERATIONS: z.coerce.number().int().min(1).max(4).default(2),
  /** Online test: at most this many designs + pictures in 24 hours, per person and for everybody together (0 = no limit). */
  DAILY_JOBS_PER_USER: z.coerce.number().int().min(0).default(0),
  DAILY_JOBS_TOTAL: z.coerce.number().int().min(0).default(0),
  /** Comma-separated emails that become platform admins when they sign up. */
  ADMIN_EMAILS: z.string().optional().default(""),
});

export type ServerEnv = z.infer<typeof schema>;

let cached: ServerEnv | null = null;

export function env(): ServerEnv {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error("Invalid environment configuration: " + parsed.error.message);
  }
  const e = parsed.data;
  if (e.NODE_ENV === "production") {
    if (e.AUTH_SECRET.startsWith("dev-only")) throw new Error("AUTH_SECRET must be set in production");
    if (e.AI_MODE === "mock" || e.IMAGE_PROVIDER === "mock") throw new Error("Mock AI providers are not allowed in production");
  }
  cached = e;
  return e;
}
