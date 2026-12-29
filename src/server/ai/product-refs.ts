/**
 * Lightweight product references for the AI photo render — no local AI models, no model downloads.
 *
 * For each selected catalog product we need ONE clean picture of that product (the merchant's own photo):
 *   1. a cut-out already made earlier by the optional 3-D/cut-out engine (product_assets, quality "ok"), if any;
 *   2. else the merchant photo itself when it is a studio shot on a plain background: the background is removed
 *      by colour flood-fill from the borders (pure image maths, milliseconds);
 *   3. else (staged scene, several objects) the configured online image-editing service is asked to isolate the
 *      named product on a plain white background — then step 2 runs on its answer. The result is cached per photo,
 *      so every product photo is isolated at most once.
 * Every reference says how it was made, so the app can show how exact it is.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { safeFetch } from "@/lib/safe-fetch";
import { getFile, putFile } from "@/lib/storage";
import { q, q1 } from "@/server/db";
import { isChartPhoto } from "@/server/catalog/photo-names";
import type { ImageProvider } from "./types";
import { ASSET_PIPELINE_VERSION } from "./product-assets";

export type RefMethod = "catalog_pack" | "engine_cutout" | "plain_background" | "ai_isolated" | "whole_photo";
export type ProductRef = { png: Buffer; width: number; height: number; method: RefMethod; sourceUrl: string; note: string };

const REF_VERSION = 1;

/** Plain-background studio photo → transparent PNG of the object(s). Returns null when the background is not plain. */
export async function plainBackgroundCutout(photo: Buffer, opts: { keepAll?: boolean } = {}): Promise<{ png: Buffer; width: number; height: number; bgShare: number } | null> {
  const MAX = 768;
  const { data, info } = await sharp(photo).rotate().resize(MAX, MAX, { fit: "inside", withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const px = (i: number) => [data[i * 3]!, data[i * 3 + 1]!, data[i * 3 + 2]!] as const;
  // Background colour: median of the border pixels; the border must be (almost) one colour.
  const border: number[] = [];
  for (let x = 0; x < W; x++) border.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) border.push(y * W, y * W + W - 1);
  const ch = (c: 0 | 1 | 2) => border.map((i) => data[i * 3 + c]!).sort((a, b) => a - b)[border.length >> 1]!;
  const bg = [ch(0), ch(1), ch(2)];
  const dist = (i: number) => {
    const [r, g, b] = px(i);
    return Math.abs(r - bg[0]!) + Math.abs(g - bg[1]!) + Math.abs(b - bg[2]!);
  };
  const TOL = 42;
  const uniform = border.filter((i) => dist(i) < TOL).length / border.length;
  if (uniform < 0.9) return null;
  // Flood fill the background from every border pixel.
  const isBg = new Uint8Array(W * H);
  const stack: number[] = border.filter((i) => dist(i) < TOL);
  for (const i of stack) isBg[i] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W, y = (i / W) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
      if (j >= 0 && !isBg[j] && dist(j) < TOL) {
        isBg[j] = 1;
        stack.push(j);
      }
    }
  }
  // Keep the largest connected object (unless the product is a set: keep every piece).
  const label = new Int32Array(W * H).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < W * H; s++) {
    if (isBg[s] || label[s] !== -1) continue;
    const id = sizes.length;
    let n = 0;
    const st = [s];
    label[s] = id;
    while (st.length) {
      const i = st.pop()!;
      n++;
      const x = i % W, y = (i / W) | 0;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
        if (j >= 0 && !isBg[j] && label[j] === -1) {
          label[j] = id;
          st.push(j);
        }
      }
    }
    sizes.push(n);
  }
  if (!sizes.length) return null;
  const main = sizes.indexOf(Math.max(...sizes));
  const keep = (i: number) => { const l = label[i]!; return l >= 0 && (opts.keepAll ? sizes[l]! > W * H * 0.002 : l === main); };
  const fg = [...Array(W * H).keys()].filter(keep).length;
  const bgShare = 1 - fg / (W * H);
  if (fg < W * H * 0.01 || bgShare < 0.08) return null; // nothing found, or no real background
  const rgba = Buffer.alloc(W * H * 4);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let i = 0; i < W * H; i++) {
    const on = keep(i);
    rgba[i * 4] = data[i * 3]!;
    rgba[i * 4 + 1] = data[i * 3 + 1]!;
    rgba[i * 4 + 2] = data[i * 3 + 2]!;
    rgba[i * 4 + 3] = on ? 255 : 0;
    if (on) {
      const x = i % W, y = (i / W) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  const png = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } })
    .extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 })
    .png()
    .toBuffer();
  return { png, width: x1 - x0 + 1, height: y1 - y0 + 1, bgShare };
}

