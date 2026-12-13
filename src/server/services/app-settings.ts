/** Local application settings (desktop prototype), stored in app_settings. */
import { q, q1 } from "@/server/db";

export type QualityPreset = "fast" | "balanced" | "high";
/** What each preset really changes: the 3-D render's shadow resolution and the reconstruction attempt budget. */
export const QUALITY: Record<QualityPreset, { shadowMap: number; maxBuilds: number }> = {
  fast: { shadowMap: 1024, maxBuilds: 3 },
  balanced: { shadowMap: 2048, maxBuilds: 6 },
  high: { shadowMap: 4096, maxBuilds: 6 },
};

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const r = await q1<{ value: T }>("select value from app_settings where key=$1", [key]).catch(() => null);
  return r?.value ?? fallback;
}
export async function setSetting(key: string, value: unknown): Promise<void> {
  await q("insert into app_settings(key, value) values ($1,$2) on conflict (key) do update set value=excluded.value, updated_at=now()", [key, JSON.stringify(value)]);
}
export async function qualityPreset(): Promise<QualityPreset> {
  const v = (await getSetting<{ preset?: string }>("render_quality", {})).preset;
  return v === "fast" || v === "high" ? v : "balanced";
}
