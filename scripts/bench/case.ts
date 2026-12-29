/** Reads a benchmark case folder (written by build.ts) back into verifier instances, far → near. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { VerifyInstance } from "@/server/ai/verify-render";

export async function loadInstances(d: string) {
  const c = JSON.parse(readFileSync(join(d, "case.json"), "utf8"));
  const list: (VerifyInstance & { z: number })[] = [];
  for (const it of c.plan) {
    const p = c.products.find((x: { key: string }) => x.key === it.key);
    for (const [index, i] of it.instances.entries()) {
      const r = i.rect;
      let img = await sharp(join(d, `cut-${it.key}.png`)).resize(r.w, r.h, { fit: "fill" }).png().toBuffer();
      if (i.orientation === "mirrored") img = await sharp(img).flop().png().toBuffer();
      const left = Math.max(0, r.x), top = Math.max(0, r.y), w = Math.min(c.size.width, r.x + r.w) - left, h = Math.min(c.size.height, r.y + r.h) - top;
      if (left - r.x || top - r.y || w !== r.w || h !== r.h) img = await sharp(img).extract({ left: left - r.x, top: top - r.y, width: w, height: h }).png().toBuffer();
      list.push({ key: it.key, index, name: p.name, role: it.role, rect: r, layer: { input: img, left, top }, z: i.mount === "wall" ? 1e6 : i.Z });
    }
  }
  return { c, instances: list.sort((a, b) => b.z - a.z) };
}
