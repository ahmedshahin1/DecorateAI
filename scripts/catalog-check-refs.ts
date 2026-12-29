/**
 * Compares the shape of every cut-out in the reference pack with the product's catalog size, so a photo of another size or
 * piece is noticed.  pnpm exec tsx scripts/catalog-check-refs.ts
 * Prints height ÷ width of the cut-out and of each variant; "CHECK" = more than 35 % apart (a table seen from above is
 * naturally flatter or taller, so a person decides).
 */
import "@/config/load-env";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { q } from "@/server/db";
import { dimsFor } from "@/server/ai/product-assets";
import { prepareCutout } from "@/server/ai/plan-render";
import { productSemantics } from "@/server/catalog/product-semantics";

const dir = join("catalog-data", "shaheen-farouk-designs", "refs");
for (const e of JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).entries as { file: string; slug: string; product: string; method: string }[]) {
  const p = (await q<{ id: string; design_role: string; width_cm: number | null; height_cm: number | null; depth_cm: number | null }>("select id, design_role, width_cm::float, height_cm::float, depth_cm::float from products where slug=$1", [e.slug]))[0];
  if (!p) { console.log(`CHECK ${e.product}: not in the catalog`); continue; }
  const labels = (await q<{ label: string }>("select v.label from product_variants v where v.product_id=$1 order by v.position", [p.id])).map((v) => v.label);
  const role = productSemantics({ name: e.product, categoryRole: p.design_role, variantLabel: labels[0] }).role;
  const cut = await prepareCutout(role, await sharp(join(dir, e.file)).png().toBuffer()), photo = cut.height / cut.width;
  const sizes = (labels.length ? labels : [null]).map((l) => { const d = dimsFor(role, l, p); return { l, r: d.heightCm && d.widthCm ? d.heightCm / d.widthCm : null }; });
  const off = sizes.filter((s) => s.r && Math.abs(Math.log(photo / s.r)) > Math.log(1.35));
  const none = sizes.every((s) => !s.r);
  console.log(`${off.length ? "CHECK" : none ? "size?" : "ok   "} ${e.product} [${role}] photo ${photo.toFixed(2)} · ${sizes.map((s) => `${s.l ?? "-"} → ${s.r?.toFixed(2) ?? "?"}`).join(" · ")}`.slice(0, 230));
}
process.exit(0);
