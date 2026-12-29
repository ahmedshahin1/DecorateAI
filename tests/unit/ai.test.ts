import { describe, expect, it } from "vitest";
import { optimiseSelection } from "@/server/ai/budget-optimizer";
import { parseBudget, parseItems, rulesBrief, rulesIntent } from "@/server/ai/rules";
import { DesignPlanSchema, IntentSchema } from "@/server/ai/schemas";
import { extractJson } from "@/server/ai/providers/openai-compatible";
import { chooseVariant, enforceBudget, planDeterministic, type Selection } from "@/server/ai/orchestration/planner";
import type { Candidate } from "@/server/services/catalog";
import { parseDimensions, stripHtml, wooPriceToMinor } from "@/server/services/catalog-import";
import { isPrivateAddress } from "@/lib/safe-fetch";

const cand = (id: string, role: string, price: number, variants: { id: string; label: string; price: number }[] = []): Candidate => ({
  id, name: `Product ${id}`, role, merchant_name: "M", merchant_org_id: "o", min_price_minor: price, max_price_minor: price, currency: "USD", availability: "in_stock",
  image_url: null, official_url: null, materials: ["stone"], colors: ["black"], style_tags: ["modern"], width_cm: null, height_cm: null, depth_cm: null, description: null, score: 0,
  variants: variants.map((v) => ({ id: v.id, label: v.label, price_minor: v.price, availability: "in_stock", color: null, size: null, image_url: null, purchase_url: null, width_cm: null, height_cm: null, depth_cm: null })),
});

describe("best value and premium for the same list", () => {
  it("keeps the list, the quantities and the budget; only the price level changes", () => {
    const byRole = new Map([
      ["coffee_table", [cand("mid", "coffee_table", 50000), cand("low", "coffee_table", 20000), cand("high", "coffee_table", 90000)]],
      ["side_table", [cand("s1", "side_table", 12000), cand("s2", "side_table", 9000), cand("s3", "side_table", 30000)]],
    ]);
    const needs = [{ role: "coffee_table", want: 1, requested: true }, { role: "side_table", want: 2, requested: true }];
    const at = (taste: "value" | "balanced" | "premium", budget: number | null) => { const r = optimiseSelection(needs, byRole, [], budget, taste); return { ids: r.picks.map((p) => `${p.product.id}x${p.quantity}`), total: r.total }; };
    expect(at("value", 200000)).toEqual({ ids: ["lowx1", "s2x2"], total: 38000 });
    expect(at("premium", 200000)).toEqual({ ids: ["highx1", "s3x2"], total: 150000 });
    expect(at("premium", 100000).total).toBeLessThanOrEqual(100000); // premium never breaks the budget
    expect(at("premium", 100000).ids).toHaveLength(2);
  });
});

describe("rules engine", () => {
  it("parses budgets in English and Arabic", () => {
    expect(parseBudget("budget 1500")).toBe(1500);
    expect(parseBudget("show me products under 5,000 EGP")).toBe(5000);
    expect(parseBudget("budget 3k")).toBe(3000);
    expect(parseBudget("ميزانية ٢٠ ألف")).toBe(20000);
    expect(parseBudget("make it modern")).toBeNull();
  });
  it("extracts a brief", () => {
    const b = rulesBrief("Modern living room with walnut wood and black accents, no planters, budget 2000", {});
    expect(b.room_type).toBe("living_room");
    expect(b.styles).toContain("modern");
    expect(b.materials).toContain("walnut");
    expect(b.colors).toContain("black");
    expect(b.exclude_roles).toContain("planter");
    expect(b.budget_max).toBe(2000);
  });
  it("classifies edit commands", () => {
    expect(rulesIntent("Replace the side table with a cheaper one", true)).toMatchObject({ action: "REPLACE_PRODUCT", target_role: "side_table", price_direction: "cheaper" });
    expect(rulesIntent("Move the planter next to the window", true)).toMatchObject({ action: "MOVE_PRODUCT", target_role: "planter", move_to: "window" });
    expect(rulesIntent("put the floor lamp beside the coffee table", true)).toMatchObject({ action: "MOVE_PRODUCT", target_role: "floor_lamp", move_to: "near", near_role: "coffee_table" });
    expect(rulesIntent("move the coffee table a bit to the left", true)).toMatchObject({ action: "MOVE_PRODUCT", target_role: "coffee_table", move_to: "left" });
    expect(rulesIntent("انقل الأصيص جنب الشباك", true)).toMatchObject({ action: "MOVE_PRODUCT", target_role: "planter", move_to: "window" });
    expect(rulesIntent("حرك الترابيزة الجانبية يمين", true)).toMatchObject({ action: "MOVE_PRODUCT", move_to: "right" });
    expect(rulesIntent("put a planter next to the window", true).action).toBe("ADD_PRODUCT");
    expect(rulesIntent("remove the floor lamp", true).action).toBe("REMOVE_PRODUCT");
    expect(rulesIntent("add a pendant light", true).action).toBe("ADD_PRODUCT");
    expect(rulesIntent("change the planter to its black variant", true).action).toBe("CHANGE_VARIANT");
    expect(rulesIntent("Keep the same design but reduce the total budget to 900", true)).toMatchObject({ action: "CHANGE_BUDGET", budget_max: 900 });
    expect(rulesIntent("make the room more modern", true).action).toBe("CHANGE_STYLE");
    expect(rulesIntent("show me alternatives for the coffee table", true).action).toBe("REQUEST_ALTERNATIVES");
    expect(rulesIntent("غير الترابيزة الجانبية بواحدة أرخص", true)).toMatchObject({ action: "REPLACE_PRODUCT", target_role: "side_table", price_direction: "cheaper" });
    expect(rulesIntent("anything", false).action).toBe("GENERATE_DESIGN");
  });
});

