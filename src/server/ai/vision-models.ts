/**
 * Local vision models (all free, run on CPU through transformers.js/onnxruntime,
 * downloaded once into the models folder, released after a minute idle):
 *
 *   detector  Grounding DINO tiny  (Apache-2.0) — "find a side table in this photo"
 *   sam       Segment Anything ViT-B (Apache-2.0) — exact mask of ONE object from points
 *   depth     Depth Anything V2 small (Apache-2.0) — relative depth of the room photo
 *
 * Each loader is lazy so the web server never loads them; only the worker does.
 */
import { join, resolve } from "node:path";

/* eslint-disable @typescript-eslint/no-explicit-any -- transformers.js is an optional, lazily loaded module */
type Loaded = { value: Promise<any>; timer: NodeJS.Timeout | null };
const cache = new Map<string, Loaded>();
const IDLE_MS = 90_000;

export const modelsDir = () => resolve(process.env.LOCAL_AI_MODELS_DIR || join(process.env.LOCAL_AI_DATA_DIR || ".data", "models"));

/** Small models shipped with the app (vision/README.md): depth for the room, dense features for checking pictures. */
export const visionDir = () => resolve(process.env.VISION_DIR || join(process.cwd(), "vision"));

export async function tf(): Promise<any> {
  const t = await import("@huggingface/transformers");
  t.env.localModelPath = visionDir();
  t.env.cacheDir = join(modelsDir(), "transformers");
  // Models are installed only by the optional 3-D engine setup (verified downloads, the owner's choice); they are never
  // downloaded behind the user's back. Without them the room analysis uses its built-in heuristics.
  t.env.allowRemoteModels = process.env.LOCAL_AI_ALLOW_MODEL_DOWNLOADS === "1";
  return t;
}

/** Loads (or reuses) a model; disposes it after IDLE_MS without use. */
async function lazy(key: string, load: () => Promise<any>, dispose: (v: any) => Promise<void> | void): Promise<any> {
  let entry = cache.get(key);
  if (!entry) {
    entry = { value: load().catch((e) => { cache.delete(key); throw e; }), timer: null };
    cache.set(key, entry);
  }
  if (entry.timer) clearTimeout(entry.timer);
  const e = entry;
  e.timer = setTimeout(async () => {
    cache.delete(key);
    try {
      await dispose(await e.value);
    } catch {
      /* already gone */
    }
  }, IDLE_MS);
  e.timer.unref?.();
  return entry.value;
}

/**
 * onnxruntime defaults keep a growing memory arena per input shape. Every product photo has a different shape,
 * so memory climbed by gigabytes per photo (OOM on 16 GB). Without the arena memory is returned after each run.
 */
const LEAN = { enableCpuMemArena: false, enableMemPattern: false, executionMode: "sequential" as const };

export const detectorModel = () =>
  lazy(
    "detector",
    async () => {
      return (await tf()).pipeline("zero-shot-object-detection", "onnx-community/grounding-dino-tiny-ONNX", { dtype: "q8", session_options: LEAN });
    },
    (p) => p?.dispose?.(),
  );

export const samModel = () =>
  lazy(
    "sam",
    async () => {
      const t = await tf();
      const [model, processor] = await Promise.all([t.SamModel.from_pretrained("Xenova/sam-vit-base", { dtype: "fp32", session_options: LEAN }), t.AutoProcessor.from_pretrained("Xenova/sam-vit-base")]);
      return { model, processor };
    },
    (v) => v?.model?.dispose?.(),
  );

export const depthModel = () => lazy("depth", async () => (await tf()).pipeline("depth-estimation", "onnx-community/depth-anything-v2-small", { dtype: "q8", session_options: LEAN }), (p) => p?.dispose?.());

/** Frees a loaded model now (instead of after the idle timeout). */
export async function releaseModel(key: "detector" | "sam" | "depth") {
  const e = cache.get(key);
  if (!e) return;
  cache.delete(key);
  if (e.timer) clearTimeout(e.timer);
  try {
    const v = await e.value;
    await (key === "sam" ? v?.model?.dispose?.() : v?.dispose?.());
  } catch {
    /* already gone */
  }
}

/** Warm the model files in the background (first-run download), one at a time, without keeping them in memory. */
export async function prefetchVisionModels(log: (m: string) => void = () => {}) {
  for (const [name, key, load] of [["detector", "detector", detectorModel], ["segmenter", "sam", samModel], ["depth", "depth", depthModel]] as const) {
    try {
      await load();
      await releaseModel(key);
      log(`[vision] ${name} model ready`);
    } catch (e) {
      log(`[vision] ${name} model download will retry later: ${(e as Error).message}`);
    }
  }
}
