/** Catalog search used by "Add product" in the workspace. */
import { z } from "zod";
import { DEFAULT_MARKET } from "@/config/brand";
import { api } from "@/server/page-helpers";
import { retrieveCandidates } from "@/server/services/catalog";

export const GET = api(async (req) => {
  const u = new URL(req.url).searchParams;
  const currency = z.string().length(3).catch("USD").parse(u.get("currency"));
  const role = u.get("role");
  const text = (u.get("q") ?? "").trim().slice(0, 80) || null;
  const products = await retrieveCandidates({ currency, market: DEFAULT_MARKET, roles: role ? [role] : undefined, text, limitPerRole: 24, limit: 24 });
  return { products };
});
