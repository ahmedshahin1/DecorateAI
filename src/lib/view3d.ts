/** Products with a checked 3-D model at exact size (pnpm ar:build → public/view3d/products.json). */
import models from "../../public/view3d/products.json";

const same = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]/g, "") === b.toLowerCase().replace(/[^a-z0-9]/g, "");
/**
 * The 3-D / AR page of a product, or null. With `variant` (a design's chosen size) only when the model is exactly that
 * size: showing another size at "true scale" would mislead.
 */
export function view3dUrl(officialUrl: string | null | undefined, locale: string, variant?: string | null): string | null {
  const m = models.find((x) => x.url === officialUrl?.split("?")[0]);
  if (!m || (variant && !same(variant, m.variant))) return null;
  return `/view3d/index.html?p=${m.slug}&lang=${locale}`;
}
