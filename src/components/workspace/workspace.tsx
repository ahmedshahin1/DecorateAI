"use client";
/* eslint-disable @next/next/no-img-element -- private, authorised images and hot-linked merchant photos */
/**
 * Design workspace: canvas, assistant chat, product list, budget and
 * versions. All state comes from GET /api/rooms/:id/state (polled while
 * a job runs). Every edit calls the API, which returns a NEW version id.
 */
import { RoomSize, type Measurements } from "./room-size";
import { RenderDiagnostics, RenderStatus, metaObject } from "./render-status";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, ExternalLink, Heart, ImageUp, Loader2, Minus, Plus, RefreshCw, Search, Send, Share2, Trash2, X } from "lucide-react";
import type { RoomState } from "@/server/services/room-state";
import type { Candidate } from "@/server/services/catalog";
import { formatMoney } from "@/lib/currency";
import type { Dict, Locale } from "@/lib/i18n";
import { MeshViewer } from "./mesh-viewer";
import { RoomEditor3d, editorInputFrom, type EditorPiece } from "./room-editor-3d";
import { saveBytes, saveExport, savePdf } from "@/lib/desktop";
import { progressText } from "@/lib/progress-text";
import { chatExamples, roleName, shownText } from "@/lib/shown-text";
import type { FitAdvice, RoomSizes } from "@/lib/room-fit";
import { view3dUrl } from "@/lib/view3d";

type T = Dict["ws"];
type Item = NonNullable<RoomState["current"]>["items"][number];

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

async function callJson<R>(url: string, init?: RequestInit): Promise<R> {
  const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as R;
}