async function fetchPhoto(url: string): Promise<Buffer | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await safeFetch(url, { allowedHosts: [new URL(url).hostname], timeoutMs: 45_000 });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      if (r.status < 500) return null;
    } catch {
      /* retry once */
    }
  }
  return null;
}

/** A product's own catalog photo, for products whose photos are all staged scenes. */
export async function fetchReferencePhoto(url: string): Promise<Buffer> {
  const b = await fetchPhoto(url);
  if (!b) throw new Error("a product photo could not be downloaded");
  return b;
}

const cacheKey = (url: string, variant: string) => createHash("sha1").update(`${url}|${variant}|v${REF_VERSION}`).digest("hex");

/**
 * The catalog reference pack shipped with the app (catalog-data/<merchant>/refs): one cut-out per product photo, made
 * once by the operator with the segmentation pipeline (pnpm catalog:process-images, then catalog:export-refs) and keyed
 * by the merchant photo URL — so customers get clean product references without installing any model.
 */
type PackEntry = { url: string; variantKey: string; file: string; quality: string; /** the product's page name in the merchant's shop: still found when the shop changes its photo list */ slug?: string };
let pack: { dir: string; byKey: Map<string, PackEntry>; bySlug: Map<string, PackEntry> } | null = null;
function loadPack() {
  if (pack) return pack;
  const dir = resolve(process.env.CATALOG_REFS_DIR || join(process.cwd(), "catalog-data", "shaheen-farouk-designs", "refs"));
  const byKey = new Map<string, PackEntry>(), bySlug = new Map<string, PackEntry>();
  try {
    if (existsSync(join(dir, "manifest.json"))) {
      for (const e of JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).entries as PackEntry[]) {
        byKey.set(`${e.url}|${e.variantKey}`, e);
        if (e.slug && !bySlug.has(`${e.slug}|${e.variantKey}`)) bySlug.set(`${e.slug}|${e.variantKey}`, e);
      }
    }
  } catch {
    /* unreadable pack: treated as absent */
  }
  pack = { dir, byKey, bySlug };
  return pack;
}
/** Merchant photo URLs and product page names that have a clean cut-out in the shipped pack (the products the AI photo can show). */
export function packKeys(): { urls: string[]; slugs: string[] } {
  const e = [...loadPack().byKey.values()];
  return { urls: [...new Set(e.map((x) => x.url))], slugs: [...new Set(e.map((x) => x.slug).filter((x): x is string => !!x))] };
}
export const packHas = (slug: string | null, variantKey: string): boolean => !!slug && loadPack().bySlug.has(`${slug}|${variantKey}`);
export async function packRef(urls: string[], variantKey: string, slug?: string | null): Promise<ProductRef | null> {
  const p = loadPack();
  for (const e of [...urls.map((u) => p.byKey.get(`${u}|${variantKey}`)), slug ? p.bySlug.get(`${slug}|${variantKey}`) : undefined]) {
    if (!e) continue;
    try {
      const png = await sharp(readFileSync(join(p.dir, e.file))).png().toBuffer();
      const m = await sharp(png).metadata();
      return { png, width: m.width ?? 0, height: m.height ?? 0, method: "catalog_pack", sourceUrl: e.url, note: "cut-out of the merchant photo from the catalog reference pack" };
    } catch {
      /* missing file: next photo */
    }
  }
  return null;
}

/** A cut-out made earlier by the optional engine for this product (never runs the engine). */
async function engineCutout(productId: string, variantKey: string): Promise<ProductRef | null> {
  const row = await q1<{ cutout_path: string | null; completed_path: string | null; source_url: string; quality_status: string | null }>(
    `select cutout_path, completed_path, source_url, quality_status from product_assets
      where product_id=$1 and pipeline_version=$2 and variant_key=$3 and status='ready' and quality_status in ('ok','completed')
      order by confidence desc limit 1`,
    [productId, ASSET_PIPELINE_VERSION, variantKey],
  ).catch(() => null);
  const path = row?.completed_path ?? row?.cutout_path;
  if (!row || !path) return null;
  const png = await getFile(path).catch(() => null);
  if (!png) return null;
  const m = await sharp(png).metadata();
  return { png, width: m.width ?? 0, height: m.height ?? 0, method: "engine_cutout", sourceUrl: row.source_url, note: "cut-out from the merchant photo (made earlier by the 3-D engine)" };
}

