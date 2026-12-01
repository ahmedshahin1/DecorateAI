import { describe, expect, it } from "vitest";
import { computeBudget, formatMoney, parseMajorToMinor } from "@/lib/currency";

describe("computeBudget", () => {
  it("sums integer minor units with quantities", () => {
    const b = computeBudget([{ unit_price_minor: 16000, quantity: 2 }, { unit_price_minor: 999, quantity: 1 }], 50000);
    expect(b.subtotal_minor).toBe(32999);
    expect(b.remaining_minor).toBe(17001);
    expect(b.within_budget).toBe(true);
    expect(b.overrun_minor).toBe(0);
  });
  it("reports overrun and unknown prices, never treats delivery/taxes as zero", () => {
    const b = computeBudget([{ unit_price_minor: 60000, quantity: 1 }, { unit_price_minor: null, quantity: 1 }], 50000);
    expect(b.overrun_minor).toBe(10000);
    expect(b.within_budget).toBe(false);
    expect(b.unknown_price_items).toBe(1);
    expect(b.delivery).toBe("unknown");
    expect(b.taxes).toBe("unknown");
  });
  it("has no floating point drift", () => {
    const lines = Array.from({ length: 10 }, () => ({ unit_price_minor: 10, quantity: 1 })); // 0.10 x 10
    expect(computeBudget(lines, null).subtotal_minor).toBe(100);
  });
  it("rejects invalid input", () => {
    expect(() => computeBudget([{ unit_price_minor: 1.5, quantity: 1 }], null)).toThrow();
    expect(() => computeBudget([{ unit_price_minor: 100, quantity: 0 }], null)).toThrow();
  });
});

describe("money parsing/formatting", () => {
  it("parses major units including Arabic digits", () => {
    expect(parseMajorToMinor("5,000", "EGP")).toBe(500000);
    expect(parseMajorToMinor("12.5", "USD")).toBe(1250);
    expect(parseMajorToMinor("٢٠٠٠", "EGP")).toBe(200000);
    expect(parseMajorToMinor("abc", "EGP")).toBeNull();
  });
  it("formats per locale and currency", () => {
    expect(formatMoney(16000, "USD", "en")).toBe("$160");
    expect(formatMoney(1250, "USD", "en")).toBe("$12.50");
    expect(formatMoney(null, "USD", "en")).toBe("Price unknown");
    expect(formatMoney(500000, "EGP", "ar")).toContain("٥٬٠٠٠");
  });
});
