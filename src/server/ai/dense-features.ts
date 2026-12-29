/**
 * Dense image features (DINOv2-small, Apache-2.0, 24 MB ONNX, CPU) — one 384-number vector per 14 × 14 px patch.
 *
 * Why: pixel differences cannot tell "the light changed" from "an object appeared", and generated pictures always
 * change the light a little. These features describe WHAT is visible in a patch, so comparing them answers: is this part
 * of the picture still the empty room, or the planned product, or something else?
 *
 * The ONNX file takes 224 × 224 px; larger pictures are tiled (16 × 16 patches per tile, no overlap).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { visionDir } from "./vision-models";

const T = 224, P = 14, N = T / P, D = 384;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

export type DenseFeatures = { cols: number; rows: number; /** unit vectors, row-major, D numbers per patch */ v: Float32Array };

/* eslint-disable @typescript-eslint/no-explicit-any -- onnxruntime is loaded lazily (native module) */
let session: Promise<any> | null = null;
let idle: NodeJS.Timeout | null = null;
export const dinoFile = () => join(visionDir(), "dinov2-small-q8.onnx");
export const denseFeaturesReady = () => existsSync(dinoFile());

async function getSession() {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => { const s = session; session = null; void s?.then((x) => x.release?.()).catch(() => {}); }, 90_000);
  idle.unref?.();
  session ??= (async () => {
    const ort = await import("onnxruntime-node");
    return ort.InferenceSession.create(dinoFile(), { enableCpuMemArena: false, enableMemPattern: false });
  })().catch((e) => { session = null; throw e; });
  return session;
}

const memo = new WeakMap<Buffer, Map<string, Promise<DenseFeatures>>>();
/** Features of a picture resized to `tilesX × tilesY` tiles of 16 × 16 patches. Remembered per picture (room and guide are compared with every attempt). */
export function denseFeatures(image: Buffer, tilesX: number, tilesY: number): Promise<DenseFeatures> {
  const m = memo.get(image) ?? new Map<string, Promise<DenseFeatures>>();
  memo.set(image, m);
  const k = `${tilesX}x${tilesY}`;
  if (!m.has(k)) m.set(k, compute(image, tilesX, tilesY).catch((e) => { m.delete(k); throw e; }));
  return m.get(k)!;
}
async function compute(image: Buffer, tilesX: number, tilesY: number): Promise<DenseFeatures> {
  const ort: any = await import("onnxruntime-node");
  const s = await getSession();
  const W = tilesX * T, H = tilesY * T;
  const raw = await sharp(image).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const cols = tilesX * N, rows = tilesY * N;
  const v = new Float32Array(cols * rows * D);
  for (let ty = 0; ty < tilesY; ty++) {
    // One row of tiles per run keeps the memory use flat.
    const x = new Float32Array(tilesX * 3 * T * T);
    for (let tx = 0; tx < tilesX; tx++) for (let y = 0; y < T; y++) for (let xx = 0; xx < T; xx++) {
      const i = ((ty * T + y) * W + tx * T + xx) * 3;
      for (let c = 0; c < 3; c++) x[(tx * 3 + c) * T * T + y * T + xx] = (raw[i + c]! / 255 - MEAN[c]!) / STD[c]!;
    }
    const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", x, [tilesX, 3, T, T]) });
    const h = out[s.outputNames[0]].data as Float32Array;
    for (let tx = 0; tx < tilesX; tx++) for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      const from = (tx * (N * N + 1) + 1 + py * N + px) * D;
      const to = ((ty * N + py) * cols + tx * N + px) * D;
      let n = 0;
      for (let k = 0; k < D; k++) n += h[from + k]! ** 2;
      n = Math.sqrt(n) || 1;
      for (let k = 0; k < D; k++) v[to + k] = h[from + k]! / n;
    }
  }
  return { cols, rows, v };
}

/** Cosine similarity of patch i of `a` with patch j of `b`. */
export function patchCos(a: DenseFeatures, i: number, b: DenseFeatures, j: number): number {
  let s = 0;
  for (let k = 0; k < D; k++) s += a.v[i * D + k]! * b.v[j * D + k]!;
  return s;
}
