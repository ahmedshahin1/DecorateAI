import { describe, expect, it } from "vitest";
import { chatExamples, roleName, shownText } from "@/lib/shown-text";
import { parseItems, rulesIntent } from "@/server/ai/rules";
import { DESIGN_ROLES } from "@/server/ai/schemas";

describe("texts the client reads", () => {
  it("shows the assistant's sentences in Arabic and keeps product names and unknown text", () => {
    expect(shownText("Matches your preference for natural, stone.", "ar")).toBe("يناسب ذوقك: طبيعي، حجر.");
    expect(shownText("A warm modern living room built around real pieces from the catalog in natural tones.\n\nI selected 4 real catalog products within your budget.", "ar"))
      .toBe("غرفة معيشة بستايل مودرن دافئ من منتجات حقيقية في الكتالوج، ألوان: طبيعي.\n\nاخترت 4 منتجات حقيقية من الكتالوج في حدود ميزانيتك.");
    expect(shownText("Added Soluna Lamp. The product list and total are updated; the picture still shows the previous version until you press “Update visualization”.", "ar")).toMatch(/^تمت إضافة Soluna Lamp\. تم تحديث/);
    expect(shownText("Something new.", "ar")).toBe("Something new.");
    expect(shownText("Matches your preference for natural.", "en")).toBe("Matches your preference for natural.");
  });
  it("has an Arabic name for every product kind, and the app understands that name", () => {
    for (const r of DESIGN_ROLES) {
      expect(roleName(r, "ar")).toMatch(/[\u0600-\u06FF]/);
      if (!["bathroom", "kitchen", "outdoor", "other"].includes(r)) expect([r, parseItems(roleName(r, "ar"))[0]?.role]).toEqual([r, r]);
    }
  });
  it("offers examples about products in the design, which the app carries out", () => {
    for (const locale of ["en", "ar"]) {
      const kinds = chatExamples(["coffee_table", "floor_lamp", "planter"], locale).map((s) => rulesIntent(s, true));
      expect(kinds.map((k) => [k.action, k.target_role])).toEqual([["REPLACE_PRODUCT", "coffee_table"], ["ADD_PRODUCT", "mirror"], ["REQUEST_ALTERNATIVES", "planter"], ["REMOVE_PRODUCT", "planter"]]);
      for (const s of chatExamples(null, locale)) { expect(parseItems(s).length).toBeGreaterThan(1); expect(rulesIntent(s, false).budget_max).toBeGreaterThan(30000); }
    }
  });
});
