/** Products with a checked 3-D model at exact size (pnpm ar:build → public/view3d/products.json). */
import models from "../../public/view3d/products.json";

export type Model3d = (typeof models)[number];
const same = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]/g, "") === b.toLowerCase().replace(/[^a-z0-9]/g, "");
export const view3dSlugs = [...new Set(models.map((m) => m.slug))];
/** All sizes of a product that have a model. */
export const models3d = (officialUrl: string | null | undefined): Model3d[] => { const u = officialUrl?.split("?")[0]; return u ? models.filter((x) => x.url === u) : []; };
/**
 * The model of a product, or null. With `variant` (a design's chosen size) only when a model has exactly that size: showing
 * another size "at real size" would mislead.
 */
export function model3d(officialUrl: string | null | undefined, variant?: string | null): Model3d | null {
  const all = models3d(officialUrl);
  return (variant ? all.find((m) => same(variant, m.variant)) : all[0]) ?? null;
}
/** Address of the stand-alone 3-D / AR page for that model. */
export function view3dUrl(officialUrl: string | null | undefined, locale: string, variant?: string | null): string | null {
  const m = model3d(officialUrl, variant);
  return m ? `/view3d/index.html?p=${m.id}&lang=${locale}` : null;
}
