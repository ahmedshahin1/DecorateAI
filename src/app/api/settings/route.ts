/** Local application settings (desktop prototype): render quality, storage usage, outdated-build cleanup. */
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { env } from "@/config/env";
import { z } from "zod";
import { q } from "@/server/db";
import { HttpError } from "@/server/http-error";
import { api } from "@/server/page-helpers";
import { MESH_PIPELINE_VERSION } from "@/server/ai/mesh-assets";
import { catalogStrict } from "@/server/services/catalog";
import { QUALITY, getSetting, qualityPreset, setSetting } from "@/server/services/app-settings";
import { describeServices, syncOnlineConsent, type AiServices } from "@/server/ai/registry";
import { safeFetch } from "@/lib/safe-fetch";

function du(dir: string, depth = 0): number {
  let n = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) n += depth < 6 ? du(p, depth + 1) : 0;
      else n += statSync(p).size;
    }
  } catch {
    /* missing folder */
  }
  return n;
}

function appVersion(): string | null {
  try {
    return String(JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).version);
  } catch {
    return null;
  }
}

export const GET = api(async () => {
  const root = resolve(env().STORAGE_DIR);
  // A fresh install has no storage folder until the first photo or model is saved.
  const folders = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, bytes: du(join(root, e.name)) })) : [];
  const outdated = await q<{ n: number }>("select count(*)::int as n from product_meshes where pipeline_version < $1", [MESH_PIPELINE_VERSION]);
  return {
    quality: await qualityPreset(), presets: QUALITY, catalog: catalogStrict() ? "sfd_csv" : "all", storage: { root, folders }, outdatedBuilds: outdated[0]?.n ?? 0,
    version: process.env.DECORATE_VERSION || appVersion(),
    onlineAI: (await getSetting<{ allowed?: boolean }>("online_ai", {})).allowed === true,
    // Never the keys themselves: only whether they are set.
    aiServices: (await syncOnlineConsent(), describeServices()),
  };
});

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("quality"), preset: z.enum(["fast", "balanced", "high"]) }),
  z.object({ action: z.literal("clean_outdated") }),
  // The owner's explicit choice to let free online AI services receive the design brief / chat text and, in 2D
  // Preview, the room picture. Off by default.
  z.object({ action: z.literal("online_ai"), allowed: z.boolean() }),
  // Online image services for the AI photo. An empty string clears a value; an omitted field keeps it.
  z.object({
    action: z.literal("ai_services"),
    hfToken: z.string().trim().max(200).optional(),
    imageApi: z.object({ baseUrl: z.string().trim().url().max(300).or(z.literal("")), apiKey: z.string().trim().max(400).optional(), model: z.string().trim().max(200) }).optional(),
  }),
  z.object({ action: z.literal("test_ai_services") }),
]);

export const POST = api(async (req, user) => {
  if (!user.is_platform_admin) throw new HttpError(403, "Only this computer's owner account can change settings");
  const b = Body.parse(await req.json());
  if (b.action === "quality") {
    await setSetting("render_quality", { preset: b.preset });
    return { ok: true };
  }
  if (b.action === "online_ai") {
    await setSetting("online_ai", { allowed: b.allowed, at: new Date().toISOString(), by: user.id });
    return { ok: true };
  }
  if (b.action === "ai_services") {
    const cur = await getSetting<AiServices>("ai_services", {});
    const next: AiServices = { ...cur };
    if (b.hfToken !== undefined) next.hfToken = b.hfToken || undefined;
    if (b.imageApi) {
      next.imageApi = b.imageApi.baseUrl
        ? { baseUrl: b.imageApi.baseUrl.replace(/\/$/, ""), apiKey: b.imageApi.apiKey || cur.imageApi?.apiKey || "", model: b.imageApi.model }
        : undefined;
    }
    await setSetting("ai_services", next);
    await syncOnlineConsent();
    return { ok: true, aiServices: describeServices() };
  }
  if (b.action === "test_ai_services") {
    // A real, read-only check of each configured credential (no image is generated, no quota is used).
    const cur = await getSetting<AiServices>("ai_services", {});
    const results: { service: string; ok: boolean; detail: string }[] = [];
    if (cur.hfToken) {
      const r = await safeFetch("https://huggingface.co/api/whoami-v2", { allowedHosts: ["huggingface.co"], timeoutMs: 20_000, init: { headers: { authorization: `Bearer ${cur.hfToken}` } } }).catch((e: Error) => ({ ok: false, status: 0, json: async () => ({ error: e.message }) }));
      const j = (await r.json().catch(() => ({}))) as { name?: string; error?: string };
      results.push({ service: "Hugging Face token", ok: r.ok, detail: r.ok ? `valid (account ${j.name ?? "?"})` : `rejected (HTTP ${r.status}${j.error ? `: ${j.error}` : ""})` });
    }
    if (cur.imageApi?.baseUrl) {
      const host = new URL(cur.imageApi.baseUrl).hostname;
      const r = await safeFetch(`${cur.imageApi.baseUrl}/models`, { allowedHosts: [host], timeoutMs: 20_000, init: { headers: { authorization: `Bearer ${cur.imageApi.apiKey}` } } }).catch(() => null);
      results.push({ service: `${host} (${cur.imageApi.model})`, ok: !!r?.ok, detail: r ? (r.ok ? "reachable, key accepted" : `HTTP ${r.status}`) : "not reachable" });
    }
    if (!results.length) results.push({ service: "Hugging Face Spaces (no token)", ok: true, detail: "no credentials set: the free anonymous quota is used, which is very small and often used up" });
    return { ok: true, results };
  }
  // Removes 3-D builds made by older reconstruction pipelines that no saved design refers to (renders always use the
  // current pipeline; a build still shown in a saved design's 3-D preview is kept).
  const rows = await q<{ product_id: string; variant_key: string; pipeline_version: number; mesh_path: string | null; views_path: string | null; input_path: string | null; texture_path: string | null }>(
    `select product_id, variant_key, pipeline_version, mesh_path, views_path, input_path, texture_path from product_meshes m
      where pipeline_version < $1 and (mesh_path is null or not exists (select 1 from design_versions v where strpos(v.image_meta::text, m.mesh_path) > 0))`,
    [MESH_PIPELINE_VERSION],
  );
  const root = resolve(env().STORAGE_DIR);
  let files = 0;
  for (const r of rows) {
    await q("delete from product_meshes where product_id=$1 and variant_key=$2 and pipeline_version=$3", [r.product_id, r.variant_key, r.pipeline_version]);
    for (const p of [r.mesh_path, r.views_path, r.input_path, r.texture_path]) {
      if (!p || !root || p.includes("..")) continue;
      try {
        rmSync(join(root, p));
        files++;
      } catch {
        /* already gone */
      }
    }
  }
  return { ok: true, removed: rows.length, files };
});
