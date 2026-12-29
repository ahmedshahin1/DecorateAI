"use client";
/** The room's size: where each number comes from, a place to type a measured length, and what does not fit. */
import { useState } from "react";
import type { Locale } from "@/lib/i18n";
import { ESTIMATE_ERROR, type FitAdvice, type RoomSizes } from "@/lib/room-fit";

const pct = Math.round(ESTIMATE_ERROR * 100);
const T = {
  en: {
    title: "Room size", wall: "Back wall width (m)", ceiling: "Ceiling height (m)", save: "Save", w: "wall", c: "ceiling", m: "m",
    source: { estimated: "Estimated from the photo", confirmed: "Measured by you", device: "Measured by your device" },
    note: { estimated: `One photo cannot give an exact size: this can be off by ${pct}%. Type in one length you measured and the products are drawn to that scale.`, confirmed: "The whole room is scaled to the length you entered. What you did not measure is still derived from the photo.", device: "Measured with the phone's depth sensor or AR. Check important lengths with a tape before ordering." },
    fits: "All products fit this size.", fitsEst: "By this estimate all products fit. Measure before you order.", check: "Check before you order",
    advice: {
      too_wide: (a: FitAdvice) => `${a.name} is ${a.size} cm wide, the wall about ${a.room} cm.`,
      too_high: (a: FitAdvice) => `${a.name} is ${a.size} cm high, the ceiling about ${a.room} cm.`,
      narrow_passage: (a: FitAdvice) => `${a.name} (${a.size} cm) leaves less than 75 cm to walk past.`,
      crowded: (a: FitAdvice) => `The furniture covers about ${a.size}% of the floor. Under ${a.room}% is comfortable.`,
    },
  },
  ar: {
    title: "مقاس الغرفة", wall: "عرض الحائط الخلفي (متر)", ceiling: "ارتفاع السقف (متر)", save: "حفظ", w: "الحائط", c: "السقف", m: "م",
    source: { estimated: "تقدير من الصورة", confirmed: "بقياسك", device: "بقياس جهازك" },
    note: { estimated: `الصورة الواحدة لا تعطي مقاسًا دقيقًا، وقد يختلف التقدير بنسبة ${pct}٪. اكتب طولًا واحدًا قسته وستُرسم المنتجات على هذا المقياس.`, confirmed: "الغرفة كلها مضبوطة على الطول الذي أدخلته. ما لم تقسه ما زال مأخوذًا من الصورة.", device: "قياس بمستشعر العمق أو الواقع المعزز في الهاتف. راجع الأطوال المهمة بالمتر قبل الطلب." },
    fits: "كل المنتجات مناسبة لهذا المقاس.", fitsEst: "حسب هذا التقدير كل المنتجات مناسبة. قِس الغرفة قبل الطلب.", check: "راجع قبل الطلب",
    advice: {
      too_wide: (a: FitAdvice) => `${a.name} عرضه ${a.size} سم والحائط حوالي ${a.room} سم.`,
      too_high: (a: FitAdvice) => `${a.name} ارتفاعه ${a.size} سم والسقف حوالي ${a.room} سم.`,
      narrow_passage: (a: FitAdvice) => `${a.name} (${a.size} سم) يترك أقل من 75 سم للمرور.`,
      crowded: (a: FitAdvice) => `الأثاث يغطي حوالي ${a.size}٪ من الأرضية. المريح أقل من ${a.room}٪.`,
    },
  },
};
export type Measurements = { wall_width_cm: number | null; ceiling_height_cm: number | null };

export function RoomSize({ locale, value, busy, sizes, advice, onSave }: { locale: Locale; value: Measurements | null; busy: boolean; /** as used for the current picture */ sizes: RoomSizes | null; advice: FitAdvice[] | null; onSave: (m: Measurements) => void }) {
  const t = T[locale === "ar" ? "ar" : "en"], m = (cm?: number | null) => (cm ? String(cm / 100) : "");
  const [wall, setWall] = useState(m(value?.wall_width_cm)), [ceiling, setCeiling] = useState(m(value?.ceiling_height_cm));
  const cm = (v: string) => (Number(v) > 0 ? Math.round(Number(v) * 100) : null);
  const typed = !!(value?.wall_width_cm || value?.ceiling_height_cm), source = sizes && !typed ? sizes.source : typed ? "confirmed" : "estimated", about = source === "estimated" ? "≈ " : "";
  return (
    <details className="panel p-4 text-sm" data-testid="room-size" open={!!advice?.length || undefined}>
      <summary className="cursor-pointer font-medium">
        {t.title}
        {sizes && <span className="font-normal text-muted"> · {t.w} <bdi className="whitespace-nowrap">{about}{(sizes.wall_width_cm / 100).toFixed(1)} {t.m}</bdi> · {t.c} <bdi className="whitespace-nowrap">{about}{(sizes.ceiling_height_cm / 100).toFixed(1)} {t.m}</bdi></span>}
        <span className={`ms-2 rounded px-1.5 py-0.5 text-[11px] ${source === "estimated" ? "bg-warn/10 text-warn" : "bg-sage/10 text-sage"}`} data-testid="size-source" data-source={source}>{t.source[source]}</span>
      </summary>
      <p className="mt-2 text-xs text-muted">{t.note[source]}</p>
      <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); onSave({ wall_width_cm: cm(wall), ceiling_height_cm: cm(ceiling) }); }}>
        <label><span className="label">{t.wall}</span><input className="input w-32" type="number" inputMode="decimal" min="1" max="30" step="0.01" value={wall} onChange={(e) => setWall(e.target.value)} /></label>
        <label><span className="label">{t.ceiling}</span><input className="input w-32" type="number" inputMode="decimal" min="1.8" max="10" step="0.01" value={ceiling} onChange={(e) => setCeiling(e.target.value)} /></label>
        <button className="btn btn-ghost" disabled={busy}>{t.save}</button>
      </form>
      {sizes && advice && (
        <div className="mt-3" data-testid="fit-check">
          {advice.length ? <><p className="font-medium text-warn">{t.check}</p><ul className="list-disc ps-5 text-xs">{advice.map((a, k) => <li key={k}>{t.advice[a.kind](a)}</li>)}</ul></> : <p className="text-xs text-muted">{sizes.source === "estimated" ? t.fitsEst : t.fits}</p>}
        </div>
      )}
    </details>
  );
}