export function Workspace({ roomId, locale, t, initial }: { roomId: string; locale: Locale; t: T; initial: RoomState }) {
  const [state, setState] = useState<RoomState>(initial);
  const [versionId, setVersionId] = useState<string | null>(initial.current?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"design" | "chat" | "products">("design");
  const [alts, setAlts] = useState<{ item: Item | null; title: string; none?: string; products: Candidate[] } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const cur = state.current;
  const money = useCallback((m: number | null | undefined) => formatMoney(m ?? null, cur?.currency ?? state.room?.currency ?? "USD", locale), [cur?.currency, state.room?.currency, locale]);

  const refresh = useCallback(
    async (v?: string | null) => {
      const target = v === undefined ? versionId : v;
      const s = await callJson<RoomState>(`/api/rooms/${roomId}/state${target ? `?v=${target}` : ""}`);
      setState(s);
      setVersionId(s.current?.id ?? null);
      return s;
    },
    [roomId, versionId],
  );

  // Poll while work is in progress.
  const working = !!state.active_job || cur?.image_status === "generating";
  const lastJob = useRef<string | null>(state.active_job?.id ?? null);
  useEffect(() => {
    if (!working) return;
    const id = setInterval(async () => {
      const s = await callJson<RoomState>(`/api/rooms/${roomId}/state${versionId ? `?v=${versionId}` : ""}`).catch(() => null);
      if (!s) return;
      if (lastJob.current && !s.active_job) {
        // A job just finished: show the newest version (a design job creates one).
        lastJob.current = null;
        const latest = await callJson<RoomState>(`/api/rooms/${roomId}/state`).catch(() => s);
        setState(latest);
        setVersionId(latest.current?.id ?? null);
        setTab("design"); // small screens: show the result (or the question about the photo), wherever the client was waiting
        return;
      }
      lastJob.current = s.active_job?.id ?? null;
      setState(s);
    }, 2000);
    return () => clearInterval(id);
  }, [working, roomId, versionId]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const edit = (body: Record<string, unknown>) =>
    run(async () => {
      if (!cur) return;
      const r = await callJson<{ versionId: string; jobId?: string }>(`/api/designs/${cur.id}`, { method: "POST", body: JSON.stringify(body) });
      if (r.jobId) lastJob.current = r.jobId;
      await refresh(r.versionId);
    });

  const showAlternatives = (item: Item, direction: "cheaper" | "premium" | "any") =>
    run(async () => {
      if (!cur) return;
      const r = await callJson<{ alternatives: Candidate[] }>(`/api/designs/${cur.id}?itemId=${item.id}&direction=${direction}`);
      setAlts({ item, title: `${direction === "cheaper" ? t.cheaper : direction === "premium" ? t.premium : t.alternatives}: ${item.name_snapshot}`, none: direction === "cheaper" ? t.noCheaper : direction === "premium" ? t.noPremium : undefined, products: r.alternatives });
    });

  const upload = (file: File) =>
    run(async () => {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/rooms/${roomId}/images`, { method: "POST", body: fd });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Upload failed");
      await refresh();
      if (!cur) setTab("chat"); // small screens: the next step is to say what you want
    });

  const send = (text: string) =>
    run(async () => {
      const r = await callJson<{ intent?: string; jobId?: string; versionId?: string; alternatives?: { itemId: string; products: Candidate[] } }>(`/api/rooms/${roomId}/chat`, {
        method: "POST",
        body: JSON.stringify({ text, idempotencyKey: newKey() }),
      });
      if (r.jobId) lastJob.current = r.jobId;
      const s = await refresh(r.versionId ?? undefined);
      // Only open the picker when the user asked to see options; an applied swap stays quiet.
      if (r.intent === "REQUEST_ALTERNATIVES" && r.alternatives?.products.length && r.alternatives.itemId) {
        const item = s.current?.items.find((i) => i.id === r.alternatives!.itemId) ?? null;
        setAlts({ item, title: t.alternatives, products: r.alternatives.products });
      }
    });

  const share = () =>
    run(async () => {
      if (!cur) return;
      const r = await callJson<{ token: string }>(`/api/designs/${cur.id}`, { method: "POST", body: JSON.stringify({ action: "share" }) });
      const url = `${window.location.origin}/${locale}/s/${r.token}`;
      await navigator.clipboard?.writeText(url).catch(() => {});
      setToast(`${t.shareCopied}: ${url}`);
      await refresh();
    });

  const hasImage = state.images.length > 0;
  const tabs = (
    <div className="flex border-b border-line lg:hidden" role="tablist">
      {(["design", "chat", "products"] as const).map((k) => (
        <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`flex-1 py-3 text-sm ${tab === k ? "border-b-2 border-ink font-medium" : "text-muted"}`}>
          {k === "design" ? t.design : k === "chat" ? t.chat : `${t.products} (${cur?.items.length ?? 0})`}
        </button>
      ))}
    </div>
  );

  return (
    <div className="mx-auto max-w-[1600px]">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <div className="min-w-40 flex-1">
          <div className="truncate text-xs text-muted">{state.room?.project_name}</div>
          <h1 className="truncate text-xl">{state.room?.name}</h1>
        </div>
        <span className="text-xs text-muted" data-testid="credits">{state.usage.available} {t.credits}</span>
        <label className="btn btn-ghost btn-sm cursor-pointer">
          <ImageUp size={16} aria-hidden /> {hasImage ? t.replacePhoto : t.upload}
          <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" className="sr-only" data-testid="upload-input" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </label>
        {hasImage && (
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(t.deletePhotoConfirm)) return;
              void run(async () => {
                await callJson(`/api/files/room/${state.images[0]!.id}`, { method: "DELETE" });
                await refresh();
              });
            }}
          >
            <Trash2 size={16} aria-hidden /> {t.deletePhoto}
          </button>
        )}
        {cur && (
          <button className="btn btn-ghost btn-sm" onClick={share} disabled={busy}>
            <Share2 size={16} aria-hidden /> {t.share}
          </button>
        )}
      </div>
      {tabs}
      {error && (
        <div role="alert" className="mx-4 mt-3 flex items-center justify-between rounded border border-danger/40 bg-danger/5 px-3 py-2 text-sm text-danger">
          {error}
          <button aria-label={t.close} onClick={() => setError(null)}><X size={14} /></button>
        </div>
      )}
      {toast && (
        <div role="status" data-testid="toast" className="mx-4 mt-3 flex items-center justify-between gap-3 rounded border border-sage/40 bg-sage/10 px-3 py-2 text-sm break-all">
          {toast}
          <button aria-label={t.close} onClick={() => setToast(null)}><X size={14} /></button>
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className={`space-y-4 ${tab === "design" ? "" : "hidden lg:block"}`}>
          <Canvas
            state={state}
            t={t}
            locale={locale}
            busy={busy}
            onRender={(mode) => edit({ action: "render", idempotencyKey: newKey(), style: "products", mode })}
            onReplace={(itemId) => {
              const item = cur?.items.find((i) => i.id === itemId);
              if (item) showAlternatives(item, "any");
            }}
            onSaveScene={async (pieces) => {
              if (!cur) return;
              const r = await callJson<{ versionId: string }>(`/api/designs/${cur.id}`, {
                method: "POST",
                body: JSON.stringify({ action: "scene", pieces: pieces.map((p) => ({ productId: p.productId, position: p.position, rotationY: p.rotationY, support: p.support })) }),
              });
              await refresh(r.versionId);
              setToast(t.edSaved);
            }}
            onExport={(fmt) =>
              run(async () => {
                if (!cur) return;
                const path = `/api/designs/${cur.id}/export?format=${fmt}`;
                const name = `decorate-v${cur.version_number}${fmt === "before_after" ? "-before-after.jpg" : fmt === "csv" ? "-products.csv" : fmt === "png" ? ".png" : fmt === "jpeg" ? ".jpg" : "-quote.pdf"}`;
                const saved = fmt === "quote" ? await savePdf(path, name) : await saveExport(path, name);
                if (saved) setToast(`${t.exported}: ${saved}`);
              })
            }
          />
          {hasImage && (
            <RoomSize
              locale={locale}
              value={((state.room?.preferences ?? {}) as { measurements?: Measurements }).measurements ?? null}
              busy={busy}
              sizes={(metaObject(cur?.image_meta) as { room_sizes?: RoomSizes } | null)?.room_sizes ?? null}
              advice={(metaObject(cur?.image_meta) as { fit?: FitAdvice[] } | null)?.fit ?? null}
              onSave={(m) => run(async () => { await callJson(`/api/rooms/${roomId}/size`, { method: "PUT", body: JSON.stringify(m) }); await refresh(versionId ?? undefined); setToast(t.sizeSaved); })}
            />
          )}
          {cur && <BudgetSummary key={cur.id} cur={cur} t={t} money={money} busy={busy} onOption={(kind) => edit({ action: "option", kind })} />}
          <Versions locale={locale} state={state} t={t} selected={versionId} onSelect={(id) => run(() => refresh(id))} money={money} onRevoke={(id) => edit({ action: "revoke_share", shareId: id })} />
        </div>

        <div className="space-y-4">
          <div className={tab === "chat" ? "" : "hidden lg:block"}>
            <Chat state={state} t={t} locale={locale} busy={busy} onSend={send} hasImage={hasImage} />
          </div>
          <div className={tab === "products" ? "" : "hidden lg:block"}>
            {cur && (
              <Products
                cur={cur}
                t={t}
                locale={locale}
                money={money}
                busy={busy}
                onAlt={showAlternatives}
                onRemove={(i) => edit({ action: "remove", itemId: i.id })}
                onVariant={(i, v) => edit({ action: "variant", itemId: i.id, variantId: v })}
                onQty={(i, n) => edit({ action: "quantity", itemId: i.id, quantity: n })}
                onSave={(i) => run(async () => { await callJson(`/api/saved/${i.product_id}`, { method: "POST" }); await refresh(); })}
                onAdd={() => setAlts({ item: null, title: t.addProduct, products: [] })}
              />
            )}
          </div>
        </div>
      </div>

      {alts && (
        <AlternativesDialog
          t={t} locale={locale}
          money={money}
          currency={cur?.currency ?? state.room?.currency ?? "USD"}
          title={alts.title} none={alts.none}
          initial={alts.products}
          searchable={!alts.item}
          onClose={() => setAlts(null)}
          onPick={(p, variantId) => {
            const item = alts.item;
            setAlts(null);
            if (item) edit({ action: "replace", itemId: item.id, productId: p.id, variantId });
            else edit({ action: "add", productId: p.id, variantId });
          }}
        />
      )}
    </div>
  );
}

function Canvas({ state, t, locale, busy, onRender, onReplace, onSaveScene, onExport }: { state: RoomState; t: T; locale: Locale; busy: boolean; onRender: (mode: "ai_photo" | "3d" | "2d_preview") => void; onReplace: (itemId: string) => void; onSaveScene: (pieces: EditorPiece[]) => Promise<void>; onExport: (fmt: "png" | "jpeg" | "before_after" | "csv" | "quote") => void }) {
  const cur = state.current;
  const [compare, setCompare] = useState(false);
  const [editing, setEditing] = useState(false);
  const editorInput = useMemo(() => (cur ? editorInputFrom(cur) : null), [cur]);
  const before = cur?.source_image_url ?? state.images[0]?.url ?? null;
  const after = cur?.image_url ?? null;
  const meta = metaObject(cur?.image_meta) as { fidelity?: string; provider?: string; model?: string; exact_products?: boolean; products_placed?: number; render_quality?: string; room_changed?: boolean; light_pass?: { status?: string; reason?: string }; reference_render?: { status?: string }; render_diagnostics?: { mode?: string }; verification?: { available: boolean; correct: number; requested: number; instances: { verdict: string }[] } | null } | null;
  const needsPicture = ["stale", "failed", "none"].includes(cur?.image_status ?? "");
  const asksPermission = cur?.image_status === "failed" && (meta as { render_error?: { kind?: string } } | null)?.render_error?.kind === "online_ai_off";
  const isProducts = meta?.fidelity === "render_3d" || meta?.fidelity === "scene_refined" || meta?.fidelity === "product_composite" || meta?.fidelity === "product_composite_raw";
  const job = state.active_job;
  return (
    <section className="panel overflow-hidden">
      {editing && editorInput ? (
        <RoomEditor3d
          key={editorInput.versionId}
          input={editorInput}
          labels={{ pick: t.edPick, glb: t.edGlb, save: t.edSave, saving: t.edSaving, undo: t.edUndo, redo: t.edRedo, rotL: t.edRotL, rotR: t.edRotR, dup: t.edDup, del: t.edDel, close: t.edClose, hint: t.edHint, overlap: t.edOverlap, outside: t.edOutside, noSel: t.edNoSel, saved: t.edSaved, pieces: t.edPieces }}
          onSave={async (p) => {
            await onSaveScene(p);
            setEditing(false); // back to the picture: the saved layout is shown by the next "Render in 3-D"
          }}
          onClose={() => setEditing(false)}
          onExportGlb={(glb) => saveBytes(glb, "room-layout.glb", "model/gltf-binary")}
        />
      ) : (
      <div className="relative bg-line/40">
        {!before && !after && <div className="flex aspect-[4/3] items-center justify-center p-8 text-center text-muted">{t.start}</div>}
        {compare && before && after ? (
          <div className="grid grid-cols-2 gap-px">
            <figure className="relative"><img src={before} alt={t.before} className="w-full object-contain" /><figcaption className="absolute start-2 top-2 rounded bg-ink/80 px-2 py-0.5 text-xs text-paper">{t.before}</figcaption></figure>
            <figure className="relative"><img src={after} alt={t.after} className="w-full object-contain" /><figcaption className="absolute start-2 top-2 rounded bg-ink/80 px-2 py-0.5 text-xs text-paper">{t.after}</figcaption></figure>
          </div>
        ) : (
          (after || before) && <img src={(after ?? before)!} alt={after ? t.after : t.before} className="max-h-[70vh] w-full object-contain" data-testid="design-image" />
        )}
        {job && (
          <div className="absolute inset-x-0 bottom-0 bg-ink/85 px-4 py-3 text-sm text-paper" role="status" data-testid="job-status">
            <div className="flex items-center gap-2"><Loader2 className="animate-spin" size={16} aria-hidden /> {progressText(job.progress_message, locale) ?? t.job} · {job.progress}%</div>
            <div className="mt-2 h-1 rounded bg-paper/20"><div className="h-1 rounded bg-clay transition-all" style={{ width: `${job.progress}%` }} /></div>
          </div>
        )}
      </div>
      )}
      <div className="space-y-2 p-3 text-xs">
        {cur?.image_status === "stale" && <Banner tone="warn">{t.staleImage}</Banner>}
        {cur && <RenderStatus meta={cur.image_meta} failed={cur.image_status === "failed"} locale={locale} busy={busy || !!job} onRetry={() => onRender(meta?.render_diagnostics?.mode === "3d" ? "3d" : "ai_photo")} onReplace={onReplace} />}
        {cur?.image_status === "generating" && !job && <Banner tone="warn">{t.generatingImage}</Banner>}
        {meta?.fidelity === "text_only_concept" && after && <Banner tone="warn">{t.textOnly}</Banner>}
        {meta?.fidelity === "demo_composite" && <Banner tone="danger">{t.demo}</Banner>}
        {after && isProducts && (
          <p className="font-medium text-sage" data-testid="fidelity">
            {t.realProducts}
            {meta?.fidelity === "render_3d" ? ` · ${t.render3d}` : meta?.fidelity === "scene_refined" ? ` · ${t.sceneRefined}` : ` · ${t.basicPreview}${meta?.fidelity === "product_composite_raw" ? "" : meta?.exact_products === false ? ` (${t.redrawnBy} ${meta?.model})` : ` (${t.blendedBy} ${meta?.model})`}`}
          </p>
        )}
        {after && meta?.render_quality === "ai_photo" && (
          <p className="font-medium text-sage" data-testid="fidelity">
            {meta.fidelity === "reference_edit" ? `${t.realProducts} · ${meta.verification?.available ? t.checkedCount.replace("{n}", String(meta.verification.correct)).replace("{of}", String(meta.verification.requested)) : t.notChecked}` : `${t.realProducts} · ${meta.light_pass?.status === "applied" ? t.lightApplied : t.lightNotApplied}`}
          </p>
        )}
        {after && meta?.render_quality === "ai_photo" && meta.room_changed && <p className="font-medium text-red-700" role="alert" data-testid="room-changed">{t.roomChangedNote}</p>}
        {after && meta?.render_quality === "ai_photo" && <p className="text-muted" data-testid="fidelity-note">{meta.fidelity === "reference_edit" ? t.aiRenderedNote : t.aiPhotoNote}</p>}
        {after && meta?.render_quality !== "ai_photo" && (meta?.fidelity === "room_edit" || meta?.fidelity === "reference_edit") && <p className="font-medium text-sage" data-testid="fidelity">{t.roomEdit} · {meta.model}</p>}
        {after && meta?.render_quality !== "ai_photo" && <p className="text-muted">{isProducts ? (meta?.fidelity === "render_3d" ? t.render3dNote : meta?.fidelity === "scene_refined" ? t.sceneNote : t.productsNote) : t.conceptNote}</p>}
        <div className="flex flex-wrap gap-2">
          {/* One picture button at a time; while the permission card is open, its own button makes the photo. */}
          {cur && needsPicture && !asksPermission && !job && (
            <button className="btn btn-primary btn-sm" onClick={() => onRender("ai_photo")} disabled={busy} data-testid="render-btn"><RefreshCw size={14} aria-hidden /> {t.updateVisual}</button>
          )}
          {cur && cur.items.length > 0 && !job && !needsPicture && cur.image_status !== "generating" && (
            <button className="btn btn-ghost btn-sm" onClick={() => onRender("ai_photo")} disabled={busy} data-testid="render-ai-btn">{meta?.fidelity === "reference_edit" ? t.tryAnother : t.aiPhotoBtn}</button>
          )}
          {before && after && <button className="btn btn-ghost btn-sm" onClick={() => setCompare((c) => !c)}><ArrowLeftRight size={14} aria-hidden /> {t.compare}</button>}
          {cur && (
            <select
              className="input w-auto py-1 text-xs"
              aria-label={t.exports}
              value=""
              data-testid="export-select"
              onChange={(e) => {
                const v = e.target.value as "png" | "jpeg" | "before_after" | "csv" | "quote";
                if (v) onExport(v);
              }}
            >
              <option value="">{t.exports}…</option>
              {after && cur.image_status !== "failed" && <option value="png">{t.exportPng}</option>}
              {after && cur.image_status !== "failed" && <option value="jpeg">{t.exportJpeg}</option>}
              {after && before && cur.image_status !== "failed" && <option value="before_after">{t.exportBeforeAfter}</option>}
              <option value="csv">{t.exportCsv}</option>
              <option value="quote">{t.exportQuote}</option>
            </select>
          )}
        </div>
        {cur && cur.items.length > 0 && !job && (
          <details data-testid="advanced" open={editing || undefined}>
            <summary className="cursor-pointer text-muted">{t.advanced}</summary>
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {cur.image_status !== "generating" && <button className="btn btn-ghost btn-sm" onClick={() => onRender("3d")} disabled={busy} title={t.render3dTitle} data-testid="render-products-btn">{t.render3dBtn}</button>}
                <button className="btn btn-ghost btn-sm" onClick={() => setEditing((e) => !e)} disabled={!editorInput} title={editorInput ? undefined : t.edUnavailable} data-testid="edit-3d-btn">{t.editIn3d}</button>
                <span className="text-muted">{t.render3dTitle}</span>
              </div>
              {after && isProducts && <PlacementDetails meta={cur.image_meta} versionId={cur.id} t={t} />}
              <RenderDiagnostics meta={cur.image_meta} locale={locale} />
            </div>
          </details>
        )}
      </div>
    </section>
  );
}

type PlacementMeta = {
  geometry: { camera_source: string; camera_height_cm: number; wall_distance_cm: number; back_wall_width_cm: number; confidence: number };
  items: {
    item_id: string; name: string; quantity_requested: number; quantity_placed: number; size_cm: { w: number | null; d: number | null; h: number | null };
    size_source: string; approximate: boolean; size_conflict: string | null; confidence: number;
    asset: { classification: string; status: string; confidence: number } | null; warnings: string[];
  }[];
  render3d?: { meshes: Record<string, { vertices: number; faces: number; method: string; size_cm: { w: number; h: number; d: number } }>; excluded: string[] } | null;
  validation: { score: number; warnings: string[] };
  debug_path: string | null;
};

/** What the placement engine did for each product (quantity, size and its source, photo quality, confidence). */
function PlacementDetails({ meta, versionId, t }: { meta: unknown; versionId: string; t: T }) {
  const p = (meta as { placement?: PlacementMeta } | null)?.placement;
  const [debug, setDebug] = useState(false);
  const [open3d, setOpen3d] = useState<string | null>(null);
  useEffect(() => {
    setDebug(process.env.NEXT_PUBLIC_DEBUG_PLACEMENT === "1" || new URLSearchParams(window.location.search).get("debug") === "1");
  }, []);
  if (!p) return null;
  const photo = (c?: string) => (c === "isolated" ? t.photoIsolated : c === "staged_scene" ? t.photoScene : c === "multiple_instances" ? t.photoMulti : c === "set" ? t.photoSet : t.photoUnverified);
  const cm = (v: number | null) => (v === null ? "?" : Math.round(v));
  const cam = p.geometry.camera_source === "confirmed" || p.geometry.camera_source === "device" ? t.cameraMeasured : p.geometry.camera_source === "depth_model" ? t.cameraDepth : p.geometry.camera_source === "reference" ? t.cameraReference : t.cameraAssumed;
  return (
    <details className="rounded border border-line bg-paper/60 p-2" data-testid="placement-details">
      <summary className="cursor-pointer font-medium">
        {t.placement} · {p.items.reduce((s, i) => s + i.quantity_placed, 0)}/{p.items.reduce((s, i) => s + i.quantity_requested, 0)} {t.placed} · {t.fitConfidence} {Math.round(p.validation.score * 100)}%
      </summary>
      <p className="mt-1 text-muted">
        {t.roomScale}: {cam} · ≈{(p.geometry.back_wall_width_cm / 100).toFixed(1)} m × {(p.geometry.wall_distance_cm / 100).toFixed(1)} m
      </p>
      <ul className="mt-1 space-y-1">
        {p.items.map((i) => (
          <li key={i.item_id} data-testid="placement-item">
            <span className="font-medium">{i.name}</span>{" "}
            <span className={i.quantity_placed < i.quantity_requested ? "text-warn" : ""}>{i.quantity_placed}/{i.quantity_requested} {t.placed}</span>
            {" · "}{t.sizeUsed} {cm(i.size_cm.w)}×{cm(i.size_cm.d)}×{cm(i.size_cm.h)} cm ({i.approximate ? t.sizeTypical : t.sizeCatalog})
            {" · "}{photo(i.asset?.classification)}{i.asset?.status === "ambiguous" ? ` (${t.ambiguousPhoto})` : ""}
            {" · "}{t.fitConfidence} {Math.round(i.confidence * 100)}%
            {p.render3d?.meshes?.[i.item_id] && (
              <>
                {" · "}{t.model3d}: {p.render3d.meshes[i.item_id]!.vertices.toLocaleString()} / {p.render3d.meshes[i.item_id]!.faces.toLocaleString()} ({t.verticesFaces}){" "}
                <button type="button" className="underline" onClick={() => setOpen3d(open3d === i.item_id ? null : i.item_id)} data-testid="rotate-3d">{t.rotate3d}</button>
                {open3d === i.item_id && <MeshViewer url={`/api/files/mesh/${versionId}?item=${i.item_id}`} label={`${i.name} — ${t.model3d}`} />}
              </>
            )}
          </li>
        ))}
      </ul>
      {(p.render3d?.excluded?.length ?? 0) > 0 && (
        <ul className="mt-1 list-disc ps-4 text-warn">
          {p.render3d!.excluded.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      {p.validation.warnings.length > 0 && (
        <ul className="mt-1 list-disc ps-4 text-warn">
          {p.validation.warnings.slice(0, 8).map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      {debug && p.debug_path && (
        <a className="mt-1 inline-block underline" href={`/api/files/design/${versionId}?variant=debug`} target="_blank" rel="noreferrer" data-testid="placement-debug">{t.debugView}</a>
      )}
    </details>
  );
}

function Banner({ tone, children }: { tone: "warn" | "danger"; children: React.ReactNode }) {
  return <p className={`rounded px-3 py-2 ${tone === "warn" ? "bg-warn/10 text-warn" : "bg-danger/10 text-danger"}`}>{children}</p>;
}

function BudgetSummary({ cur, t, money, busy, onOption }: { cur: NonNullable<RoomState["current"]>; t: T; money: (m: number | null) => string; busy: boolean; onOption: (kind: "value" | "premium") => void }) {
  const [options, setOptions] = useState<{ kind: "value" | "premium"; total_minor: number; names: string[] }[]>([]);
  useEffect(() => {
    let live = true;
    if (cur.items.length) void callJson<{ options: typeof options }>(`/api/designs/${cur.id}?options=1`).then((r) => live && setOptions(r.options)).catch(() => {});
    return () => { live = false; };
  }, [cur.id, cur.items.length]);
  const b = cur.budget;
  const warnings = (cur.warnings ?? []) as string[];
  return (
    <section className="panel p-4" data-testid="budget">
      <h2 className="mb-3 text-lg">{t.budget}</h2>
      <dl className="grid grid-cols-2 gap-y-1 text-sm">
        <dt className="text-muted">{t.subtotal}</dt><dd className="text-end font-medium" data-testid="subtotal">{money(b.subtotal_minor)}</dd>
        <dt className="text-muted">{t.budgetLabel}</dt><dd className="text-end">{b.budget_minor === null ? t.noBudget : money(b.budget_minor)}</dd>
        {b.remaining_minor !== null && (b.overrun_minor > 0 ? (
          <><dt className="text-danger">{t.overBudget}</dt><dd className="text-end text-danger">{money(b.overrun_minor)}</dd></>
        ) : (
          <><dt className="text-muted">{t.remaining}</dt><dd className="text-end">{money(b.remaining_minor)}</dd></>
        ))}
      </dl>
      {options.length > 0 && (
        <div className="mt-3 border-t border-line pt-3 text-sm" data-testid="budget-options">
          <p className="mb-2 text-xs text-muted">{t.sameList}</p>
          <div className="flex flex-wrap gap-2">
            {options.map((o) => <button key={o.kind} className="btn btn-ghost btn-sm" disabled={busy} title={o.names.join(" · ")} onClick={() => onOption(o.kind)} data-testid={`option-${o.kind}`}>{o.kind === "value" ? t.bestValue : t.premium}: {money(o.total_minor)}</button>)}
          </div>
        </div>
      )}
      <p className="mt-2 text-xs text-muted">{t.deliveryUnknown} · {t.taxesUnknown}{b.unknown_price_items ? ` · ${b.unknown_price_items} × ${t.unknownPrice}` : ""}</p>
      {warnings.length > 0 && (
        <details className="mt-3 text-xs text-muted"><summary className="cursor-pointer">{t.warnings} ({warnings.length})</summary><ul className="mt-2 list-disc space-y-1 ps-4">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>
      )}
    </section>
  );
}

function Versions({ locale, state, t, selected, onSelect, money, onRevoke }: { locale: Locale; state: RoomState; t: T; selected: string | null; onSelect: (id: string) => void; money: (m: number | null) => string; onRevoke: (id: string) => void }) {
  if (!state.versions.length) return null;
  return (
    <section className="panel p-4">
      <h2 className="mb-3 text-lg">{t.versions}</h2>
      <ol className="divide-y divide-line text-sm" data-testid="versions">
        {state.versions.map((v) => (
          <li key={v.id} className="flex items-center gap-3 py-2">
            <span className="w-10 font-medium">v{v.version_number}</span>
            <span className="min-w-0 flex-1 truncate text-muted">{shownText(v.change_summary, locale)}</span>
            <span className="text-xs">{money(v.subtotal_minor)}</span>
            {v.id === selected ? <span className="text-xs text-clay">{t.current}</span> : <button className="btn btn-ghost btn-sm" onClick={() => onSelect(v.id)}>{t.restore}</button>}
          </li>
        ))}
      </ol>
      {state.shares.length > 0 && (
        <div className="mt-3 text-xs text-muted">
          {state.shares.map((s) => (
            <div key={s.id} className="flex items-center justify-between">{t.share} · {new Date(s.created_at).toLocaleDateString()}<button className="underline" onClick={() => onRevoke(s.id)}>{t.revoke}</button></div>
          ))}
        </div>
      )}
    </section>
  );
}

function Chat({ state, t, locale, busy, onSend, hasImage }: { state: RoomState; t: T; locale: Locale; busy: boolean; onSend: (s: string) => void; hasImage: boolean }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [state.messages.length]);
  const suggestions = chatExamples(state.current ? state.current.items.map((i) => i.design_role).filter((r): r is string => !!r) : null, locale);
  const submit = (v: string) => {
    const s = v.trim();
    if (!s || busy) return;
    onSend(s);
    setText("");
  };
  return (
    <section className="panel flex h-[460px] flex-col">
      <h2 className="border-b border-line px-4 py-3 text-lg">{t.chat}</h2>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm" data-testid="messages">
        {state.messages.length === 0 && <p className="text-muted">{hasImage ? t.describe : t.start}</p>}
        {state.messages.map((m) => (
          <div key={m.id} className={m.role === "user" ? "ms-8 rounded-md bg-ink px-3 py-2 text-paper" : "me-8 whitespace-pre-line rounded-md bg-paper px-3 py-2"} dir="auto">{m.role === "user" ? m.content : shownText(m.content, locale)}</div>
        ))}
        <div ref={end} />
      </div>
      {hasImage && (
        <div className="flex gap-2 overflow-x-auto px-4 pb-2">
          {suggestions.map((s) => <button key={s} className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:bg-paper" onClick={() => submit(s)} disabled={busy}>{s}</button>)}
        </div>
      )}
      <form className="flex gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
        <textarea className="input min-h-[44px] flex-1 resize-none" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={t.chatPlaceholder} aria-label={t.chatPlaceholder} data-testid="chat-input"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(text); } }} />
        <button className="btn btn-primary" disabled={busy || !text.trim()} aria-label={t.send} data-testid="chat-send">{busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}</button>
      </form>
    </section>
  );
}

function Products({ cur, t, locale, money, busy, onAlt, onRemove, onVariant, onQty, onAdd, onSave }: {
  cur: NonNullable<RoomState["current"]>; t: T; locale: Locale; money: (m: number | null) => string; busy: boolean;
  onAlt: (i: Item, d: "cheaper" | "premium" | "any") => void; onRemove: (i: Item) => void; onVariant: (i: Item, v: string) => void; onQty: (i: Item, n: number) => void; onAdd: () => void; onSave: (i: Item) => void;
}) {
  return (
    <section className="panel" data-testid="products">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="text-lg">{t.products} <span className="text-sm text-muted">({cur.items.length})</span></h2>
        <button className="btn btn-ghost btn-sm" onClick={onAdd} disabled={busy}><Plus size={14} aria-hidden /> {t.addProduct}</button>
      </div>
      <ul className="divide-y divide-line">
        {cur.items.map((i) => (
          <li key={i.id} className="flex gap-3 p-3" data-testid="product-item">
            {i.photo_url ? <img src={i.photo_url} alt={i.name_snapshot} className="h-20 w-20 shrink-0 rounded bg-white object-contain" loading="lazy" /> : <div className="h-20 w-20 shrink-0 rounded bg-line" />}
            <div className="min-w-0 flex-1 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium">{i.name_snapshot}</div>
                  {(() => {
                    if (cur.image_status !== "current") return null;
                    const m = metaObject(cur.image_meta) as { products_missing?: string[]; render_products?: { item_id: string; status: string }[] } | null;
                    const st = m?.render_products?.find((x) => x.item_id === i.id)?.status;
                    if (st === "rendered" || st === "unchecked") return <span className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[11px] ${st === "rendered" ? "bg-sage/10 text-sage" : "bg-line text-muted"}`} data-testid="item-state" data-state={st}>{st === "rendered" ? t.stateShown : t.stateUnchecked}</span>;
                    if (st === "wrong") return <span className="mt-0.5 inline-block rounded bg-warn/10 px-1.5 py-0.5 text-[11px] text-warn" data-testid="item-state" data-state={st}>{t.stateWrong}</span>;
                    return st === "missing" || st === "excluded" || (m?.products_missing ?? []).includes(i.name_snapshot)
                      ? <span className="mt-0.5 inline-block rounded bg-warn/10 px-1.5 py-0.5 text-[11px] text-warn" data-testid="not-in-picture">{t.notInPicture}</span> : null;
                  })()}
                  <div className="truncate text-xs text-muted">{roleName(i.design_role, locale)} · {i.merchant}</div>
                </div>
                <div className="shrink-0 text-end font-medium" data-testid="item-price">{money(i.unit_price_minor === null ? null : i.unit_price_minor * i.quantity)}</div>
              </div>
              {i.variants.length > 1 && (
                <select className="input mt-2 py-1 text-xs" value={i.variant_id ?? ""} disabled={busy} aria-label={t.variant} onChange={(e) => onVariant(i, e.target.value)}>
                  {i.variants.map((v) => <option key={v.id} value={v.id}>{v.label} — {money(v.price_minor)}</option>)}
                </select>
              )}
              {i.variants.length <= 1 && i.variant_label_snapshot && <div className="mt-1 truncate text-xs text-muted">{i.variant_label_snapshot}</div>}
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <div className="flex items-center rounded border border-line">
                  <button className="px-1.5 py-1 disabled:opacity-40" aria-label="-" disabled={busy || i.quantity <= 1} onClick={() => onQty(i, i.quantity - 1)}><Minus size={12} /></button>
                  <span className="px-1 text-xs">{i.quantity}</span>
                  <button className="px-1.5 py-1" aria-label="+" disabled={busy} onClick={() => onQty(i, i.quantity + 1)}><Plus size={12} /></button>
                </div>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onAlt(i, "cheaper")} data-testid="cheaper-btn">{t.cheaper}</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onAlt(i, "premium")}>{t.premium}</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onAlt(i, "any")}>{t.replace}</button>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onRemove(i)} aria-label={t.remove}><Trash2 size={13} /></button>
                {i.product_id && (
                  <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onSave(i)} aria-pressed={i.saved} aria-label={i.saved ? t.unsave : t.save}>
                    <Heart size={13} className={i.saved ? "fill-clay text-clay" : ""} />
                  </button>
                )}
                {view3dUrl(i.official_url, locale, i.variant_label_snapshot) && <a className="btn btn-ghost btn-sm" href={view3dUrl(i.official_url, locale, i.variant_label_snapshot)!} target="_blank" rel="noopener" data-testid="view-3d">{t.view3d}</a>}
                {i.out_url && <a className="btn btn-ghost btn-sm" href={i.out_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} aria-hidden /> {t.view}</a>}
              </div>
              {i.rationale && <p className="mt-1 text-xs text-muted">{shownText(i.rationale, locale)}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AlternativesDialog({ t, locale, money, currency, title, none, initial, searchable, onClose, onPick }: {
  t: T; locale: Locale; money: (m: number | null) => string; currency: string; title: string; /** what to say when the list is empty */ none?: string; initial: Candidate[]; searchable: boolean; onClose: () => void; onPick: (p: Candidate, variantId: string | null) => void;
}) {
  const [products, setProducts] = useState(initial);
  const [qText, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [variantSel, setVariantSel] = useState<Record<string, string>>({});
  const search = useMemo(
    () => async (s: string) => {
      setLoading(true);
      const r = await callJson<{ products: Candidate[] }>(`/api/products?currency=${currency}&q=${encodeURIComponent(s)}`).catch(() => ({ products: [] }));
      setProducts(r.products);
      setLoading(false);
    },
    [currency],
  );
  useEffect(() => {
    if (searchable && !initial.length) void search("");
  }, [searchable, initial.length, search]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 sm:items-center" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="max-h-[85vh] w-full max-w-2xl overflow-hidden rounded-t-lg bg-surface sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="truncate text-lg">{title}</h2>
          <button onClick={onClose} aria-label={t.close}><X size={18} /></button>
        </div>
        {searchable && (
          <form className="flex gap-2 border-b border-line p-3" onSubmit={(e) => { e.preventDefault(); void search(qText); }}>
            <input className="input" value={qText} onChange={(e) => setQ(e.target.value)} placeholder={t.search} aria-label={t.search} />
            <button className="btn btn-ghost"><Search size={16} aria-label={t.search} /></button>
          </form>
        )}
        <ul className="max-h-[60vh] divide-y divide-line overflow-y-auto" data-testid="alternatives">
          {loading && <li className="p-4 text-sm text-muted">…</li>}
          {!loading && products.length === 0 && <li className="p-4 text-sm text-muted" data-testid="no-alternatives">{none ?? t.noAlternatives}</li>}
          {products.map((p) => (
            <li key={p.id} className="flex gap-3 p-3 text-sm">
              {p.image_url && <img src={`/api/products/${p.id}/photo`} alt={p.name} className="h-16 w-16 shrink-0 rounded bg-white object-contain" loading="lazy" />}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{p.name}{p.mesh_ready && <span className="ms-2 rounded bg-sage/15 px-1.5 py-0.5 text-[10px] font-medium text-sage" data-testid="mesh-ready">{t.meshReady}</span>}</div>
                <div className="text-xs text-muted">{roleName(p.role, locale)} · {p.merchant_name} · {money(p.min_price_minor)}{p.max_price_minor && p.max_price_minor !== p.min_price_minor ? ` – ${money(p.max_price_minor)}` : ""}</div>
                {p.variants.length > 1 && (
                  <select className="input mt-1 py-1 text-xs" value={variantSel[p.id] ?? ""} onChange={(e) => setVariantSel((s) => ({ ...s, [p.id]: e.target.value }))} aria-label={t.variant}>
                    <option value="">{t.variant}…</option>
                    {p.variants.map((v) => <option key={v.id} value={v.id}>{v.label} — {money(v.price_minor)}</option>)}
                  </select>
                )}
                {(() => {
                  // The size that would be added, never another one.
                  const size = p.variants.find((v) => v.id === variantSel[p.id]) ?? (p.variants.length === 1 ? p.variants[0] : null), link = p.variants.length && !size ? null : view3dUrl(p.official_url, locale, size?.label);
                  return link && <a className="mt-1 inline-block text-xs underline" href={link} target="_blank" rel="noopener" data-testid="alt-view-3d">{t.view3d}</a>;
                })()}
              </div>
              <button className="btn btn-primary btn-sm self-center" onClick={() => onPick(p, variantSel[p.id] ?? null)} data-testid="pick-alternative">{t.select}</button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
