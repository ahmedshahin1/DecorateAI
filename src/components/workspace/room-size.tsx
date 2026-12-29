"use client";
import { useState } from "react";
import type { Locale } from "@/lib/i18n";

const T = {
  en: { title: "Room size (optional)", help: "The app estimates the room from the photo. If you measured it, product sizes become exact.", wall: "Back wall width (m)", ceiling: "Ceiling height (m)", save: "Save", using: "using your measurements" },
  ar: { title: "مقاسات الغرفة (اختياري)", help: "التطبيق يقدّر الغرفة من الصورة. لو عندك المقاس، أحجام المنتجات هتبقى دقيقة.", wall: "عرض الحائط الخلفي (متر)", ceiling: "ارتفاع السقف (متر)", save: "حفظ", using: "بمقاساتك" },
};
export type Measurements = { wall_width_cm: number | null; ceiling_height_cm: number | null };

export function RoomSize({ locale, value, busy, onSave }: { locale: Locale; value: Measurements | null; busy: boolean; onSave: (m: Measurements) => void }) {
  const t = T[locale === "ar" ? "ar" : "en"], m = (cm?: number | null) => (cm ? String(cm / 100) : "");
  const [wall, setWall] = useState(m(value?.wall_width_cm)), [ceiling, setCeiling] = useState(m(value?.ceiling_height_cm));
  const cm = (v: string) => (Number(v) > 0 ? Math.round(Number(v) * 100) : null);
  return (
    <details className="panel p-4 text-sm" data-testid="room-size">
      <summary className="cursor-pointer font-medium">{t.title}{value?.wall_width_cm || value?.ceiling_height_cm ? <span className="text-xs text-sage"> · {t.using}</span> : null}</summary>
      <p className="mt-2 text-xs text-muted">{t.help}</p>
      <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); onSave({ wall_width_cm: cm(wall), ceiling_height_cm: cm(ceiling) }); }}>
        <label><span className="label">{t.wall}</span><input className="input w-32" type="number" inputMode="decimal" min="1" max="30" step="0.01" value={wall} onChange={(e) => setWall(e.target.value)} /></label>
        <label><span className="label">{t.ceiling}</span><input className="input w-32" type="number" inputMode="decimal" min="1.8" max="10" step="0.01" value={ceiling} onChange={(e) => setCeiling(e.target.value)} /></label>
        <button className="btn btn-ghost" disabled={busy}>{t.save}</button>
      </form>
    </details>
  );
}