describe("AI output validation", () => {
  it("extracts JSON from fenced model output and validates it", () => {
    const raw = 'Sure!\n```json\n{"concept":"x","palette":[],"selections":[{"ref":"P1"}],"layout_constraints":[]}\n```';
    const plan = DesignPlanSchema.parse(extractJson(raw));
    expect(plan.selections[0]).toMatchObject({ ref: "P1", quantity: 1 });
  });
  it("rejects invalid actions", () => {
    expect(() => IntentSchema.parse({ action: "DROP_TABLE" })).toThrow();
  });
});

describe("planner", () => {
  const byRole = new Map<string, Candidate[]>([
    ["coffee_table", [cand("a", "coffee_table", 90000), cand("b", "coffee_table", 30000)]],
    ["planter", [cand("c", "planter", 5000, [{ id: "c1", label: "Size: L", price: 9000 }, { id: "c2", label: "Size: S", price: 5000 }])]],
  ]);
  const brief = rulesBrief("modern", {});
  it("respects the budget deterministically", () => {
    const plan = planDeterministic(brief, ["coffee_table", "planter"], byRole, 40000);
    const total = plan.selections.reduce((s, x) => s + (x.variant?.price_minor ?? x.product.min_price_minor!) * x.quantity, 0);
    expect(total).toBeLessThanOrEqual(40000);
    expect(plan.selections.map((s) => s.product.id)).toEqual(["b", "c"]);
  });
  it("keeps every requested piece by choosing cheaper products before dropping anything", () => {
    const roles = new Map<string, Candidate[]>([
      ["coffee_table", [cand("top", "coffee_table", 50000), cand("ok", "coffee_table", 20000)]],
      ["side_table", [cand("s1", "side_table", 12000), cand("s2", "side_table", 9000)]],
      ["mirror", [cand("m", "mirror", 15000)]],
    ]);
    const b = rulesBrief("a coffee table, two side tables and a mirror", {});
    const sum = (p: ReturnType<typeof planDeterministic>) => p.selections.map((s) => `${s.product.id}×${s.quantity}`);
    expect(sum(planDeterministic(b, b.include_roles, roles, 60000))).toEqual(["ok×1", "s1×2", "m×1"]); // 20 000 + 24 000 + 15 000
    expect(sum(planDeterministic(b, b.include_roles, roles, 54000))).toEqual(["ok×1", "s2×2", "m×1"]);
    expect(sum(planDeterministic(b, b.include_roles, roles, null))).toEqual(["top×1", "s1×2", "m×1"]);
    const tight = planDeterministic(b, b.include_roles, roles, 45000);
    expect(tight.selections.reduce((s, x) => s + x.product.min_price_minor! * x.quantity, 0)).toBeLessThanOrEqual(45000);
    expect(tight.warnings.join(" ")).toMatch(/Not everything fits your budget.*at least/);
  });
  it("warns for roles with no catalog products", () => {
    expect(planDeterministic(brief, ["sink"], byRole, null).warnings[0]).toMatch(/No approved catalog products/);
  });
  it("chooses variants within the cap and by hint", () => {
    const c = byRole.get("planter")![0]!;
    expect(chooseVariant(c, [], 6000)?.id).toBe("c2");
    expect(chooseVariant(c, [], 1000)).toBeUndefined();
  });
  it("enforceBudget swaps to cheaper options", () => {
    const sel: Selection[] = [{ product: byRole.get("coffee_table")![0]!, variant: null, quantity: 1, placement: "", rationale: "" }];
    const out = enforceBudget(sel, byRole, 35000, []);
    expect(out[0]!.product.id).toBe("b");
  });
});

