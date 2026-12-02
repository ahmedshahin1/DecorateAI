/** Save / unsave a catalog product for the signed-in user. */
import { assertUuid } from "@/server/authorization";
import { q, q1 } from "@/server/db";
import { api } from "@/server/page-helpers";

type Ctx = { params: Promise<{ productId: string }> };

export const POST = api<Ctx>(async (_req, user, ctx) => {
  const { productId } = await ctx.params;
  assertUuid(productId, "Product");
  const exists = await q1("select 1 from saved_products where user_id=$1 and product_id=$2", [user.id, productId]);
  if (exists) await q("delete from saved_products where user_id=$1 and product_id=$2", [user.id, productId]);
  else await q("insert into saved_products(user_id, product_id) select $1, id from products where id=$2 and moderation_status='approved' on conflict do nothing", [user.id, productId]);
  return { saved: !exists };
});
