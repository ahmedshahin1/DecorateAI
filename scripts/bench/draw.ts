/**
 * Draws the products of a new independent test, by rule, not by taste:
 *   from all offered products (clean photo in the reference pack, in the approved price list, with a catalog size)
 *   minus every product that was ever part of a test case (storage/bench/<run>/<case>/case.json) or of a written set,
 *   per kind the first ones in the order of sha256(salt + name).
 *   pnpm exec tsx scripts/bench/draw.ts --salt holdout-2
 */
import "@/config/load-env";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { q } from "@/server/db";
import { dimsFor } from "@/server/ai/product-assets";
import { assetVariant, productSemantics } from "@/server/catalog/product-semantics";
import { packRef } from "@/server/ai/product-refs";

const salt = process.argv[process.argv.indexOf("--salt") + 1]!;
const seen = new Set<string>();
for (const run of readdirSync("storage/bench")) for (const c of existsSync(join("storage/bench", run)) && run !== "rooms" ? readdirSync(join("storage/bench", run)) : []) {
  const f = join("storage/bench", run, c, "case.json");
  if (existsSync(f)) for (const p of JSON.parse(readFileSync(f, "utf8")).products as { name: string }[]) seen.add(p.name);
}
for (const m of readFileSync("scripts/bench/build.ts", "utf8").matchAll(/\["([^"]+)", "[^"]*", \d\]/g)) if (!process.argv.includes("--ignore-sets")) seen.add(m[1]!);
const rows = await q<{ id: string; name_en: string; slug: string; design_role: string; width_cm: number; height_cm: number; depth_cm: number; label: string | null; urls: string[] }>(
  `select p.id, p.name_en, p.slug, p.design_role, p.width_cm::float, p.height_cm::float, p.depth_cm::float, (select label from product_variants v where v.product_id=p.id order by position nulls last limit 1) as label,
          array(select url from product_images i where i.product_id=p.id order by position) as urls
     from products p where p.id in (select product_id from csv_price_ranges) and p.moderation_status='approved'`);
const byKind = new Map<string, { name: string; hash: string; size: string }[]>();
for (const p of rows) {
  if (seen.has(p.name_en)) continue;
  const sem = productSemantics({ name: p.name_en, categoryRole: p.design_role, variantLabel: p.label }), av = assetVariant(sem, p.name_en), d = dimsFor(sem.role, p.label, p);
  if (!sem.placeable || !d.widthCm || d.approximate && d.source === "typical" || !(await packRef(p.urls, av.variantKey, p.slug))) continue;
  byKind.set(sem.role, [...(byKind.get(sem.role) ?? []), { name: p.name_en, hash: createHash("sha256").update(salt + p.name_en).digest("hex").slice(0, 10), size: `${d.widthCm}×${d.depthCm}×${d.heightCm} ${p.label ?? ""}` }]);
}
console.log(`${seen.size} products were used before`);
for (const [kind, l] of [...byKind].sort()) console.log(`${kind} (${l.length}): ${l.sort((a, b) => a.hash.localeCompare(b.hash)).map((x) => `${x.name} [${x.size}]`).join(" · ")}`);
process.exit(0);
