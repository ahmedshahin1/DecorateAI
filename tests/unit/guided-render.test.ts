import { describe, expect, it } from "vitest";
import sharp, { type OverlayOptions } from "sharp";
import { buildGuidedPrompt, guidedRender, NEEDS_REPAIR, standsThere, type GuidedProduct } from "@/server/ai/guided-render";
import { verifyRender, type InstanceVerdict, type VerifyInstance } from "@/server/ai/verify-render";
import { applyVerification, editPlan, unacceptable, type ProductOutcome, type SavedLayout } from "@/server/ai/orchestration/pipeline";
import type { ImageProvider, ImageRequest } from "@/server/ai/types";

const W = 640, H = 480;
const svg = (b: string, w = W, h = H) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${b}</svg>`);
/** A plain room: wall, window, floor boards. */
const room = () => sharp(svg(`<rect width="640" height="480" fill="#dedbd4"/><rect x="60" y="70" width="130" height="160" fill="#a9c4dd" stroke="#fff" stroke-width="8"/><rect y="320" width="640" height="160" fill="#b98a5e"/>${[...Array(9)].map((_, i) => `<line x1="${i * 80}" y1="320" x2="${i * 120 - 160}" y2="480" stroke="#8f6844" stroke-width="2"/>`).join("")}`)).jpeg({ quality: 95 }).toBuffer();
const shapes = {
  table: { svg: `<ellipse cx="60" cy="18" rx="58" ry="16" fill="#1c1a1a"/><path d="M40 22 L80 22 L88 110 L32 110 Z" fill="#2b2727"/>`, w: 120, h: 120 },
  lamp: { svg: `<circle cx="35" cy="34" r="32" fill="#f7e7c4"/><path d="M35 66 L60 190 L10 190 Z" fill="#c8482f"/>`, w: 70, h: 200 },
};
const png = (k: keyof typeof shapes) => sharp(svg(shapes[k].svg, shapes[k].w, shapes[k].h)).png().toBuffer();
async function scene() {
  const r = await room();
  const instances: VerifyInstance[] = [
    { key: "lamp", index: 0, name: "Red Lamp", role: "floor_lamp", rect: { x: 470, y: 190, w: 70, h: 200 }, layer: { input: await png("lamp"), left: 470, top: 190 } },
    { key: "table", index: 0, name: "Black Table", role: "side_table", rect: { x: 260, y: 300, w: 120, h: 120 }, layer: { input: await png("table"), left: 260, top: 300 } },
  ];
  const draw = (list: VerifyInstance[], extra: OverlayOptions[] = []) => sharp(r).composite([...list.map((i) => i.layer!), ...extra]).jpeg({ quality: 95 }).toBuffer();
  const products: GuidedProduct[] = instances.map((i) => ({ key: i.key, name: i.name, role: i.role, quantity: 1, reference: Buffer.from("x"), drawn: true }));
  return { room: r, guide: await draw(instances), instances, products, draw };
}
/** "same" = the model returns exactly the picture it was given (a correction gets a zoomed part, not the whole room). */
const editor = (outputs: (Buffer | Error | "same")[], refs = 5): ImageProvider & { calls: ImageRequest[] } => {
  const calls: ImageRequest[] = [];
  return { calls, info: { id: "fake", label: "fake", model: "fake", isMock: true, capabilities: { imageInput: true, imageOutput: true, imageEditing: true, multipleReferenceImages: refs, structuredOutput: false } } as unknown as ImageProvider["info"],
    async render(req) { calls.push(req); const o = outputs[Math.min(calls.length - 1, outputs.length - 1)]!; if (o instanceof Error) throw o; return { bytes: o === "same" ? Buffer.from(req.roomImageDataUri!.split(",")[1]!, "base64") : o, mime: "image/jpeg", fidelity: "reference_edit", provider: "fake", model: "fake", referencesUsed: req.referenceImages?.length ?? 0 }; } };
};
const base = { width: W, height: H, seed: 1, maxGenerations: 2 };

describe("checking a picture against the plan", () => {
  it("passes a correct picture and names missing, swapped and extra objects", async () => {
    const s = await scene();
    const v = (result: Buffer) => verifyRender({ room: s.room, guide: s.guide, result, width: W, height: H, instances: s.instances });
    expect(await v(s.guide)).toMatchObject({ available: true, passed: true, correct: 2, requested: 2, extras: [] });
    const missing = await v(await s.draw([s.instances[0]!]));
    expect(missing.passed).toBe(false);
    expect(missing.instances.find((i) => i.key === "table")!.verdict).toBe("missing");
    const swapped = await v(await s.draw([s.instances[0]!], [{ input: await sharp(await png("lamp")).resize(120, 120, { fit: "fill" }).png().toBuffer(), left: 260, top: 300 }]));
    expect(swapped.instances.find((i) => i.key === "table")!.verdict).toBe("wrong_product");
    const lampAt = async (k: number) => { const w = Math.round(70 * k), h = Math.round(200 * k); return v(await s.draw([s.instances[1]!], [{ input: await sharp(await png("lamp")).resize(w, h, { fit: "fill" }).png().toBuffer(), left: Math.round(505 - w / 2), top: 390 - h }])); };
    expect((await lampAt(1.1)).instances.find((i) => i.key === "lamp")!.verdict).toBe("ok");
    const huge = (await lampAt(1.7)).instances.find((i) => i.key === "lamp")!;
    expect(NEEDS_REPAIR.has(huge.verdict)).toBe(true); // its details no longer line up, so it may be called wrong instead of too big
    expect(huge.size![1]).toBeGreaterThan(1.4);
    const extra = await v(await s.draw(s.instances, [{ input: await png("table"), left: 40, top: 330 }]));
    expect(extra.extras.length).toBeGreaterThan(0);
    expect(extra.passed).toBe(false);
  }, 240_000);
});

describe("the size of a hanging lamp", () => {
  it("accepts the planned size and rejects a lamp drawn 1.7 times too wide", async () => {
    const r = await room();
    const lamp = (k: number) => sharp(svg(`<path d="M8 40 L16 8 L52 8 L60 40 Z" fill="#7a4630"/>`, 68, 48)).resize(Math.round(68 * k), Math.round(48 * k)).png().toBuffer();
    const draw = async (k: number) => sharp(r).composite([{ input: await lamp(k), left: Math.round(354 - 34 * k), top: 110 }]).jpeg({ quality: 95 }).toBuffer();
    const instances: VerifyInstance[] = [{ key: "p", index: 0, name: "Pendant", role: "pendant_light", rect: { x: 320, y: 110, w: 68, h: 48 }, layer: { input: await lamp(1), left: 320, top: 110 } }];
    const v = async (k: number) => (await verifyRender({ room: r, guide: await draw(1), result: await draw(k), width: W, height: H, instances })).instances[0]!;
    expect((await v(1)).verdict).toBe("ok");
    expect((await v(1.2)).size![0]).toBeCloseTo(1.2, 1);
    const big = await v(1.7);
    expect(NEEDS_REPAIR.has(big.verdict)).toBe(true);
    expect(big.size![0]).toBeGreaterThan(1.5);
    expect(big.drawn!.w).toBeGreaterThan(84); // 52 px × 1.7: the whole wrong lamp is known, so a correction can remove all of it
  }, 240_000);
  it("rejects a terracotta shade that was drawn as a lit amber one, and accepts it a little lighter", async () => {
    const r = await room();
    const lamp = (c: string) => sharp(svg(`<path d="M8 40 L16 8 L52 8 L60 40 Z" fill="${c}"/>`, 68, 48)).png().toBuffer();
    const draw = async (c: string) => sharp(r).composite([{ input: await lamp(c), left: 320, top: 110 }]).jpeg({ quality: 95 }).toBuffer();
    const instances: VerifyInstance[] = [{ key: "p", index: 0, name: "Pendant", role: "pendant_light", rect: { x: 320, y: 110, w: 68, h: 48 }, layer: { input: await lamp("#be7f6c"), left: 320, top: 110 } }];
    const v = async (c: string) => (await verifyRender({ room: r, guide: await draw("#be7f6c"), result: await draw(c), width: W, height: H, instances })).instances[0]!;
    expect((await v("#c98a76")).verdict).toBe("ok");
    expect(await v("#d29a55")).toMatchObject({ verdict: "wrong_product", note: "its colour is different from the product photo" });
  }, 240_000);
});

describe("what a correction clears away", () => {
  const planned = { x: 300, y: 120, w: 60, h: 40 };
  it("takes the same lamp in the wrong place away, seen by its cord, but not an object far from it", () => {
    const cord = { rect: { x: 370, y: 20, w: 70, h: 70 } }, far = { rect: { x: 560, y: 60, w: 50, h: 90 } };
    expect(standsThere({ verdict: "missing", drawn: null }, planned, [cord, far], true, W, H)).toEqual({ x: 370, y: 20, w: 70, h: 140 });
    expect(standsThere({ verdict: "missing", drawn: null }, planned, [far], true, W, H)).toBeNull();
  });
  it("uses the drawn size of a wrong piece, never a guess for a missing one", () => {
    const drawn = { x: 280, y: 110, w: 100, h: 60 };
    expect(standsThere({ verdict: "wrong_size", drawn }, planned, [], false, W, H)).toEqual(drawn);
    expect(standsThere({ verdict: "missing", drawn }, planned, [], false, W, H)).toBeNull();
  });
});

describe("prompt", () => {
  it("states the size of small hanging lamps only", () => {
    const p = (key: string, role: string): GuidedProduct => ({ key, name: key, role, quantity: 1, reference: Buffer.alloc(0), drawn: true });
    const i = (key: string, role: string, w: number) => ({ key, index: 0, name: key, role, rect: { x: 10, y: 10, w, h: 40 }, layer: null });
    const make = (w: number, repair = false) => buildGuidedPrompt({ products: [p("table", "coffee_table"), p("bell", "pendant_light")], instances: [i("table", "coffee_table", 60), i("bell", "pendant_light", w)], width: 1000, references: ["table", "bell"], repair });
    expect(make(34)).toContain("The pendant light is small: only 3% of the picture width");
    expect(make(34, true)).toContain("only 3%");
    expect(make(200)).not.toContain("is small");
    expect(make(34)).not.toContain("coffee table is small");
  });
  it("names the colour of plain products", () => {
    const p: GuidedProduct = { key: "lamp", name: "Lamp", role: "table_lamp", quantity: 1, reference: Buffer.alloc(0), drawn: true, colour: "white" };
    const text = (colour: string | null) => buildGuidedPrompt({ products: [{ ...p, colour }], instances: [{ key: "lamp", index: 0, name: "Lamp", role: "table_lamp", rect: { x: 10, y: 10, w: 200, h: 200 }, layer: null }], width: 1000, references: ["lamp"] });
    expect(text("white")).toContain("1 Lamp (white table lamp, on the left)");
    expect(text(null)).toContain("1 Lamp (table lamp, on the left)");
  });
});

describe("guided render", () => {
  it("draws every product in the guide, so more products than reference photos still go through", async () => {
    const s = await scene();
    const e = editor([s.guide], 1);
    const r = await guidedRender(e, { ...base, ...s });
    expect(r.verification!.passed).toBe(true);
    expect(r.generations).toBe(1);
    expect(e.calls[0]!.referenceImages).toHaveLength(1);
    expect(e.calls[0]!.prompt).toContain("exactly 2 products");
    expect(e.calls[0]!.prompt).toContain("Black Table");
  }, 240_000);
  it("repairs only the missing product, then stops at the limit", async () => {
    const s = await scene();
    const first = await s.draw([s.instances[0]!]);
    const e = editor([first, "same"]);
    const r = await guidedRender(e, { ...base, ...s });
    expect(r.attempts.map((a) => a.step)).toEqual(["generate", "repair"]);
    expect(r.attempts[1]!.products).toEqual(["Black Table"]);
    expect(e.calls[1]!.prompt).not.toContain("Red Lamp");
    expect(r.verification!.passed).toBe(true);
    // Only the area around the table was sent for correction; the rest keeps its pixels.
    const px = (b: Buffer) => sharp(b).extract({ left: 40, top: 40, width: 180, height: 200 }).removeAlpha().raw().toBuffer();
    const [p, q] = await Promise.all([px(s.room), px(r.image)]); // the client's own photo, saved as JPEG a few times (hard window edges)
    expect(p.reduce((m, x, i) => m + Math.abs(x - q[i]!), 0) / p.length).toBeLessThan(1.5);
    expect(p.reduce((m, x, i) => Math.max(m, Math.abs(x - q[i]!)), 0)).toBeLessThan(20);
    const never = editor([await s.draw([s.instances[0]!])]);
    const r2 = await guidedRender(never, { ...base, ...s });
    expect(never.calls).toHaveLength(2);
    expect(r2.verification!.passed).toBe(false);
  }, 240_000);
  it("shows the client's own room where the AI added an object, without another AI call", async () => {
    const s = await scene();
    const e = editor([await s.draw(s.instances, [{ input: await png("table"), left: 40, top: 330 }])]);
    const r = await guidedRender(e, { ...base, ...s });
    expect(e.calls).toHaveLength(1);
    expect(r.attempts.map((a) => a.step)).toEqual(["generate"]);
    expect(r.verification).toMatchObject({ passed: true, extras: [] });
    const there = (b: Buffer) => sharp(b).extract({ left: 60, top: 340, width: 80, height: 100 }).removeAlpha().raw().toBuffer();
    const [p, q] = await Promise.all([there(s.room), there(r.image)]);
    expect(p.reduce((m, x, i) => m + Math.abs(x - q[i]!), 0) / p.length).toBeLessThan(4);
  }, 240_000);
  it("keeps the first picture when a correction fails, and reports the error when nothing was made", async () => {
    const s = await scene();
    const r = await guidedRender(editor([await s.draw([s.instances[0]!]), new Error("quota")]), { ...base, ...s });
    expect(r.generations).toBe(1);
    expect(r.verification!.correct).toBe(1);
    await expect(guidedRender(editor([new Error("quota")]), { ...base, ...s })).rejects.toThrow("quota");
  }, 240_000);
  it("describes products that have only a staged photo", () => {
    const p: GuidedProduct = { key: "k", name: "Kanop", role: "coffee_table", quantity: 1, reference: Buffer.alloc(0), drawn: false, size: "110 cm wide" };
    const text = buildGuidedPrompt({ products: [p], instances: [{ key: "k", index: 0, name: "Kanop", role: "coffee_table", rect: { x: 0, y: 0, w: 10, h: 10 }, layer: null }], width: 640, references: ["k"] });
    expect(text).toContain("Also place, as real objects: 1 Kanop (coffee table, on the left) = image 2, 110 cm wide");
  });
});

describe("item states", () => {
  const inst = (key: string, verdict: InstanceVerdict, index = 0) => ({ key, index, name: key, verdict, likeProduct: 0, likeRoom: 0, colourShift: 0, size: null, drawn: null, note: "n" });
  const v = (instances: ReturnType<typeof inst>[], more = {}) => ({ available: true, passed: false, requested: instances.length, correct: instances.filter((i) => i.verdict === "ok").length, instances, extras: [], room: { kept: true, similarity: 0.9 }, ms: 1, ...more });
  const row = (item_id: string, placed = 1): ProductOutcome => ({ item_id, product_id: item_id, name: item_id, quantity: placed, placed, status: "rendered", stage: "" });
  it("reports missing, wrong and unchecked products separately", () => {
    const o = [row("a"), row("b", 2), row("c"), row("d")];
    applyVerification(o, v([inst("a", "ok"), inst("b", "ok"), inst("b", "missing", 1), inst("c", "wrong_product"), inst("d", "uncertain")]));
    expect(o.map((x) => [x.status, x.placed])).toEqual([["rendered", 1], ["missing", 1], ["wrong", 0], ["unchecked", 1]]);
    const u = [row("a")];
    applyVerification(u, null);
    expect(u[0]!.status).toBe("unchecked");
  });
  it("never shows a changed room, an unplanned object or a mostly wrong picture", () => {
    expect(unacceptable(v([inst("a", "ok"), inst("b", "missing")]))).toBeNull();
    expect(unacceptable(v([inst("a", "ok"), inst("b", "missing"), inst("c", "missing")]))).toMatch(/1 of 3/);
    expect(unacceptable(v([inst("a", "ok")], { room: { kept: false, similarity: 0.2 } }))).toMatch(/room/);
    expect(unacceptable(v([inst("a", "ok")], { extras: [{ rect: { x: 0, y: 0, w: 1, h: 1 }, area: 9, note: "" }] }))).toMatch(/not in your list/);
  });
});

describe("editing a finished picture", () => {
  const raw = (b: Buffer) => sharp(b).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
  /** Largest mean colour difference inside a rectangle. */
  const change = async (a: Buffer, b: Buffer, r: { x: number; y: number; w: number; h: number }) => {
    const [p, q] = await Promise.all([raw(a), raw(b)]);
    let s = 0, n = 0;
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) for (let c = 0; c < 3; c++) { s += Math.abs(p[(y * W + x) * 3 + c]! - q[(y * W + x) * 3 + c]!); n++; }
    return s / n;
  };

  it("removes a product by putting the client's room back, without calling the AI", async () => {
    const s = await scene(), lamp = s.instances[0]!, table = s.instances[1]!;
    const e = editor([new Error("must not be called")]);
    const r = await guidedRender(e, { ...base, room: s.room, guide: await s.draw([lamp]), instances: [lamp], products: s.products.slice(0, 1), start: { image: s.guide, fresh: new Set(), gone: [{ rect: table.rect, floor: true }] } });
    expect(e.calls).toHaveLength(0);
    expect(r.generations).toBe(0);
    expect(r.attempts.map((a) => a.step)).toEqual(["remove"]);
    expect(r.verification!.passed).toBe(true);
    expect(await change(r.image, s.room, table.rect)).toBeLessThan(4);
    expect(await change(r.image, s.guide, lamp.rect)).toBeLessThan(2);
  }, 240_000);

  it("adds a product by changing only its own area", async () => {
    const s = await scene(), lamp = s.instances[0]!, table = s.instances[1]!;
    const before = await s.draw([lamp]), e = editor(["same"]);
    const r = await guidedRender(e, { ...base, ...s, start: { image: before, fresh: new Set(["table#0"]), gone: [] } });
    expect(r.attempts.map((a) => a.step)).toEqual(["edit"]);
    expect(r.verification!.passed).toBe(true);
    expect(e.calls[0]!.prompt).toContain("Black Table");
    expect(e.calls[0]!.prompt).not.toContain("Red Lamp");
    expect(e.calls[0]!.referenceImages).toHaveLength(1);
    expect(await change(r.image, before, lamp.rect)).toBeLessThan(2);
    expect(await change(r.image, before, { x: 0, y: 0, w: 200, h: 480 })).toBeLessThan(2);
  }, 240_000);
});

describe("what an edit changes", () => {
  const inst = (index: number, X: number, extra = {}) => ({ index, X, Z: 300, mount: "floor", rect: { x: X, y: 0, w: 10, h: 10 }, ...extra }) as never;
  const layout: SavedLayout = { room_image_id: "r", camera: "c", items: [
    { key: "a", product_id: "table", variant_id: null, role: "coffee_table", instances: [inst(0, 0)] },
    { key: "b", product_id: "side", variant_id: "v1", role: "side_table", instances: [inst(0, -100), inst(1, 100)] },
    { key: "c", product_id: "bowl", variant_id: null, role: "decor", instances: [inst(0, 0, { mount: "surface", supportKey: "a0" })] },
  ] };
  const want = (key: string, productId: string, role: string, quantity = 1, variantId: string | null = null) => ({ key, productId, role, quantity, variantId });

  it("keeps the rest in place and puts a replacement where the old piece stood", () => {
    const p = editPlan(layout, [want("1", "table", "coffee_table"), want("2", "new-side", "side_table", 2), want("3", "bowl", "decor")]);
    expect(p.pinned.get("1")).toHaveLength(1);
    expect((p.pinned.get("3")![0] as unknown as { supportKey: string }).supportKey).toBe("10"); // the table's key in the new version
    expect(p.prefer.get("2")).toEqual([{ X: -100, Z: 300 }, { X: 100, Z: 300 }]);
    expect(p).toMatchObject({ kept: 2, fresh: 2 });
    expect(p.removed).toHaveLength(2);
  });
  it("moves only the piece with a new wish, once", () => {
    const at = (l: SavedLayout, movedAt: number) => editPlan(l, [want("1", "table", "coffee_table"), { ...want("2", "side", "side_table", 2, "v1"), movedAt }, want("3", "bowl", "decor")]);
    const p = at(layout, 5);
    expect(p).toMatchObject({ kept: 2, fresh: 2 });
    expect(p.from.get("2")).toEqual([{ X: -100, Z: 300 }, { X: 100, Z: 300 }]);
    expect(p.prefer.has("2")).toBe(false);
    const drawn = { ...layout, items: layout.items.map((i) => (i.product_id === "side" ? { ...i, moved_at: 5 } : i)) };
    expect(at(drawn, 5)).toMatchObject({ kept: 4, fresh: 0 });
    expect(at(drawn, 6)).toMatchObject({ kept: 2, fresh: 2 });
  });
  it("handles quantity changes, another colour and pieces that lose their table", () => {
    const fewer = editPlan(layout, [want("1", "table", "coffee_table"), want("2", "side", "side_table", 1, "v1"), want("3", "bowl", "decor")]);
    expect(fewer).toMatchObject({ kept: 3, fresh: 0 });
    expect(fewer.removed).toHaveLength(1);
    expect(editPlan(layout, [want("2", "side", "side_table", 2, "v2")]).pinned.has("2")).toBe(false);
    const noTable = editPlan(layout, [want("2", "side", "side_table", 2, "v1"), want("3", "bowl", "decor")]);
    expect(noTable.pinned.get("3")).toHaveLength(0);
    expect(noTable.removed.map((r) => r.item.key).sort()).toEqual(["a", "c"]);
  });
});
