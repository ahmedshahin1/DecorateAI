"use client";
/**
 * The 3-D / AR viewer inside the app. The viewer itself is the plain script public/view3d/viewer.js, shared with the
 * stand-alone page a phone opens, so both show the same model, size and notes.
 */
import { useEffect, useRef } from "react";
import type { Model3d } from "@/lib/view3d";

type Handle = { show: (id: string) => void };
type ViewerModule = { mountViewer: (root: HTMLElement, o: { entries: Model3d[]; id?: string; lang: string; base: string; onShow?: (e: Model3d) => void }) => Promise<Handle> };

export function Viewer3d({ entries, id, locale, onShow }: { entries: Model3d[]; id?: string; locale: string; onShow?: (e: Model3d) => void }) {
  const root = useRef<HTMLDivElement>(null), handle = useRef<Handle | null>(null), told = useRef(onShow), want = useRef(id);
  useEffect(() => { told.current = onShow; want.current = id; if (id) handle.current?.show(id); });
  useEffect(() => {
    let live = true;
    const at = "/view3d/viewer.js";
    void (import(/* webpackIgnore: true */ at) as Promise<ViewerModule>).then(async (m) => {
      if (!live || !root.current) return;
      const h = await m.mountViewer(root.current, { entries, id: want.current, lang: locale, base: "/view3d/", onShow: (e) => { if (live) told.current?.(e); } });
      if (live) handle.current = h;
    }).catch(() => { if (live && root.current) root.current.textContent = locale === "ar" ? "تعذّر تحميل العرض ثلاثي الأبعاد." : "The 3-D view could not be loaded."; });
    return () => { live = false; handle.current = null; };
  }, [entries, locale]);
  return (
    <>
      {/* The stand-alone page uses the same file; it is not part of the app build. */}
      {/* eslint-disable-next-line @next/next/no-css-tags */}
      <link rel="stylesheet" href="/view3d/viewer.css" />
      <div ref={root} data-testid="viewer-3d" />
    </>
  );
}
