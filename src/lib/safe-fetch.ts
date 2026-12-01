/**
 * SSRF-hardened fetch for server-side remote requests (merchant stores,
 * product images, AI providers).
 *
 * - https only
 * - optional host allow-list
 * - blocks private / loopback / link-local addresses (literal or resolved)
 * - follows at most 3 redirects, re-checking every hop
 * - hard timeout
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export function isPrivateAddress(ip: string): boolean {
  if (ip.includes(":")) {
    const v = ip.toLowerCase();
    if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
    return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
  }
  const p = ip.split(".").map(Number);
  const [a = 0, b = 0] = p;
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function assertSafeUrl(raw: string, allowedHosts?: string[], allowHttpHosts?: string[]): Promise<URL> {
  const u = new URL(raw);
  const host = u.hostname.toLowerCase();
  const httpOk = allowHttpHosts?.includes(host);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && httpOk)) throw new Error(`Blocked non-https URL: ${u.origin}`);
  if (allowedHosts && !allowedHosts.includes(host)) throw new Error(`Host not allowed: ${host}`);
  if (httpOk) return u; // explicitly configured local service (e.g. Ollama)
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error("Blocked private address");
    return u;
  }
  try {
    const addrs = await lookup(host, { all: true });
    if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error("Blocked private address");
  } catch (e) {
    if ((e as Error).message === "Blocked private address") throw e;
    // DNS unavailable locally (e.g. behind an egress proxy): only allow explicitly listed hosts.
    if (!allowedHosts) throw new Error(`Cannot resolve ${host}`);
  }
  return u;
}

export async function safeFetch(
  url: string,
  opts: { allowedHosts?: string[]; allowHttpHosts?: string[]; timeoutMs?: number; init?: RequestInit } = {},
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    await assertSafeUrl(current, opts.allowedHosts, opts.allowHttpHosts);
    const res = await fetch(current, { ...opts.init, redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs ?? 30000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location")!, current).toString();
      continue;
    }
    return res;
  }
  throw new Error("Too many redirects");
}
