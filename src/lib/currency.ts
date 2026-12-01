/**
 * Money helpers. All amounts are integer minor units (e.g. cents).
 * Floating point is never used for totals.
 */

export const MINOR_UNITS: Record<string, number> = { EGP: 2, USD: 2, EUR: 2, SAR: 2, AED: 2 };

export function minorUnit(currency: string): number {
  return MINOR_UNITS[currency] ?? 2;
}

/** "5,000" / "5000.50" / "٥٠٠٠" -> minor units (integer), or null. */
export function parseMajorToMinor(input: string, currency: string): number | null {
  const western = input.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[,\s٬]/g, "");
  const m = western.match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) return null;
  const mu = minorUnit(currency);
  const frac = (m[2] ?? "").padEnd(mu, "0").slice(0, mu);
  return Number(BigInt(m[1]!) * 10n ** BigInt(mu) + BigInt(frac || "0"));
}

export function formatMoney(minor: number | null | undefined, currency: string, locale: string = "en"): string {
  if (minor === null || minor === undefined) return locale === "ar" ? "السعر غير معروف" : "Price unknown";
  const mu = minorUnit(currency);
  const hasFraction = minor % 10 ** mu !== 0;
  // Display only: the division happens after all arithmetic is done in integers.
  return new Intl.NumberFormat(locale === "ar" ? "ar-EG" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: hasFraction ? mu : 0,
    maximumFractionDigits: mu,
  }).format(minor / 10 ** mu);
}

export type BudgetLine = { unit_price_minor: number | null; quantity: number };

export type BudgetSummary = {
  subtotal_minor: number;
  unknown_price_items: number;
  delivery: "unknown";
  taxes: "unknown";
  budget_minor: number | null;
  remaining_minor: number | null;
  overrun_minor: number;
  within_budget: boolean | null;
};

/**
 * Deterministic budget calculation. Delivery and taxes are not published
 * by the merchant, so they are reported as unknown — never as zero.
 */
export function computeBudget(lines: BudgetLine[], budgetMinor: number | null): BudgetSummary {
  let subtotal = 0;
  let unknown = 0;
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1) throw new Error("Invalid quantity");
    if (l.unit_price_minor === null) {
      unknown++;
      continue;
    }
    if (!Number.isInteger(l.unit_price_minor) || l.unit_price_minor < 0) throw new Error("Invalid price");
    subtotal += l.unit_price_minor * l.quantity;
  }
  if (!Number.isSafeInteger(subtotal)) throw new Error("Subtotal overflow");
  const remaining = budgetMinor === null ? null : budgetMinor - subtotal;
  return {
    subtotal_minor: subtotal,
    unknown_price_items: unknown,
    delivery: "unknown",
    taxes: "unknown",
    budget_minor: budgetMinor,
    remaining_minor: remaining,
    overrun_minor: remaining !== null && remaining < 0 ? -remaining : 0,
    within_budget: remaining === null ? null : remaining >= 0,
  };
}
