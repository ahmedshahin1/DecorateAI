"use client";
/** Merchant price-list CSV: choose file → preview (validation, matches, problems) → apply. */
import { useState } from "react";
import { formatMoney } from "@/lib/currency";

type Summary = Record<string, number>;
type Preview = {
  mode: "preview" | "apply";
  currency: string;
  summary: Summary;
  written?: number;
  problems: { line: number; title: string; size?: string; reason?: string }[];
  changes?: { line: number; action: string; matchedBy?: string; title: string; size: string; price_minor: number | null }[];
};

const LABELS: Record<string, string> = {
  update_variant: "Prices updated on existing sizes",
  update_product: "Prices updated on products",
  add_variant: "New sizes added to existing products",
  new_product: "Rows creating new products",
  new_products_distinct: "New products",
  duplicate: "Identical duplicate rows (ignored)",
  skip: "Rows skipped (see list)",
  total: "Rows in file",
};

export function PriceListImport({ orgId, currencies }: { orgId: string; currencies: string[] }) {
  const [file, setFile] = useState<File | null>(null);
  const [currency, setCurrency] = useState(currencies.includes("EGP") ? "EGP" : currencies[0] ?? "EGP");
  const [result, setResult] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (mode: "preview" | "apply") => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("currency", currency);
    fd.append("mode", mode);
    try {
      const res = await fetch(`/api/merchant/${orgId}/price-list`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Import failed");
      setResult(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-6 border-t border-line pt-6" data-testid="price-list-import">
      <h3 className="mb-1 text-lg">Price list (CSV)</h3>
      <p className="mb-3 text-sm text-muted">
        Columns: Image URL, ID, Title, Product Size, Regular Price.{" "}
        <a className="underline" href={`/api/merchant/${orgId}/price-list`}>Download the template</a>. Prices are added in the selected currency — nothing is converted.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input type="file" accept=".csv,text/csv" aria-label="Price list CSV" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); }} />
        <select className="input w-24" value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label="Currency">
          {[...new Set(["EGP", "USD", ...currencies])].map((c) => <option key={c}>{c}</option>)}
        </select>
        <button className="btn btn-ghost btn-sm" disabled={!file || busy} onClick={() => send("preview")}>Preview</button>
        {result?.mode === "preview" && <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => send("apply")}>Apply import</button>}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {result && (
        <div className="mt-4 text-sm">
          {result.mode === "apply" && <p className="mb-2 font-medium text-sage">Imported: {result.written} prices written.</p>}
          <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            {Object.entries(result.summary).map(([k, v]) => (
              <div key={k} className="contents"><dt className="text-muted">{LABELS[k] ?? k}</dt><dd className="text-end">{v}</dd></div>
            ))}
          </dl>
          {result.changes && result.changes.length > 0 && (
            <details className="mt-3"><summary className="cursor-pointer">Sample of changes</summary>
              <ul className="mt-2 space-y-1 text-xs text-muted">{result.changes.map((c) => <li key={c.line}>line {c.line}: {c.title} {c.size && `(${c.size})`} → {formatMoney(c.price_minor, result.currency)} · {c.action.replace("_", " ")}{c.matchedBy ? ` by ${c.matchedBy.replace("_", " + ")}` : ""}</li>)}</ul>
            </details>
          )}
          {result.problems.length > 0 && (
            <details className="mt-3" open={result.mode === "preview"}><summary className="cursor-pointer">Rows that will not be imported ({result.problems.length})</summary>
              <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto text-xs text-muted">{result.problems.map((p) => <li key={p.line}>line {p.line}: {p.title || "(no title)"} {p.size && `(${p.size})`} — {p.reason}</li>)}</ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
