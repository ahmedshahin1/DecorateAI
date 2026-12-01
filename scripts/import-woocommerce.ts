/**
 * CLI: import a merchant's real catalog from its public WooCommerce Store API.
 *   pnpm catalog:import:sfd
 * Safe to re-run (updates in place).
 */
import "@/config/load-env";
import { importWooCommerceCatalog } from "@/server/services/catalog-import";
import { pool } from "@/server/db";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const slug = arg("merchant") ?? "shaheen-farouk-designs";
const base = arg("base") ?? "https://shaheenfaroukdesigns.com";
const name = arg("name") ?? "Shaheen Farouk Designs";

const stats = await importWooCommerceCatalog({ merchantSlug: slug, merchantName: name, baseUrl: base, market: "EG", log: (m) => console.log("[import]", m) });
console.log("[import] complete", stats);
await pool().end();
