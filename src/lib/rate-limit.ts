/**
 * Small in-memory sliding-window rate limiter (per process). Protects sign-in,
 * sign-up, uploads and AI chat from abuse without any external service.
 * For multi-instance hosting, move the counters to the database or Redis.
 */
import { HttpError } from "@/server/http-error";

const buckets = new Map<string, number[]>();

export function rateLimit(key: string, max: number, windowMs: number): void {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) throw new HttpError(429, "Too many requests — please wait a moment and try again.");
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (!v.some((t) => now - t < windowMs)) buckets.delete(k);
}

/** Best-effort client address from proxy headers (only used as a rate-limit key). */
export function clientIp(h: Headers): string {
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "local").trim().slice(0, 64);
}