describe("catalog import helpers", () => {
  it("converts Woo prices with integer math", () => {
    expect(wooPriceToMinor("160", 0)).toBe(16000);
    expect(wooPriceToMinor("16050", 2)).toBe(16050);
    expect(wooPriceToMinor("", 0)).toBeNull();
    expect(wooPriceToMinor("1.5", 0)).toBeNull();
  });
  it("parses dimensions; unknown stays null", () => {
    expect(parseDimensions("D 30cm W 30cm H 100cm")).toEqual({ width_cm: 30, height_cm: 100, depth_cm: 30 });
    expect(parseDimensions("all set")).toEqual({ width_cm: null, height_cm: null, depth_cm: null });
  });
  it("strips HTML from untrusted merchant text", () => {
    expect(stripHtml('<p>Hi <b>there</b><script>alert(1)</script></p>')).toBe("Hi there");
  });
});

describe("SSRF guard", () => {
  it("detects private addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "169.254.169.254", "::1", "fd00::1"]) expect(isPrivateAddress(ip)).toBe(true);
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
  });
});

import { findTarget } from "@/server/services/editing";
describe("edit target resolution", () => {
  const items = [
    { id: "1", name_snapshot: "Caleta Coffee Table", design_role: "coffee_table" },
    { id: "2", name_snapshot: "Torché Lamp", design_role: "floor_lamp" },
  ];
  it("never edits a different kind of item when the named role is absent", () => {
    expect(findTarget(items, { target_role: "side_table", target_text: null }, "Replace the side table with a cheaper one")).toBeNull();
  });
  it("matches by role or by product name", () => {
    expect(findTarget(items, { target_role: "floor_lamp", target_text: null }, "cheaper floor lamp")?.id).toBe("2");
    expect(findTarget(items, { target_role: null, target_text: null }, "swap the caleta for something else")?.id).toBe("1");
  });
});

import { mapColumns, parseCsv, sizeKey } from "@/server/services/price-list-import";
describe("price-list CSV helpers", () => {
  it("parses quoted CSV with BOM, commas and escaped quotes", () => {
    expect(parseCsv('﻿"A",B\r\n"x, ""y""",2\n')).toEqual([["A", "B"], ['x, "y"', "2"]]);
  });
  it("maps header aliases", () => {
    expect(mapColumns(["Image URL", "ID", "Title", "Product Size", "Regular Price"])).toEqual({ image: 0, ref: 1, title: 2, size: 3, price: 4 });
  });
  it("compares sizes regardless of order", () => {
    expect(sizeKey("W 40cm H 40cm L 90cm")).toBe(sizeKey("Size: L 90cm H 40cm W 40cm"));
    expect(sizeKey("D 30cm H 100cm")).not.toBe(sizeKey("D 30cm H 110cm"));
  });
});

describe("products and quantities in a request", () => {
  const items = (t: string) => Object.fromEntries(parseItems(t).map((i) => [i.role, i.quantity]));
  it("reads English numbers and never counts one phrase twice", () => {
    expect(items("Modern living room: a coffee table, two side tables, a floor lamp, a pendant light, 2 planters and a mirror. Budget 60000 EGP"))
      .toEqual({ coffee_table: 1, side_table: 2, floor_lamp: 1, pendant_light: 1, planter: 2, mirror: 1 });
    expect(items("three small black side tables and a pair of wall lights")).toEqual({ side_table: 3, wall_light: 2 });
    expect(items("two chairs and a planter")).toEqual({ seating: 2, planter: 1 });
    expect(items("budget 5000, a table lamp")).toEqual({ table_lamp: 1 });
  });
  it("reads Arabic numbers and dual forms", () => {
    expect(items("عايز ترابيزة قهوة وطاولتين جانبيتين و٣ كراسي ومراية")).toEqual({ coffee_table: 1, side_table: 2, seating: 3, mirror: 1 });
    expect(items("اتنين نجفة ومرايتين")).toEqual({ pendant_light: 2, mirror: 2 });
  });
  it("reads Egyptian spelling: any alef and taa marbuta, prefixes, and every form of two", () => {
    expect(items("عايز ليفنج مودرن بطرابيزة قهوة واباجورة وزرعتين، ميزانية 80000 جنيه")).toEqual({ coffee_table: 1, table_lamp: 1, planter: 2 });
    expect(items("طرابيزه قهوه وأباجوره أرضيه ومرايه")).toEqual({ coffee_table: 1, floor_lamp: 1, mirror: 1 });
    expect(items("أباجورتين وابليكين ونجفة")).toEqual({ table_lamp: 2, wall_light: 2, pendant_light: 1 });
    expect(items("زرع كتير")).toEqual({ planter: 1 });
    expect(rulesBrief("اوضه نوم هاديه من غير مرايه", {})).toMatchObject({ room_type: "bedroom", exclude_roles: ["mirror"], include_roles: [] });
    expect(rulesBrief("ليفنج مودرن، ميزانيه ٨٠ الف", {})).toMatchObject({ room_type: "living_room", styles: ["modern"], budget_max: 80000 });
  });
  it("puts the quantities into the brief", () => {
    expect(rulesBrief("two side tables and a coffee table", {}).quantities).toEqual({ side_table: 2 });
  });
});
