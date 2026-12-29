import { progressText } from "@/lib/progress-text";
import { model3d, models3d, view3dUrl } from "@/lib/view3d";
import { writeUsdz } from "@/lib/usdz";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fitGlb, latheGlb, measureGlb, outlineOf, readGlb } from "@/lib/glb";

const root = join(process.cwd(), "public/view3d");
type Rec = { id: string; slug: string; sku: string | null; name: string; role: string; variant: string; variant_id: string; url: string; placement: string; ar: boolean; model: string; usdz: string; bytes: number; usdz_bytes: number; sha256: string; outline_match: number; size_correction: number[]; limits: string[]; status: string; version: number; size_cm: { w: number; d: number; h: number } };
const products = JSON.parse(readFileSync(join(root, "products.json"), "utf8")) as Rec[];

describe("3-D / AR models", () => {
  it("covers at least ten real products of several kinds from the approved store", () => {
    expect(new Set(products.map((p) => p.slug)).size).toBeGreaterThanOrEqual(10);
    expect(new Set(products.map((p) => p.role)).size).toBeGreaterThanOrEqual(5);
    expect(new Set(products.map((p) => p.id)).size).toBe(products.length);
    for (const p of products) expect(p.url).toMatch(/^https:\/\/shaheenfaroukdesigns\.com\/shop\//);
  });
  it("keeps to the approval limits and never offers AR for a ceiling piece", () => {
    for (const p of products) {
      expect(p.status).toBe("approved");
      expect(p.outline_match).toBeGreaterThanOrEqual(0.93);
      for (const c of p.size_correction) expect(Math.abs(c - 1)).toBeLessThanOrEqual(0.12);
      expect(p.ar).toBe(p.placement !== "ceiling");
      expect(p.limits).toContain(p.placement === "wall" ? "wall_depth" : "back"); // what one photo cannot show is always said
    }
  });
  it("ships no model file without a record, and no record without its files", () => {
    expect(readdirSync(join(root, "models")).sort()).toEqual(products.flatMap((p) => [p.model, p.usdz]).map((f) => f.split("/")[1]!).sort());
  });
  it.each(products)("$id has its catalog size in metres and stands on the floor", (p) => {
    const file = readFileSync(join(root, p.model)), b = measureGlb(readGlb(file));
    expect(createHash("sha256").update(file).digest("hex")).toBe(p.sha256);
    [p.size_cm.w, p.size_cm.h, p.size_cm.d].forEach((cm, i) => expect(b.size[i]! * 100).toBeCloseTo(cm, 1));
    expect(b.min[1]).toBeCloseTo(0, 4);
    expect(b.min[0] + b.max[0]).toBeCloseTo(0, 3); // turns around its own centre
    expect(b.triangles).toBeLessThan(100_000);
    expect(file.length).toBeLessThan(5_000_000);
  });
  it.each(products)("$id: the iPhone file is a readable USDZ package", (p) => {
    const z = readFileSync(join(root, p.usdz));
    expect(z.length).toBe(p.usdz_bytes);
    // Apple's rules: a zip without compression whose files start at multiples of 64 bytes, the scene first.
    let at = 0, n = 0;
    while (z.readUInt32LE(at) === 0x04034b50) {
      const size = z.readUInt32LE(at + 18), name = z.readUInt16LE(at + 26), extra = z.readUInt16LE(at + 28), data = at + 30 + name + extra;
      expect(z.readUInt16LE(at + 8)).toBe(0);
      expect(data % 64).toBe(0);
      if (n++ === 0) {
        const scene = z.subarray(data, data + size).toString("latin1");
        expect(scene.slice(0, 5)).toBe("#usda");
        expect(scene).toContain("metersPerUnit = 1");
        expect(/planeAnchoring:alignment = "horizontal"/.test(scene)).toBe(p.placement !== "wall");
      }
      at = data + size;
    }
    expect(n).toBeGreaterThanOrEqual(2);
  });
  it("resizes and re-centres a model, and reads its outline back", () => {
    const glb = readGlb(latheGlb({ name: "x", profile: [[0.2, 0], [0.4, 0.3], [0.45, 0.4]], texture: Buffer.from([1, 2, 3]), textureMetres: 0.5, roughness: 1 }));
    const fit = readGlb(fitGlb(glb, [0.6, 0.5, 0.6]));
    expect(measureGlb(fit).size.map((x) => Math.round(x * 1000))).toEqual([600, 500, 600]);
    const o = outlineOf(fit, 4);
    expect(o[0]![0]).toBeLessThan(o[o.length - 1]![0]);
    expect(writeUsdz(fit, { placement: "floor", note: "test" }).readUInt32LE(0)).toBe(0x04034b50);
    expect(() => readGlb(Buffer.from("not a model at all, really not"))).toThrow(/GLB/);
  });
});

describe("link from a design", () => {
  const url = "https://shaheenfaroukdesigns.com/shop/nero-side-table/";
  it("opens only for the exact size that was modelled", () => {
    expect(view3dUrl(url, "ar", "Size: W 38cm H 40cm")).toBe("/view3d/index.html?p=nero-side-table&lang=ar");
    expect(view3dUrl(url, "en", "Size: W 60cm H 40cm")).toBeNull();
    expect(view3dUrl("https://shaheenfaroukdesigns.com/shop/caldera-coffee-table/", "en")).toBeNull();
    expect(view3dUrl(null, "en")).toBeNull();
  });
  it("finds the right one of several sizes", () => {
    const bolya = "https://shaheenfaroukdesigns.com/shop/bolya-planter-pot/", all = models3d(bolya);
    expect(all.length).toBe(3);
    for (const m of all) expect(model3d(bolya, m.variant)?.id).toBe(m.id);
  });
});

describe("progress texts", () => {
  it("has Arabic for every message the jobs write", () => {
    const src = ["src/server/ai/orchestration/pipeline.ts", "src/server/ai/guided-render.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
    const said = [...src.matchAll(/reportProgress\(job\.id, [^,]+, ["`]([^"`$]+)/g)].map((m) => m[1]!).concat(["Changing only this part of the picture: Nero", "Correcting Nero", "Trying again for a better picture", "Rendering a realistic photo with your real products (online AI)", "Checking the picture against the plan"]);
    expect(said.length).toBeGreaterThan(12);
    // The optional 3-D engine and the old light pass keep English texts.
    expect(said.filter((m) => !/3-D|light/.test(m) && progressText(m, "ar") === m)).toEqual([]);
    expect(progressText("Correcting Nero Side Table", "ar")).toBe("جاري تصحيح Nero Side Table");
    expect(progressText("Reading your room", "en")).toBe("Reading your room");
  });
});

describe("repository", () => {
  it.skipIf(!existsSync(".git"))("does not ignore any source file (an ignored route once shipped as a dead link)", () => {
    const ignored = execFileSync("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "src", "public", "scripts", "supabase", "catalog-data"], { encoding: "utf8" });
    expect(ignored.split("\n").filter((f) => f && !/__pycache__|\.DS_Store/.test(f))).toEqual([]);
  });
});
