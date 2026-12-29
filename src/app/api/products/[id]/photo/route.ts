/**
 * A product's picture for lists: the piece alone on white when the app has a clean cut-out of it (the same one the AI
 * photo is made from), else the merchant's own photo.
 */
import sharp from "sharp";
import { HttpError } from "@/server/auth/session";
import { assertUuid } from "@/server/authorization";
import { packRef } from "@/server/ai/product-refs";
import { assetVariant, productSemantics } from "@/server/catalog/product-semantics";
import { q, q1 } from "@/server/db";
import { api } from "@/server/page-helpers";

export const GET = api<{ params: Promise<{ id: string }> }>(async (req, _user, ctx) => {
  const { id } = await ctx.params;
  assertUuid(id, "Product");
  const p = await q1<{ name_en: string; slug: string | null; design_role: string | null }>("select name_en, slug, design_role from products where id=$1 and moderation_status='approved'", [id]);
  if (!p) throw new HttpError(404, "Not found");
  const v = new URL(req.url).searchParams.get("v");
  if (v) assertUuid(v, "Variant");
  const variant = v ? await q1<{ label: string | null; image_url: string | null }>("select label, image_url from product_variants where id=$1 and product_id=$2", [v, id]) : null;
  const photos = (await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [id])).map((r) => r.url);
  const { variantKey } = assetVariant(productSemantics({ name: p.name_en, categoryRole: p.design_role ?? "decor", variantLabel: variant?.label ?? null }), p.name_en);
  const ref = await packRef([variant?.image_url, ...photos].filter((u): u is string => !!u), variantKey, p.slug);
  if (ref) {
    const jpg = await sharp({ create: { width: 320, height: 320, channels: 3, background: "#fff" } })
      .composite([{ input: await sharp(ref.png).resize(288, 288, { fit: "inside" }).png().toBuffer() }]).jpeg({ quality: 86 }).toBuffer();
    return new Response(new Uint8Array(jpg), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" } });
  }
  const own = variant?.image_url ?? photos[0];
  if (!own || !/^https:\/\//.test(own)) throw new HttpError(404, "Not found");
  return new Response(null, { status: 302, headers: { location: own, "cache-control": "private, max-age=3600" } });
});
