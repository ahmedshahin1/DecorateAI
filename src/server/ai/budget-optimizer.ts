/**
 * BUDGET OPTIMISATION — the best complete selection the money allows, exactly.
 *
 * Every requested piece matters more than any single nicer piece: the client asked for a mirror AND two side tables, so
 * an expensive coffee table must not push them out. The search is exact (all combinations of product, variant and
 * quantity per role, merged role by role keeping only the non-dominated cost/value pairs), deterministic and uses
 * integer minor units from the catalog.
 *
 *   value = requested pieces present (dominant) + room-default pieces (small) + catalog relevance rank (tie-breaker)
 *
 * `taste` makes the alternatives for the same list: "value" prefers the lower prices of each kind, "premium" the higher
 * ones. The list, the quantities and the budget count the same in all three.
 */
import { formatMoney } from "@/lib/currency";
import type { Candidate, CandidateVariant } from "@/server/services/catalog";

export type RoleNeed = { role: string; want: number; /** named by the client, not only a default for the room */ requested: boolean };
export type Pick = { role: string; product: Candidate; variant: CandidateVariant | null; quantity: number; unit: number };
export type OptimisedSelection = { picks: Pick[]; total: number; /** cheapest total that contains every requested piece */ minimumForAll: number | null; warnings: string[] };

const label = (r: string) => r.replace(/_/g, " ");
export type Taste = "value" | "balanced" | "premium";
type Option = { cost: number; value: number; pick: Pick | null };
type State = { cost: number; value: number; picks: Pick[] };

function optionsFor(n: RoleNeed, cands: Candidate[], hints: string[], budget: number | null, taste: Taste): Option[] {
  const prices = cands.flatMap((c) => (c.variants.length ? c.variants.map((v) => v.price_minor) : [c.min_price_minor])).filter((p): p is number => p !== null && p > 0).sort((a, b) => a - b);
  const level = (p: number) => (prices.length > 1 ? prices.indexOf(p) / (prices.length - 1) : 0.5); // 0 = cheapest of its kind, 1 = dearest
  const h = hints.map((x) => x.toLowerCase());
  const out: Option[] = [];
  cands.forEach((c, rank) => {
    const vs: { v: CandidateVariant | null; price: number | null }[] = c.variants.length ? c.variants.map((v) => ({ v, price: v.price_minor })) : [{ v: null, price: c.min_price_minor }];
    for (const { v, price } of vs) {
      if (price === null || price <= 0) continue; // a product without an official price is never offered
      const match = v && h.some((x) => `${v.label} ${v.color ?? ""}`.toLowerCase().includes(x)) ? 2 : 0;
      for (let k = 1; k <= n.want; k++) {
        const cost = price * k;
        if (budget !== null && cost > budget) break;
        const present = n.requested ? 40 + 100 * k : 20 + k;
        const like = taste === "balanced" ? 0 : 30 * (taste === "premium" ? level(price) : 1 - level(price));
        out.push({ cost, value: present + like + 10 * (1 - rank / Math.max(1, cands.length)) + match, pick: { role: n.role, product: c, variant: v, quantity: k, unit: price } });
      }
    }
  });
  return out;
}

/** Keeps the states no other state beats on both cost and value (cheapest first). */
function pareto(states: State[]): State[] {
  states.sort((a, b) => a.cost - b.cost || b.value - a.value);
  const out: State[] = [];
  let best = -1;
  for (const s of states) if (s.value > best + 1e-9) { out.push(s); best = s.value; }
  return out;
}

export function optimiseSelection(needs: RoleNeed[], byRole: Map<string, Candidate[]>, hints: string[], budget: number | null, taste: Taste = "balanced"): OptimisedSelection {
  const warnings: string[] = [];
  let states: State[] = [{ cost: 0, value: 0, picks: [] }];
  let minimum: number | null = 0;
  let currency = "";
  for (const n of needs) {
    const cands = byRole.get(n.role) ?? [];
    currency ||= cands[0]?.currency ?? "";
    if (!cands.length) {
      warnings.push(`No approved catalog products available for "${label(n.role)}".`);
      continue;
    }
    if (n.requested && minimum !== null) {
      const cheapest = Math.min(...cands.flatMap((c) => (c.variants.length ? c.variants.map((v) => v.price_minor) : [c.min_price_minor])).filter((p): p is number => p !== null && p > 0));
      minimum = Number.isFinite(cheapest) ? minimum + cheapest * n.want : minimum;
    }
    const opts = optionsFor(n, cands, hints, budget, taste);
    const next = [...states]; // leaving the role out
    for (const s of states) for (const o of opts) if (budget === null || s.cost + o.cost <= budget) next.push({ cost: s.cost + o.cost, value: s.value + o.value, picks: [...s.picks, o.pick!] });
    states = pareto(next);
  }
  const best = states[states.length - 1]!;
  const short = needs.filter((n) => n.requested && (byRole.get(n.role) ?? []).length).map((n) => ({ n, got: best.picks.find((p) => p.role === n.role)?.quantity ?? 0 })).filter((x) => x.got < x.n.want);
  if (short.length && budget !== null) {
    warnings.push(`Not everything fits your budget: ${short.map((x) => (x.got ? `${x.got} of ${x.n.want} ${label(x.n.role)}s` : `no ${label(x.n.role)}`)).join(", ")}. All the pieces you asked for cost at least ${formatMoney(minimum!, currency)}; your budget is ${formatMoney(budget, currency)}.`);
  }
  for (const n of needs) if (!n.requested && budget !== null && (byRole.get(n.role) ?? []).length && !best.picks.some((p) => p.role === n.role)) warnings.push(`Skipped "${label(n.role)}": nothing fits the remaining budget.`);
  return { picks: best.picks, total: best.cost, minimumForAll: minimum, warnings };
}
