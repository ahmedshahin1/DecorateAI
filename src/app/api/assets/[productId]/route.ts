/** One product's full 3-D asset record for the 3-D Assets studio. */
import { assertUuid } from "@/server/authorization";
import { api } from "@/server/page-helpers";
import { assetDetail } from "@/server/services/assets-studio";

export const GET = api<{ params: Promise<{ productId: string }> }>(async (_req, _user, ctx) => {
  const { productId } = await ctx.params;
  assertUuid(productId, "Product");
  return assetDetail(productId);
});
