import { progressText } from "@/lib/progress-text";
import { view3dUrl } from "@/lib/view3d";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fitGlb, latheGlb, measureGlb, outlineOf, readGlb } from "@/lib/glb";

const root = join(process.cwd(), "public/view3d");
const products = JSON.parse(readFileSync(join(root, "products.json"), "utf8")) as { slug: string; name: string; role: string; url: string; model: string; sha256: string; size_cm: { w: number; d: number; h: number } }[];

describe("3-D / AR models", () => {
  it("covers a side table, a coffee table and a planter from the approved store", () => {
    expect(products.map((p) => p.role).sort()).toEqual(["coffee_table", "planter", "side_table"]);
    for (const p of products) expect(p.url).toMatch(/^https:\/\/shaheenfaroukdesigns\.com\/shop\//);
  });
  it.each(products)("$name has its catalog size in metres and stands on the floor", (p) => {
    const file = readFileSync(join(root, p.model)), b = measureGlb(readGlb(file));
    expect(createHash("sha256").update(file).digest("hex")).toBe(p.sha256);
    [p.size_cm.w, p.size_cm.h, p.size_cm.d].forEach((cm, i) => expect(b.size[i]! * 100).toBeCloseTo(cm, 1));
    expect(b.min[1]).toBeCloseTo(0, 4);
    expect(b.min[0] + b.max[0]).toBeCloseTo(0, 3); // turns around its own centre
    expect(b.triangles).toBeLessThan(100_000);
    expect(file.length).toBeLessThan(5_000_000);
  });
  it("resizes and re-centres a model, and reads its outline back", () => {
    const glb = readGlb(latheGlb({ name: "x", profile: [[0.2, 0], [0.4, 0.3], [0.45, 0.4]], texture: Buffer.from([1, 2, 3]), textureMetres: 0.5, roughness: 1 }));
    const fit = readGlb(fitGlb(glb, [0.6, 0.5, 0.6]));
    expect(measureGlb(fit).size.map((x) => Math.round(x * 1000))).toEqual([600, 500, 600]);
    const o = outlineOf(fit, 4);
    expect(o[0]![0]).toBeLessThan(o[o.length - 1]![0]);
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
