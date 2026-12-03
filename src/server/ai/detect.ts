/**
 * Open-vocabulary object detection (Grounding DINO tiny, Apache-2.0, ONNX via
 * transformers.js on onnxruntime-node — CPU, no Python, ~204 MB once).
 *
 * Used to (1) find the ONE product instance in a catalog photo that shows several
 * pieces or a whole room, and (2) understand the client's room photo (doors,
 * windows, existing furniture) so products are placed on free floor.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { env as appEnv } from "@/config/env";

export type Box = { xmin: number; ymin: number; xmax: number; ymax: number };
export type Detection = { label: string; score: number; box: Box };

/** What to look for in a product photo, per design role. */
export const ROLE_QUERY: Record<string, string> = {
  coffee_table: "a coffee table", side_table: "a side table", dining_table: "a dining table", console: "a console table",
  counter: "a counter", seating: "a chair", floor_lamp: "a floor lamp", table_lamp: "a table lamp", pendant_light: "a pendant lamp",
  lighting: "a lamp", wall_light: "a wall lamp", planter: "a plant pot", fountain: "a fountain", sink: "a sink", bathroom: "a sink",
  mirror: "a mirror", wall_art: "a wall art piece", decor: "a vase", fireplace: "a fireplace",
};

const modelsDir = () => resolve(process.env.LOCAL_AI_MODELS_DIR || ".data/models");

/* eslint-disable @typescript-eslint/no-explicit-any -- transformers.js is loaded lazily */
let detectorPromise: Promise<any> | null = null;
let idle: NodeJS.Timeout | null = null;

async function detector(): Promise<any> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const tf = await import("@huggingface/transformers");
      tf.env.cacheDir = join(modelsDir(), "transformers");
      tf.env.allowRemoteModels = true;
      return tf.pipeline("zero-shot-object-detection", "onnx-community/grounding-dino-tiny-ONNX", { dtype: "q8" });
    })().catch((e) => {
      detectorPromise = null;
      throw e;
    });
  }
  if (idle) clearTimeout(idle);
  idle = setTimeout(async () => {
    const p = detectorPromise;
    detectorPromise = null;
    try {
      await (await p)?.dispose?.();
    } catch {
      /* already gone */
    }
  }, 90_000);
  idle.unref?.();
  return detectorPromise;
}

/** Detects the given labels in an image (Buffer). Results cached by image hash + labels. */
export async function detect(image: Buffer, labels: string[], threshold = 0.25): Promise<Detection[]> {
  const dir = resolve(appEnv().STORAGE_DIR, "detections");
  mkdirSync(dir, { recursive: true });
  const key = createHash("sha1").update(image).update(labels.join("|")).update(String(threshold)).digest("hex");
  const file = join(dir, `${key}.json`);
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8")) as Detection[];
  const tf = await import("@huggingface/transformers");
  const det = await detector();
  const raw = await tf.RawImage.fromBlob(new Blob([new Uint8Array(image)]));
  // Grounding DINO takes ONE prompt with period-separated phrases ("door. window. sofa.").
  const prompt = labels.map((l) => l.replace(/\.$/, "").trim()).join(". ") + ".";
  const out = (await det(raw, [prompt], { threshold })) as Detection[];
  const clean = out.map((d) => ({ label: String(d.label).replace(/\.$/, ""), score: Number(d.score), box: d.box }));
  await writeFile(file, JSON.stringify(clean));
  return clean;
}

const area = (b: Box) => Math.max(0, b.xmax - b.xmin) * Math.max(0, b.ymax - b.ymin);
const inter = (a: Box, b: Box) => area({ xmin: Math.max(a.xmin, b.xmin), ymin: Math.max(a.ymin, b.ymin), xmax: Math.min(a.xmax, b.xmax), ymax: Math.min(a.ymax, b.ymax) });

/**
 * Picks the product's box. A single product → the best single instance (when a
 * high-scoring box contains several similar smaller boxes, it is a group: take the
 * best member). A set (e.g. "Dune Table Set") → the union of its pieces.
 */
export function pickProductBox(dets: Detection[], isSet: boolean): { box: Box; score: number } | null {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const top = sorted[0];
  if (!top) return null;
  if (isSet) {
    const parts = sorted.filter((d) => d.score >= top.score * 0.6);
    return {
      score: top.score,
      box: { xmin: Math.min(...parts.map((p) => p.box.xmin)), ymin: Math.min(...parts.map((p) => p.box.ymin)), xmax: Math.max(...parts.map((p) => p.box.xmax)), ymax: Math.max(...parts.map((p) => p.box.ymax)) },
    };
  }
  let best = top;
  // A box that mostly contains other confident boxes is a group of several pieces → use the best piece.
  const inside = sorted.filter((d) => d !== best && d.score >= best.score * 0.7 && inter(best.box, d.box) / Math.max(1, area(d.box)) > 0.8 && area(d.box) < area(best.box) * 0.75);
  if (inside.length) best = inside.sort((a, b) => b.score - a.score)[0]!;
  return { box: best.box, score: best.score };
}
