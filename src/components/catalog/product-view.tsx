"use client";
/* eslint-disable @next/next/no-img-element -- merchant images are hot-linked as published */
/** One product: photos, exact sizes with their prices, and the 3-D / AR view of the chosen size when it has a checked model. */
import { useState } from "react";
import { formatMoney } from "@/lib/currency";
import type { Locale } from "@/lib/i18n";
import type { Model3d } from "@/lib/view3d";
import { Viewer3d } from "./viewer-3d";

export type ViewVariant = { id: string; label: string; price_minor: number | null; model: string | null };
type Text = { sizes: string; in3d: string; no3d: string; photos: string };

export function ProductView({ locale, name, images, variants, models, currency, initial, t }: { locale: Locale; name: string; images: string[]; variants: ViewVariant[]; models: Model3d[]; currency: string; initial: string | null; t: Text }) {
  const [chosen, setChosen] = useState(variants.find((v) => v.id === initial)?.id ?? variants.find((v) => v.model)?.id ?? variants[0]?.id ?? null);
  const [photo, setPhoto] = useState(0);
  const v = variants.find((x) => x.id === chosen) ?? null, has = models.length > 0 && (!v || v.model !== null || !variants.length);
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <div>
        {images[photo] && <img src={images[photo]} alt={name} className="panel aspect-square w-full bg-white object-contain" />}
        {images.length > 1 && (
          <div className="mt-2 flex gap-2 overflow-x-auto" aria-label={t.photos}>
            {images.map((src, k) => <button key={src} onClick={() => setPhoto(k)} aria-pressed={k === photo} className={`h-16 w-16 shrink-0 overflow-hidden rounded border ${k === photo ? "border-ink" : "border-line"}`}><img src={src} alt="" className="h-full w-full object-cover" loading="lazy" /></button>)}
          </div>
        )}
      </div>
      <div className="grid content-start gap-4">
        {variants.length > 0 && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium">{t.sizes}</legend>
            <div className="grid gap-1">
              {variants.map((x) => (
                <label key={x.id} className={`flex cursor-pointer items-center justify-between gap-3 rounded border px-3 py-2 text-sm ${x.id === chosen ? "border-ink" : "border-line"}`} data-testid="variant">
                  <span className="flex items-center gap-2"><input type="radio" name="variant" checked={x.id === chosen} onChange={() => setChosen(x.id)} /> <bdi>{x.label}</bdi>{x.model && <span className="rounded bg-sage/15 px-1.5 py-0.5 text-[11px] text-sage">{t.in3d}</span>}</span>
                  <span className="shrink-0 font-medium">{x.price_minor === null ? "—" : formatMoney(x.price_minor, currency, locale)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {has ? <Viewer3d entries={models} id={v?.model ?? models[0]!.id} locale={locale} onShow={(e) => setChosen((c) => variants.find((x) => x.model === e.id)?.id ?? c)} />
          : <p className="text-sm text-muted" data-testid="no-3d">{t.no3d}</p>}
      </div>
    </div>
  );
}