/**
 * One clean reference of the product. `isolate` (optional) is the online editing service used only for photos that are
 * not plain studio shots; without it such photos are skipped (another photo of the same product is tried first).
 */
export async function getProductRef(input: {
  productId: string;
  name: string;
  role: string;
  variantKey?: string;
  variantLabel?: string | null;
  urls: string[];
  isSet?: boolean;
  isolate?: ImageProvider | null;
  log?: (m: string) => void;
}): Promise<ProductRef | null> {
  const vk = input.variantKey ?? "";
  const urls = [...new Set(input.urls)].filter((u) => !isChartPhoto(u)).slice(0, 4);
  const shipped = await packRef(urls, vk, (await q1<{ slug: string | null }>("select slug from products where id=$1", [input.productId]))?.slug);
  if (shipped) return shipped;
  const cached = await engineCutout(input.productId, vk);
  if (cached) return cached;
  // One piece of a set, or a whole set: the first photo shows something else than what is ordered. Only a photo picked for it counts.
  if (vk) return null;
  const photos: { url: string; buf: Buffer }[] = [];
  for (const url of urls) {
    const key = cacheKey(url, vk);
    // Cached result of an earlier run (plain-background cut-out or AI isolation).
    const hit = await q1<{ path: string; method: RefMethod; note: string }>("select value->>'path' as path, value->>'method' as method, value->>'note' as note from app_settings where key=$1", [`ref:${key}`]).catch(() => null);
    // A cached AI-isolated reference is used only while AI isolation is on (it can change the product's identity).
    if (hit?.path && (hit.method !== "ai_isolated" || input.isolate)) {
      const png = await getFile(hit.path).catch(() => null);
      if (png) {
        const m = await sharp(png).metadata();
        return { png, width: m.width ?? 0, height: m.height ?? 0, method: hit.method, sourceUrl: url, note: hit.note };
      }
    }
    const buf = await fetchPhoto(url);
    if (!buf) {
      input.log?.(`${input.name}: photo download failed (${url.split("/").pop()})`);
      continue;
    }
    photos.push({ url, buf });
    const cut = await plainBackgroundCutout(buf, { keepAll: input.isSet }).catch(() => null);
    if (cut) return save(key, url, cut.png, "plain_background", "the merchant's studio photo, background removed");
  }
  // No plain studio photo: ask the online editing service to isolate this product from its photo (cached).
  if (input.isolate && photos.length) {
    const { url, buf } = photos[0]!;
    const jpg = await sharp(buf).rotate().resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
    const m = await sharp(jpg).metadata();
    const what = `${input.name}${input.variantLabel ? ` (${input.variantLabel})` : ""}`;
    try {
      const out = await input.isolate.render({
        mode: "design",
        prompt: `Show only the ${what} from this photo, alone and complete, centred on a plain pure white background, same viewing angle, same shape, colours, materials and size proportions. Remove every other object, plant, prop and the room around it.`,
        roomImageDataUri: `data:image/jpeg;base64,${jpg.toString("base64")}`,
        width: m.width ?? 1024,
        height: m.height ?? 1024,
        seed: 1,
      });
      const cut = await plainBackgroundCutout(out.bytes, { keepAll: input.isSet });
      if (cut) return save(cacheKey(url, vk), url, cut.png, "ai_isolated", `isolated from a staged merchant photo by ${out.model} (approximate)`);
      input.log?.(`${input.name}: AI isolation did not return a plain background`);
    } catch (e) {
      input.log?.(`${input.name}: AI isolation failed (${(e as Error).message.slice(0, 120)})`);
      throw e;
    }
  }
  return null;
}

async function save(key: string, url: string, png: Buffer, method: RefMethod, note: string): Promise<ProductRef> {
  const path = await putFile("product-refs", png, "png");
  await q("insert into app_settings(key, value) values ($1,$2) on conflict (key) do update set value=excluded.value, updated_at=now()", [`ref:${key}`, JSON.stringify({ path, method, note, url })]);
  const m = await sharp(png).metadata();
  return { png, width: m.width ?? 0, height: m.height ?? 0, method, sourceUrl: url, note };
}

/** A product reference flattened onto white (what reference-image models expect). */
export async function refOnWhite(ref: ProductRef, max = 768): Promise<Buffer> {
  return sharp(ref.png).resize(max, max, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).extend({ top: 24, bottom: 24, left: 24, right: 24, background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer();
}
