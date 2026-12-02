/**
 * CLI: import a merchant price-list CSV (adds prices in one currency).
 *   pnpm catalog:import:prices <file.csv> [--currency EGP] [--merchant shaheen-farouk-designs] [--dry-run]
 * New products from the file are approved (this CLI is an admin tool).
 */
import "@/config/load-env";
import { readFileSync } from "node:fs";
import { q1, pool } from "@/server/db";
import { analyzePriceList, applyPriceList } from "@/server/services/price-list-import";

const file = process.argv[2];
const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
if (!file) throw new Error("usage: pnpm catalog:import:prices <file.csv> [--currency EGP] [--merchant slug] [--dry-run]");
const org = await q1<{ id: string; website_url: string | null }>(
  "select o.id, m.website_url from organizations o left join merchant_profiles m on m.organization_id=o.id where o.slug=$1",
  [arg("merchant") ?? "shaheen-farouk-designs"],
);
if (!org) throw new Error("Merchant not found — import the store catalog first (pnpm catalog:import:sfd)");
const plan = await analyzePriceList({ merchantOrgId: org.id, csvText: readFileSync(file, "utf8"), currency: arg("currency") ?? "EGP", merchantHost: org.website_url ? new URL(org.website_url).hostname : null });
console.log("[price-list] preview", plan.summary);
for (const r of plan.rows.filter((x) => x.action === "skip").slice(0, 15)) console.log(`  skip line ${r.line}: ${r.title || "(no title)"} — ${r.reason}`);
if (!process.argv.includes("--dry-run")) {
  const res = await applyPriceList({ merchantOrgId: org.id, plan, startedBy: null, approveNew: true, market: "EG", fileName: file.split(/[\\/]/).pop() });
  console.log("[price-list] applied", { written: res.written, importId: res.importId });
}
await pool().end();
