/**
 * AI design generation pipeline (Stages A–I), executed by the worker.
 *
 *  A input (already validated at upload)  B room analysis (vision, cached)
 *  C design brief                         D product retrieval (SQL filters)
 *  E planning (LLM or rules)              F budget enforcement (integers)
 *  G image render                         H validation  I persistence
 *
 * Network/AI calls are never made inside a DB transaction.
 */
import sharp from "sharp";
import { bestCutout, productInstanceCutout } from "../cutout";
import { mergeLightPass, productAlignmentError, reapplyProducts } from "../compose";
import { planPlacement, validatePlan, type Instance, type Place, type PlanInput, type Rect } from "../placement";
import { prepareCutout, renderPlan } from "../plan-render";
import { dimsFor, getProductAsset } from "../product-assets";
import { fitAdvice } from "@/lib/room-fit";
import { analyzeRoom as analyzeRoomGeometry, applyMeasurements, roomSizes, type RoomGeometry } from "../room-geometry";
import { releaseModel } from "../vision-models";
import { engineStatus } from "../local-engine";
import { renderScene } from "../scene-render";
import { engine3dStatus, getProductMesh, RENDERABLE } from "../mesh-assets";
import { rendererStatus } from "@/server/render3d/engine";
import { aabb, buildScene, renderRoom3d, type SceneInstance, type SceneMesh } from "@/server/render3d/room-scene";
import { assetVariant, fitsRoom, productSemantics } from "@/server/catalog/product-semantics";
import { env } from "@/config/env";
import { parseMajorToMinor } from "@/lib/currency";
import { getFile, putFile } from "@/lib/storage";
import { q, q1 } from "@/server/db";
import { QUALITY, qualityPreset } from "@/server/services/app-settings";
import { retrieveCandidates, type Candidate } from "@/server/services/catalog";
import { addMessage } from "@/server/services/conversations";
import { createVersion, getItems, getVersion, selectionToItem, type ItemRow, type VersionRow } from "@/server/services/designs";
import { reportProgress, type JobRow } from "@/server/jobs/queue";
import { describeServices, getImageProvider, getPhotoEditProvider, getReferenceRenderProvider, freeTextTier, getTextProvider, photosAllowed, syncOnlineConsent } from "../registry";
import { colourWord } from "../colour-words";
import { guidedRender, photoPriority, type GuidedProduct, type GuidedResult } from "../guided-render";
import type { VerifyInstance } from "../verify-render";
import { fetchReferencePhoto, getProductRef, refOnWhite, type ProductRef } from "../product-refs";
import { DEFAULT_ROLES, rulesBrief } from "../rules";
import { DesignBriefSchema, RoomAnalysisSchema, type DesignBrief, type PersistedPlan, type RoomAnalysis } from "../schemas";
import { coversRequest, enforceBudget, planDeterministic, planWithLLM, unitPrice, type PlanResult } from "./planner";

type RoomCtx = {
  id: string;
  name: string;
  room_type: string;
  budget_minor: number | null;
  preferences: Record<string, unknown>;
  room_analysis: RoomAnalysis | null;
  room_analysis_image_id: string | null;
  currency: string;
  market_code: string;
};

/** Words for things this catalog does not carry yet, so we can say so honestly. */
const NOT_IN_CATALOG: [string, RegExp][] = [
  ["beds", /\bbeds?\b|سرير/i], ["rugs", /\brugs?\b|carpet|سجاد/i], ["curtains", /curtain|ستائر|ستارة/i], ["wardrobes", /wardrobe|closet|دولاب/i],
  ["sofas", /sofa|couch|كنبة|انتريه|أنتريه/i], ["TV units", /tv unit|tv stand|مكتبة تلفزيون/i],
];

export async function loadRoom(roomId: string): Promise<RoomCtx> {
  const r = await q1<RoomCtx>(
    `select r.id, r.name, r.room_type, r.budget_minor, r.preferences, r.room_analysis, r.room_analysis_image_id, p.currency, p.market_code
       from rooms r join projects p on p.id = r.project_id where r.id = $1`,
    [roomId],
  );
  if (!r) throw new Error("Room not found");
  return r;
}

export async function latestRoomImage(roomId: string) {
  return q1<{ id: string; storage_path: string; width: number; height: number }>("select id, storage_path, width, height from room_images where room_id=$1 order by created_at desc limit 1", [roomId]);
}

async function toDataUri(path: string, maxPx = 1024): Promise<string> {
  const buf = await sharp(await getFile(path)).resize(maxPx, maxPx, { fit: "inside" }).jpeg({ quality: 85 }).toBuffer();
  return `data:image/jpeg;base64,${buf.toString("base64")}`;
}

/** Output size: keep the photo's aspect ratio, max 1024px, multiples of 16. */
export function renderSize(w?: number, h?: number) {
  if (!w || !h) return { width: 1024, height: 768 };
  const s = 1024 / Math.max(w, h);
  const r16 = (x: number) => Math.max(512, Math.round((x * s) / 16) * 16);
  return { width: r16(w), height: r16(h) };
}

/** Visual description of one catalog item, built from its real catalog attributes. */
export type ItemVisual = { role: string; name: string; materials: string[]; colors: string[]; size: string | null; placement: string | null };

/** "round travertine coffee table (natural, sand)" — models understand materials/colours, not product names. */
export function describeItem(v: ItemVisual): string {
  const mats = v.materials.slice(0, 2).join(" and ");
  const cols = v.colors.filter((c) => !v.materials.includes(c)).slice(0, 2).join(", ");
  const role = v.role.replace(/_/g, " ");
  return `${mats ? `${mats} ` : ""}${role}${cols ? ` in ${cols}` : ""}${v.size ? ` (${v.size.slice(0, 40)})` : ""}`.trim();
}

/**
 * Builds both prompt styles from the validated plan:
 *  - instruction: for editing models (FLUX Kontext, Qwen-Image-Edit, Pollinations edit)
 *  - descriptive: for diffusion models (local engine, keyless text-to-image)
 * Merchant text is truncated and used only as description.
 */
export function buildRenderPrompts(opts: { concept: string; palette: string[]; roomType: string; items: ItemVisual[]; styles: string[]; withReferences: boolean }) {
  const room = opts.roomType.replace(/_/g, " ");
  const style = opts.styles.join(", ") || "modern";
  const things = opts.items.slice(0, 8).map((v, i) => `${opts.withReferences ? `(reference image ${i + 2}) ` : ""}${describeItem(v)}${v.placement ? ` — ${v.placement.toLowerCase()}` : ""}`);
  const instruction = [
    `Furnish and style this ${room} as a photorealistic ${style} interior.`,
    `Add: ${things.join("; ")}.`,
    `Colour palette: ${opts.palette.slice(0, 5).join(", ")}.`,
    "Keep the exact same walls, windows, doors, floor, ceiling, architecture, camera angle and perspective. Realistic scale, soft natural light, no text.",
  ].join(" ");
  const descriptive = [
    `furnished ${style} ${room} interior photo`,
    ...opts.items.slice(0, 6).map((v) => `${describeItem(v)}${v.placement ? ` ${v.placement.toLowerCase().replace(/^(?!on |in |at |near |above |beside |against |along |facing |styled )/, "in the ")}` : ""}`),
    `${opts.palette.slice(0, 4).join(", ")} palette`,
    "natural daylight, realistic, high detail",
  ].join(", ");
  return { instruction: instruction.slice(0, 1800), descriptive: descriptive.slice(0, 900) };
}

async function analyzeRoom(room: RoomCtx, image: { id: string; storage_path: string } | null, userId: string): Promise<RoomAnalysis | null> {
  await syncOnlineConsent(userId);
  const llm = getTextProvider();
  if (!image || !llm?.info.capabilities.imageInput) return room.room_analysis;
  if (room.room_analysis && room.room_analysis_image_id === image.id) return room.room_analysis; // cached: same photo
  try {
    const analysis = await llm.generateJSON({
      system: "You analyse interior photos for a designer. Describe only what is visible. Never state exact dimensions; put anything uncertain in uncertain_observations.",
      user: `Analyse this ${room.room_type.replace(/_/g, " ")} photo.`,
      images: [await toDataUri(image.storage_path, 1024)],
      schema: RoomAnalysisSchema,
      shapeHint: `{"room_type": one of living_room|bedroom|bathroom|kitchen|dining_room|office|entrance|outdoor|commercial|hotel|retail|other, "architectural_elements": string[], "windows": string, "doors": string, "existing_furniture": string[], "flooring": string, "walls": string, "lighting": string, "palette": string[], "layout_notes": string, "placement_constraints": string[], "uncertain_observations": string[]}`,
    });
    await q("update rooms set room_analysis=$2, room_analysis_image_id=$3 where id=$1", [room.id, JSON.stringify(analysis), image.id]);
    return analysis;
  } catch {
    return room.room_analysis; // analysis is optional; planning continues
  }
}

async function extractBrief(prompt: string, room: RoomCtx, analysis: RoomAnalysis | null, userId: string): Promise<{ brief: DesignBrief; source: string }> {
  const rules = rulesBrief(prompt, { room_type: analysis?.room_type && analysis.room_type !== "other" ? analysis.room_type : room.room_type });
  const prefs = room.preferences as Partial<DesignBrief>;
  let brief = rules;
  let source = "rules";
  await syncOnlineConsent(userId);
  const llm = freeTextTier() ? null : getTextProvider(); // the free service's one reply is kept for the design itself
  if (llm) {
    try {
      brief = await llm.generateJSON({
        system: "Convert the client's interior design request into a structured brief. Use only roles from the allowed list. budget_max is the number the client stated in their currency (null if none). Ask a clarification question only if essential.",
        user: `Request: """${prompt.slice(0, 2000)}"""\nRoom type hint: ${rules.room_type}\nAllowed roles: seating, coffee_table, side_table, dining_table, console, counter, pendant_light, wall_light, table_lamp, floor_lamp, lighting, planter, fountain, sink, bathroom, mirror, wall_art, decor, fireplace`,
        schema: DesignBriefSchema,
        shapeHint: `{"room_type": string, "styles": string[], "colors": string[], "materials": string[], "include_roles": string[], "exclude_roles": string[], "budget_max": number|null, "budget_min": number|null, "preserve_architecture": boolean, "notes": string, "clarification_questions": string[]}`,
      });
      source = `llm:${llm.info.model}`;
      // Deterministic parsing wins for numbers the user actually typed.
      if (rules.budget_max !== null) brief.budget_max = rules.budget_max;
      brief.quantities = { ...brief.quantities, ...rules.quantities };
    } catch {
      /* fall back to rules */
    }
  }
  if (!brief.notes) brief.notes = prompt.slice(0, 500); // the designer model reads the client's own words
  // Remembered preferences fill gaps (conversation continuity).
  if (!brief.styles.length && prefs.styles?.length) brief.styles = prefs.styles;
  if (!brief.colors.length && prefs.colors?.length) brief.colors = prefs.colors;
  if (!brief.materials.length && prefs.materials?.length) brief.materials = prefs.materials;
  return { brief, source };
}

export type DesignJobPayload = { prompt: string; parentVersionId?: string | null; versionId?: string };

/** Full design generation job. Idempotent across retries: once the version exists, only rendering is retried. */
export async function runDesignJob(job: JobRow): Promise<Record<string, unknown>> {
  const payload = job.payload as DesignJobPayload;
  let versionId = payload.versionId;

  if (!versionId) {
    await reportProgress(job.id, 5, "Reading your room");
    const room = await loadRoom(job.room_id);
    // Account-level taste (optional onboarding) fills gaps the room has not set yet.
    const prof = await q1<{ preferences: Record<string, unknown> }>("select preferences from profiles where id=$1", [job.owner_user_id]);
    for (const [k, v] of Object.entries(prof?.preferences ?? {})) {
      const cur = (room.preferences as Record<string, unknown>)[k];
      if (Array.isArray(v) && v.length && !(Array.isArray(cur) && cur.length)) (room.preferences as Record<string, unknown>)[k] = v;
    }
    const image = await latestRoomImage(job.room_id);

    await reportProgress(job.id, 15, "Analysing the photo");
    const analysis = await analyzeRoom(room, image, job.owner_user_id);

    await reportProgress(job.id, 30, "Understanding your brief");
    const { brief, source: briefSource } = await extractBrief(payload.prompt, room, analysis, job.owner_user_id);
    const budgetMinor = brief.budget_max !== null ? parseMajorToMinor(String(brief.budget_max), room.currency) : room.budget_minor;
    await q(
      `update rooms set budget_minor = $2, room_type = $3,
         preferences = preferences || jsonb_build_object('styles', $4::jsonb, 'colors', $5::jsonb, 'materials', $6::jsonb) where id = $1`,
      [room.id, budgetMinor, brief.room_type, JSON.stringify(brief.styles), JSON.stringify(brief.colors), JSON.stringify(brief.materials)],
    );

    await reportProgress(job.id, 45, "Finding real products");
    // Three or more named products (or "only") = the client's own list: nothing is added to it. Fewer = the room's
    // default roles complete the design.
    const onlyNamed = brief.include_roles.length >= 3 || (/\bonly\b|فقط|بس\b/i.test(payload.prompt) && brief.include_roles.length > 0);
    const defaults = DEFAULT_ROLES[brief.room_type] ?? DEFAULT_ROLES.other!;
    const roles = [...new Set([...brief.include_roles, ...(onlyNamed ? [] : defaults)])].filter((r) => !brief.exclude_roles.includes(r)).slice(0, 8);
    const candidates = await retrieveCandidates({
      roles,
      terms: [...brief.styles, ...brief.colors, ...brief.materials],
      currency: room.currency,
      market: room.market_code,
      maxUnitPriceMinor: budgetMinor,
      limitPerRole: 16, // enough choice for the budget optimiser; the language model sees the six best per role
      limit: 140,
      indoor: brief.room_type !== "outdoor",
    });
    const byRole = new Map<string, Candidate[]>();
    for (const c of candidates) byRole.set(c.role ?? "", [...(byRole.get(c.role ?? "") ?? []), c]);

    await reportProgress(job.id, 60, "Planning the design");
    let plan: PlanResult;
    await syncOnlineConsent(job.owner_user_id);
    // The client's own list needs no language model: the exact optimiser picks variants and quantities within the budget.
    const llm = onlyNamed && freeTextTier() ? null : getTextProvider();
    if (llm && candidates.length) {
      try {
        const seen = new Map<string, number>();
        const short = candidates.filter((c) => { const n = (seen.get(c.role ?? "") ?? 0) + 1; seen.set(c.role ?? "", n); return n <= 6; });
        plan = await planWithLLM(llm, brief, analysis, short, budgetMinor, room.currency);
        if (!plan.selections.length) throw new Error("empty plan");
        // The client's list and budget are facts, not suggestions: if the model dropped, repeated or overspent, its
        // wording stays and the selection comes from the exact optimiser.
        const cost = plan.selections.reduce((s, x) => s + (unitPrice(x) ?? 0) * x.quantity, 0);
        if (!coversRequest(plan, brief, byRole) || (budgetMinor !== null && cost > budgetMinor)) {
          const exact = planDeterministic(brief, roles, byRole, budgetMinor);
          plan = { ...plan, selections: exact.selections, warnings: exact.warnings };
        }
      } catch (e) {
        plan = planDeterministic(brief, roles, byRole, budgetMinor);
        plan.warnings.push(`AI planner unavailable (${(e as Error).message.slice(0, 80)}); used the rules planner.`);
      }
    } else {
      plan = planDeterministic(brief, roles, byRole, budgetMinor);
    }
    plan.selections = enforceBudget(plan.selections, byRole, budgetMinor, plan.warnings);

    const limitations = NOT_IN_CATALOG.filter(([, re]) => re.test(payload.prompt)).map(([w]) => `The current catalog has no ${w} yet, so none were added.`);
    for (const r of roles) if (!byRole.has(r)) limitations.push(`No ${r.replace(/_/g, " ")} available${budgetMinor !== null ? " within budget" : ""} in the catalog.`);

    const items = plan.selections.map((s) => selectionToItem(s, room.currency));
    const version = await createVersion({
      roomId: room.id,
      parentId: payload.parentVersionId ?? null,
      userId: job.owner_user_id,
      currency: room.currency,
      budgetMinor,
      items,
      prompt: payload.prompt,
      brief: { ...brief, source: briefSource, budget_minor: budgetMinor },
      plan: { concept: plan.concept, palette: plan.palette, layout_constraints: plan.layout_constraints, assumptions: plan.assumptions, planner: plan.planner, catalog_limitations: [...new Set(limitations)], room_analysis: analysis },
      warnings: [...plan.warnings, ...new Set(limitations)],
      changeSummary: "New design concept",
      sourceImageId: image?.id ?? null,
      imagePath: null,
      imageMeta: null,
      imageStatus: "generating",
    });
    versionId = version.id;
    await q("update generation_jobs set design_version_id=$2 where id=$1", [job.id, versionId]);
    await reportProgress(job.id, 70, "Design plan ready", { versionId });

    for (const it of items) {
      await q("insert into analytics_events(event, product_id, merchant_org_id, user_id, design_version_id) select 'product_recommended', p.id, p.merchant_org_id, $2, $3 from products p where p.id=$1", [it.product_id, job.owner_user_id, versionId]);
    }
    const questions = brief.clarification_questions.length ? `\n\nTo refine: ${brief.clarification_questions.join(" ")}` : "";
    await addMessage(room.id, "assistant", `${plan.concept}\n\nI selected ${items.length} real catalog products${budgetMinor !== null ? " within your budget" : ""}.${limitations.length ? " " + [...new Set(limitations)].join(" ") : ""}${questions}`, {
      intent: "GENERATE_DESIGN",
      versionId,
    });
  }

  // A failed render must not throw away a valid plan: keep the version, mark the image failed,
  // and refund the credits (the user can press "Update visualization" later).
  try {
    const render = await renderVersion(job, versionId);
    return { versionId, ...render };
  } catch (e) {
    await addMessage(job.room_id, "assistant", `Your product plan is saved, but the visualization could not be rendered right now (${(e as Error).message.slice(0, 120)}). Credits were refunded — press “Update visualization” to try again.`, { versionId });
    return { versionId, render_error: (e as Error).message.slice(0, 300), refund: true };
  }
}

/** Stage G: render a version's image from its saved items. */
export type RenderStyle = "products";

/** Why a render could not be produced (shown in the app with its recovery action). */
export type RenderErrorKind =
  | "engine_not_running" | "engine_outdated" | "renderer_unavailable" | "disabled" | "no_room_photo" | "no_products"
  | "no_product_photos" | "no_valid_meshes" | "render_failed" | "empty_scene" | "persist_failed"
  | "online_ai_off" | "ai_service_unavailable" | "not_verified";
/** One selected product's fate in a render: shown in the picture, approximate, or left out with the exact reason. */
export type ProductOutcome = { item_id: string; product_id: string | null; name: string; quantity: number; placed: number; status: "rendered" | "approximate" | "excluded" | "missing" | "wrong" | "unchecked"; stage: string; reason?: string };
export class RenderFailure extends Error {
  constructor(readonly kind: RenderErrorKind, message: string, readonly stage: string, readonly action: string, readonly products?: ProductOutcome[]) {
    super(message);
  }
}
/** A requested 3-D render could not be produced. Never replaced by a 2-D picture (that is a separate, explicit mode). */
export class Render3dUnavailable extends RenderFailure {}

/** Non-private facts about one render attempt (no photos, paths or credentials) — the app's "Render diagnostics". */
export type RenderDiagnostics = {
  job_id: string; version_id: string; mode: RenderMode; stage: string; started_at: string; elapsed_ms: number | null;
  engine: { ok: boolean; device: string | null; code: string; reason?: string } | null;
  renderer: { ok: boolean; backend: string; detail: string | null; reason?: string } | null;
  selected: number; with_photo: number; valid_meshes: number; rejected: number; rendered_instances: number;
  kind?: RenderErrorKind; reason?: string; action?: string; products: ProductOutcome[];
};
function newDiagnostics(job: JobRow, versionId: string, mode: RenderMode, selected: number): RenderDiagnostics & { t0: number } {
  return { job_id: job.id, version_id: versionId, mode, stage: "start", started_at: new Date().toISOString(), elapsed_ms: null, engine: null, renderer: null, selected, with_photo: 0, valid_meshes: 0, rejected: 0, rendered_instances: 0, products: [], t0: Date.now() };
}
const publicDiag = (d: RenderDiagnostics & { t0?: number }): RenderDiagnostics => {
  const { t0, ...rest } = d;
  return { ...rest, elapsed_ms: t0 ? Date.now() - t0 : rest.elapsed_ms };
};
/** image_meta may hold JSON null from older versions: merge into an object either way. */
const META_OBJ = "(case when jsonb_typeof(image_meta) = 'object' then image_meta else '{}'::jsonb end)";

async function saveRenderFailure(versionId: string, diag: RenderDiagnostics & { t0: number }, e: unknown): Promise<Record<string, unknown>> {
  const f = e instanceof RenderFailure
    ? e
    : new RenderFailure("render_failed", `unexpected error during “${diag.stage}”: ${((e as Error)?.message ?? String(e)).slice(0, 300)}`, diag.stage, "Press Render again. If it fails again, copy the render diagnostics below and send them to support.");
  Object.assign(diag, { kind: f.kind, reason: f.message, action: f.action, stage: f.stage });
  if (f.products?.length) diag.products = f.products;
  diag.rejected = diag.products.filter((p) => p.status === "excluded").length;
  const pub = publicDiag(diag);
  const prev = await q1<{ warnings: string[] | null }>("select warnings from design_versions where id=$1", [versionId]);
  const kept = (prev?.warnings ?? []).filter((w) => !RENDER_WARNING.test(w));
  const msg = `No render: ${f.message}. No 2-D picture was substituted. ${f.action}`;
  const renderError = { kind: f.kind, reason: f.message, action: f.action, stage: f.stage, products: pub.products, at: new Date().toISOString() };
  // The version shows the room photo + the reason, never the previous version's picture (it showed other products):
  // the inherited picture and its description are dropped; older pictures stay on their own versions.
  await q(`update design_versions set image_status='failed', image_path=null,
              image_meta = (${META_OBJ} - array['ms','model','tried','floor_y','partial','fidelity','provider','placement','room_objects','exact_products','render_quality','products_placed','render_products','products_missing','references_used','guide_path','product_drift','room_change','room_changed','light_pass','product_refs','geometry']) || $3::jsonb,
              warnings=$2::jsonb where id=$1`, [
    versionId, JSON.stringify([...kept, msg]), JSON.stringify({ render_error: renderError, render_diagnostics: pub }),
  ]);
  return { image: "not_rendered", reason: f.message, kind: f.kind, render3d: false, refund: true };
}

/** Positions the user set in the interactive 3-D editor, per product (one entry per physical piece). */
export type SceneEdits = { instances: { productId: string; position: { x: number; y: number; z: number }; rotationY: number; support?: string }[]; savedAt?: string };

/** Replaces the automatic placement of every product the user arranged in the 3-D editor (pieces of other products keep the automatic layout). */
export function applySceneEdits(inst: SceneInstance[], edits: SceneEdits | null): SceneInstance[] {
  if (!edits?.instances?.length) return inst;
  const byProduct = new Map<string, SceneEdits["instances"]>();
  for (const e of edits.instances) byProduct.set(e.productId, [...(byProduct.get(e.productId) ?? []), e]);
  const out: SceneInstance[] = [];
  const done = new Set<string>();
  for (const s of inst) {
    const list = byProduct.get(s.productId);
    if (!list) {
      out.push(s);
      continue;
    }
    if (done.has(s.productId)) continue;
    done.add(s.productId);
    list.forEach((e, k) => {
      const position = { x: +e.position.x.toFixed(3), y: +e.position.y.toFixed(3), z: +e.position.z.toFixed(3) };
      out.push({ ...s, instanceId: `${s.itemKey}#${k}`, position, rotation: { x: 0, y: +e.rotationY.toFixed(1), z: 0 }, bbox: aabb(position, s.dimsCm, e.rotationY), supportSurface: e.support ?? s.supportSurface, confidence: s.confidence });
    });
  }
  return out;
}

/**
 * ai_photo (default): the room photo + the real product photos → an online image-editing model → a realistic photo.
 *   Lightweight: no local models, nothing to install.
 * 3d (optional, advanced): products reconstructed as 3-D models by the local engine (multi-GB install).
 * 2d_preview: the product photos placed in the room without AI (explicit draft only).
 */
export type RenderMode = "ai_photo" | "3d" | "2d_preview";
export async function renderVersion(job: JobRow, versionId: string, style: RenderStyle = "products", mode: RenderMode = "ai_photo"): Promise<Record<string, unknown>> {
  await syncOnlineConsent(job.owner_user_id);
  if (mode === "ai_photo" && !getImageProvider()?.info.isMock) return renderAiPhoto(job, versionId);
  const provider = getImageProvider();
  const version = await getVersion(versionId);
  if (!version) throw new Error("Version not found");
  if (!provider) {
    await q("update design_versions set image_status='none' where id=$1", [versionId]);
    return { image: "disabled" };
  }
  await q("update design_versions set image_status='generating' where id=$1", [versionId]);
  await reportProgress(job.id, 75, "Rendering the visualization");
  const items = await getItems(versionId);
  const image = version.source_image_id
    ? await q1<{ id: string; storage_path: string; width: number; height: number }>("select id, storage_path, width, height from room_images where id=$1", [version.source_image_id])
    : await latestRoomImage(version.room_id);
  const plan = (version.plan ?? {}) as { concept?: string; palette?: string[] };
  const brief = (version.brief ?? {}) as { styles?: string[]; room_type?: string };
  // Real catalog attributes for each item (materials, colours) → better visual descriptions.
  const attrs = await q<{ id: string; materials: string[]; colors: string[] }>("select id, materials, colors from products where id = any($1::uuid[])", [items.map((i) => i.product_id).filter(Boolean)]);
  const visuals: ItemVisual[] = items.map((it) => {
    const a = attrs.find((x) => x.id === it.product_id);
    return { role: it.design_role ?? "decor item", name: it.name_snapshot, materials: a?.materials ?? [], colors: a?.colors ?? [], size: it.variant_label_snapshot, placement: it.placement };
  });
  const size = renderSize(image?.width, image?.height);
  // Default: the catalog products, rebuilt as validated 3-D models and rendered into the room photo. Every way this can
  // fail ends in a structured reason (kind, stage, per-product outcomes, recovery action) saved with the version —
  // never a bare "failed", never a silently substituted 2-D picture.
  if (style === "products" && !provider.info.isMock) {
    const diag = newDiagnostics(job, versionId, mode, items.length);
    try {
      if (!image) throw new RenderFailure("no_room_photo", "the design has no room photo", "input", "Upload a room photo, then render again.");
      if (!items.length) throw new RenderFailure("no_products", "no products are selected", "input", "Add products from the catalog, then render again.");
      return await renderWithRealProducts(job, versionId, version.version_number, items, image.storage_path, size, provider, { roomType: brief.room_type ?? "living_room", style: (brief.styles ?? []).join(", ") || "modern", mode }, diag);
    } catch (e) {
      return saveRenderFailure(versionId, diag, e);
    }
  }
  const withRefs = provider.info.capabilities.multipleReferenceImages > 0 && !!image;
  const prompts = buildRenderPrompts({ concept: plan.concept ?? "", palette: plan.palette ?? [], roomType: brief.room_type ?? "room", items: visuals, withReferences: withRefs, styles: brief.styles ?? [] });
  const started = Date.now();
  try {
    const result = await provider.render({
      prompt: prompts.instruction,
      descriptivePrompt: prompts.descriptive,
      roomImageDataUri: image ? await toDataUri(image.storage_path, 1024) : undefined,
      referenceImageUrls: withRefs ? items.map((i) => i.image_url_snapshot).filter((u): u is string => !!u) : [],
      ...size,
      seed: version.version_number,
    });
    const ext = result.mime.includes("png") ? "png" : "jpg";
    const path = await putFile("renders", result.bytes, ext);
    const meta = { provider: result.provider, model: result.model, fidelity: result.fidelity, references_used: result.referencesUsed, ms: Date.now() - started, prompt: result.fidelity === "room_edit" && result.provider === "local" ? prompts.descriptive : prompts.instruction, tried: (result as { tried?: string[] }).tried ?? [] };
    await q("update design_versions set image_status='current', image_path=$2, image_meta=$3 where id=$1", [versionId, path, JSON.stringify(meta)]);
    return meta;
  } catch (e) {
    await q("update design_versions set image_status='failed', warnings = warnings || $2::jsonb where id=$1", [versionId, JSON.stringify([`Visualization failed: ${(e as Error).message.slice(0, 160)}`])]);
    throw e;
  }
}

/** Instruction for the blending pass (editing models). */
const HARMONIZE_PROMPT =
  "Re-render this as one coherent, realistic, professionally photographed interior. The furniture pieces were cut from product photos " +
  "and placed in the room: make each piece stand naturally on the floor with correct perspective and scale for this room, " +
  "with consistent lighting, colour temperature, contact shadows and soft floor reflections. " +
  "Keep each piece's exact design, shape, colours, materials and patterns, and keep their positions. " +
  "Do not add, remove, replace or restyle any furniture. Keep the walls, windows, doors and floor unchanged.";

/**
 * Real-product render (placement pipeline, see docs/AI_PIPELINE.md):
 *   1. product references: each product photo is classified (isolated / staged scene / several pieces / set)
 *      and ONE piece is segmented (Grounding DINO + SAM + BiRefNet edges) → product_assets (cached);
 *   2. sizes: the chosen variant's catalog dimensions, validated and normalised (product-dims.ts);
 *   3. room: depth + edges + doors → floor plane, horizon, camera height, free floor, obstacles;
 *   4. plan: every unit of every product (quantity) placed in real centimetres, scaled by perspective;
 *   5. validation (counts, sizes, collisions, floor contact, ambiguity) → warnings shown to the user;
 *   6. render (shadows from real footprints) → optional free AI light blending (kept only if the AI kept
 *      every product where it was placed).
 * Works with no AI service at all (returns the composed photo, labelled as such).
 */
async function renderWithRealProducts(
  job: JobRow,
  versionId: string,
  versionNumber: number,
  items: (ItemRow & { id: string })[],
  roomPath: string,
  size: { width: number; height: number },
  provider: ReturnType<typeof getImageProvider>,
  ctx: { roomType: string; style: string; mode?: RenderMode },
  diag: RenderDiagnostics & { t0: number },
): Promise<Record<string, unknown>> {
  const want3d = ctx.mode !== "2d_preview";
  const started = Date.now();
  const outcomes = diag.products;
  const outcome = (it: ItemRow & { id: string }, o: Omit<ProductOutcome, "item_id" | "product_id" | "name" | "quantity" | "placed"> & { placed?: number; quantity?: number }) => {
    const i = outcomes.findIndex((x) => x.item_id === it.id);
    const row = { item_id: it.id, product_id: it.product_id ?? null, name: it.name_snapshot, quantity: it.quantity, placed: 0, ...o };
    if (i >= 0) outcomes[i] = row;
    else outcomes.push(row);
  };
  // Preflight first: a missing engine or renderer is reported in seconds, not after minutes of product preparation.
  if (want3d) {
    diag.stage = "preflight";
    await reportProgress(job.id, 76, "Checking the local 3-D engine and renderer");
    if (env().RENDER_3D === "off") throw new RenderFailure("disabled", "3-D rendering is turned off on this computer (RENDER_3D=off)", "preflight", "Remove RENDER_3D=off from the settings file, or choose “2D Preview” explicitly.");
    const st = await engine3dStatus();
    diag.engine = { ok: st.ok, device: st.device, code: st.code, reason: st.reason };
    if (!st.ok) {
      throw new Render3dUnavailable(st.code === "outdated" ? "engine_outdated" : "engine_not_running", st.reason ?? "the local AI engine is not ready", "preflight",
        st.code === "outdated" ? "Repair the local AI engine (Settings → Local AI engine → Repair), then render again." : "Start the local AI engine (Settings → Local AI engine → Start; first time: Set up), then render again.");
    }
    const rs = await rendererStatus();
    diag.renderer = rs;
    if (!rs.ok) throw new Render3dUnavailable("renderer_unavailable", `the 3-D renderer could not start — ${rs.reason}`, "preflight", "Install or update Microsoft Edge or Google Chrome (the renderer uses the Chromium already on this computer), or restart the app, then render again.");
  }
  diag.stage = "product photos";
  await reportProgress(job.id, 76, "Preparing the real product photos");
  const inputs: PlanInput[] = [];
  const cutouts = new Map<string, Buffer>();
  const assetInfo = new Map<string, { classification: string; status: string; confidence: number; method: string; notes: string[]; quality?: string | null; reconstruction?: unknown }>();
  // Sources for the 3-D model of each item: validated reference, authentic cut-out, photo URL, material tags.
  const meshSrc = new Map<string, { ref: Buffer; isolated: Buffer | null; sourceUrl: string; variantKey?: string; materials: string[]; urls: string[]; variantLabel: string | null; siblingLabels: string[] }>();
  const missing: string[] = [];
  const review: string[] = [];
  const notPlaced: string[] = [];
  let done = 0;
  for (const it of items) {
    // Product understanding first (function, mount, room fit) — a sink is not a bowl, a sconce goes on a wall.
    const sem = productSemantics({ name: it.name_snapshot, categoryRole: it.design_role ?? "decor", variantLabel: it.variant_label_snapshot });
    const fit = fitsRoom(sem, ctx.roomType);
    if (!sem.placeable || !fit.ok) {
      notPlaced.push(`${it.name_snapshot}: ${fit.reason ?? "not a placeable product"} — not placed in the picture.`);
      outcome(it, { status: "excluded", stage: "product type", reason: fit.reason ?? "not a placeable product" });
      continue;
    }
    const role = sem.role;
    const imgs = [it.image_url_snapshot, ...(await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [it.product_id])).map((r) => r.url)].filter((u): u is string => !!u);
    const prod = it.product_id ? await q1<{ width_cm: number | null; height_cm: number | null; depth_cm: number | null; materials: string[] }>("select width_cm::float, height_cm::float, depth_cm::float, materials from products where id=$1", [it.product_id]) : null;
    const dims = dimsFor(role, it.variant_label_snapshot, prod);
    let png: Buffer | null = null;
    let asset: PlanInput["asset"] = null;
    let assetError: string | null = imgs.length ? null : "the catalog has no photo for this product";
    if (it.product_id) {
      const av = assetVariant(sem, it.name_snapshot);
      const res = await getProductAsset({ productId: it.product_id, role, name: it.name_snapshot, urls: imgs, dims, ...av }).catch((e: Error) => {
        assetError = e.message.slice(0, 200);
        return null;
      });
      if (res && !res.best && res.all.some((a) => a.qualityStatus === "needs_review")) {
        // Every photo failed the quality gate: never fall back to a whole-photo cut-out (it would be broken too).
        review.push(it.name_snapshot);
        outcome(it, { status: "excluded", stage: "product photo", reason: "every product photo failed the cut-out quality check" });
        continue;
      }
      if (res?.best && res.png) {
        png = res.png;
        const siblings = (await q<{ label: string }>("select label from product_variants where product_id=$1", [it.product_id])).map((r) => r.label);
        meshSrc.set(it.id, {
          ref: res.png, isolated: res.best.cutoutPath ? await getFile(res.best.cutoutPath).catch(() => null) : null, sourceUrl: res.best.sourceUrl, variantKey: av.variantKey,
          materials: prod?.materials ?? [], urls: imgs, variantLabel: it.variant_label_snapshot ?? null, siblingLabels: siblings,
        });
        asset = { aspect: res.best.aspect, widthPx: res.best.widthPx, heightPx: res.best.heightPx, classification: res.best.classification, status: res.best.status, confidence: res.best.confidence };
        assetInfo.set(it.id, {
          classification: res.best.classification, status: res.best.status, confidence: res.best.confidence, method: res.best.method, notes: res.best.notes,
          quality: res.best.qualityStatus ?? null, reconstruction: res.best.reconstruction ?? null,
        });
      }
    }
    if (!png) {
      // Fallback: earlier cut-out methods (single instance, else the cleanest whole-photo cut-out).
      const best = (await productInstanceCutout(imgs, role, it.name_snapshot).catch(() => null)) ?? (await bestCutout(imgs).catch(() => null));
      if (best) {
        png = best.cut.png;
        asset = { aspect: best.cut.height / best.cut.width, widthPx: best.cut.width, heightPx: best.cut.height, classification: "staged_scene", status: "ambiguous", confidence: 0.45 };
        assetInfo.set(it.id, { classification: "unverified", status: "ambiguous", confidence: 0.45, method: "fallback cut-out", notes: ["photo could not be analysed — whole-photo cut-out used"] });
      }
    }
    if (!png || !asset) {
      missing.push(it.name_snapshot);
      outcome(it, { status: "excluded", stage: "product photo", reason: assetError ? `product photo could not be prepared: ${assetError}` : "no usable product photo (download or segmentation failed)" });
      continue;
    }
    outcome(it, { status: "excluded", stage: "3-D model", reason: "not processed yet" });
    const prep = await prepareCutout(role, png);
    cutouts.set(it.id, prep.png);
    inputs.push({ key: it.id, productId: it.product_id ?? it.id, name: it.name_snapshot, role, quantity: it.quantity, dims, asset: { ...asset, aspect: prep.height / prep.width, widthPx: prep.width, heightPx: prep.height } });
    done++;
    await reportProgress(job.id, 76 + Math.round((done / items.length) * 8), `Preparing the real product photos (${done}/${items.length})`);
  }
  diag.with_photo = inputs.length;
  if (!inputs.length) {
    throw new RenderFailure("no_product_photos", `none of the ${items.length} selected product${items.length === 1 ? "" : "s"} could be prepared for the picture`, "product photos",
      "Replace them with other catalog products, or retry their photos on the 3-D Assets page, then render again.", outcomes);
  }
  diag.stage = "room analysis";
  await reportProgress(job.id, 86, "Measuring your room (floor, walls, doors, windows)");
  const room = await sharp(await getFile(roomPath)).rotate().jpeg().toBuffer();
  // Free each photo model as soon as its step is done: detector + segmenter + depth held together peaked at
  // ~7 GB in the worker (the desktop app's main process). Reloading costs seconds; running out of memory costs the job.
  await releaseModel("sam");
  const geometry = applyMeasurements(await analyzeRoomGeometry(room, size), await measurementsOf(job.room_id));
  await releaseModel("depth");
  await releaseModel("detector");
  await reportProgress(job.id, 88, "Placing every product at its real size");
  let plan = planPlacement(geometry, inputs);

  // ---- 3-D render (default): every catalog product as a reconstructed, validated mesh ----
  // Each product succeeds or fails on its own: one bad model leaves that piece out (reported), never the whole room.
  let r3d: { image: Buffer; instances: SceneInstance[]; collisions: unknown[]; light: unknown; ms: number; excluded: string[]; meshes: Record<string, unknown> } | null = null;
  const tried: string[] = [];
  const approx: string[] = [];
  let editorNote: string | null = null;
  if (want3d) {
    diag.stage = "3-D models";
    let last: [number, string] = [89, "Building 3-D models of the products"];
    const beat = setInterval(() => void reportProgress(job.id, last[0], last[1]).catch(() => {}), 60_000);
    try {
      const meshes = new Map<string, SceneMesh>();
      const excluded: string[] = [];
      const meshInfo: Record<string, unknown> = {};
      for (const [k, inp] of inputs.entries()) {
        const it = items.find((x) => x.id === inp.key)!;
        const src = meshSrc.get(inp.key);
        last = [89 + Math.round((k / inputs.length) * 6), `Building 3-D models of the products (${k + 1}/${inputs.length})`];
        await reportProgress(job.id, last[0], last[1]);
        const leaveOut = (reason: string) => {
          excluded.push(`${inp.name}: ${reason}`);
          outcome(it, { status: "excluded", stage: "3-D model", reason });
        };
        if (!src) {
          leaveOut("no validated product photo for a 3-D model");
          continue;
        }
        let got: Awaited<ReturnType<typeof getProductMesh>>;
        try {
          got = await getProductMesh({
            productId: inp.productId, variantKey: src.variantKey, variantLabel: src.variantLabel, siblingLabels: src.siblingLabels, urls: src.urls, name: inp.name, role: inp.role,
            dims: inp.dims, refPng: src.ref, isolatedPng: src.isolated, sourceUrl: src.sourceUrl, materials: src.materials,
          });
        } catch (e) {
          leaveOut(`3-D reconstruction failed (${(e as Error).message.slice(0, 160)})`);
          continue;
        }
        const { mesh, glb } = got;
        if (mesh?.reviewDecision === "rejected") {
          leaveOut("3-D model was rejected on the 3-D Assets page — rebuild it there to use it");
          continue;
        }
        if (!mesh || !glb || !RENDERABLE.has(mesh.status) || !mesh.stats) {
          // Never render a damaged reconstruction: the piece is left out and reported, after the bounded retries.
          leaveOut(`3-D model needs review after ${mesh?.attempts?.length ?? 0} reconstruction attempt(s) (${mesh?.quality?.reasons.slice(0, 3).join("; ") || "reconstruction failed"})`);
          continue;
        }
        if (mesh.status === "approximate") approx.push(`${inp.name}: 3-D model is approximate — ${mesh.quality?.estimated ?? "part of the shape is inferred"}`);
        outcome(it, { status: mesh.status === "approximate" ? "approximate" : "rendered", stage: "3-D model" });
        const sz = mesh.stats.size_cm;
        meshes.set(inp.key, { glb, meshRef: mesh.meshPath!, sizeCm: { w: sz.w, h: sz.h, d: sz.d }, confidence: mesh.confidence, variantId: it.variant_id ?? null, roughness: mesh.stats.material?.roughness, metalness: mesh.stats.material?.metalness });
        meshInfo[inp.key] = {
          path: mesh.meshPath, views: mesh.viewsPath, vertices: mesh.stats.vertices, faces: mesh.stats.faces, size_cm: sz, method: mesh.method, confidence: mesh.confidence,
          status: mesh.status, strategy: mesh.strategy, shapeClass: mesh.shapeClass, dimensionErrors: mesh.stats.dimension_errors, assumed: mesh.stats.assumed, attempts: mesh.attempts?.length ?? 0,
        };
      }
      diag.valid_meshes = meshes.size;
      if (!meshes.size) {
        throw new RenderFailure("no_valid_meshes", `none of the ${inputs.length} product${inputs.length === 1 ? "" : "s"} with a photo has a validated 3-D model`, "3-D models",
          "Rebuild the models on the 3-D Assets page, or replace these products with ones whose 3-D model is ready (“3-D ready” in the catalog), then render again.", outcomes);
      }
      diag.stage = "rendering";
      last = [96, "Rendering the room in 3-D (camera, light, shadows)"];
      await reportProgress(job.id, last[0], last[1]);
      const plan3d = planPlacement(geometry, inputs.filter((i) => meshes.has(i.key)));
      const edits = (await q1<{ scene_edits: SceneEdits | null }>("select scene_edits from design_versions where id=$1", [versionId]))?.scene_edits ?? null;
      const inst = applySceneEdits(buildScene(geometry, plan3d, meshes, { seed: versionNumber }), edits);
      if (edits?.instances?.length) editorNote = `Layout from the 3-D editor: ${edits.instances.length} piece${edits.instances.length === 1 ? "" : "s"} placed by you.`;
      for (const [key] of meshes) {
        const it = items.find((x) => x.id === key)!;
        const n = inst.filter((x) => x.itemKey === key).length;
        const o = outcomes.find((x) => x.item_id === key);
        if (!o) continue;
        o.placed = n;
        if (!n) {
          Object.assign(o, { status: "excluded", stage: "placement", reason: "no free place in the room for it at its real size" });
          excluded.push(`${it.name_snapshot}: no free place in the room for it at its real size`);
        } else if (n < it.quantity) o.reason = `${n} of ${it.quantity} placed — no free space for more at the real size`;
      }
      if (!inst.length) throw new RenderFailure("empty_scene", "the scene has no product in it — no free place was found in the room for any product at its real size", "placement", "Choose fewer or smaller products, or a photo that shows more free floor, then render again.", outcomes);
      let r: Awaited<ReturnType<typeof renderRoom3d>>;
      try {
        r = await renderRoom3d(room, geometry, inst, meshes, { shadowMap: QUALITY[await qualityPreset()].shadowMap });
      } catch (e) {
        throw new RenderFailure("render_failed", `the 3-D renderer failed: ${(e as Error).message.split("\n")[0]!.slice(0, 240)}`, "rendering", "Press Render again; if it repeats, restart the app (the renderer restarts with it).", outcomes);
      }
      // A completed render is checked before it is shown: decodable, and at least one product visible in it.
      const metaImg = await sharp(r.image).metadata().catch(() => null);
      if (!metaImg?.width || !metaImg.height) throw new RenderFailure("render_failed", "the renderer returned an image that cannot be decoded", "rendering", "Press Render again.", outcomes);
      const counted = r.instances.filter((x) => typeof x.visiblePx === "number");
      if (counted.length && counted.every((x) => (x.visiblePx ?? 0) === 0)) {
        throw new RenderFailure("empty_scene", "the rendered scene shows none of the placed products (all outside the picture or hidden)", "rendering", "Open “Arrange in 3-D” to move the pieces into view, then render again.", outcomes);
      }
      diag.rendered_instances = r.instances.length;
      plan = plan3d;
      r3d = { ...r, excluded, meshes: meshInfo };
    } finally {
      clearInterval(beat);
    }
  }

  // 2-D preview path (fallback; labelled "2D Preview" in the app). Refined scene render needs the local engine.
  const engine = r3d ? { ok: false, device: null, reason: "3-D render used" } : await engineStatus();
  const validation = validatePlan(geometry, plan, inputs);
  // The 2-D compositor is the explicit 2D Preview only: it never runs after a 3-D render (it could only fail it).
  const composed = r3d ? null : await renderPlan(room, geometry, plan, cutouts, { debug: true });
  const debugPath = composed?.debug ? await putFile("renders", composed.debug, "jpg").catch(() => null) : null;

  let finalImage = r3d?.image ?? composed!.image;
  let fidelity: "render_3d" | "scene_refined" | "product_composite" | "product_composite_raw" = r3d ? "render_3d" : "product_composite_raw";
  let model = r3d ? "three.js (WebGL) + reconstructed catalog meshes" : "compositor";
  let providerId = r3d ? "render3d" : "compositor";
  let exact = true;
  const extraWarnings: string[] = r3d ? [...r3d.excluded.map((x) => `Not shown in 3-D — ${x}.`), ...approx.map((x) => `Approximate 3-D — ${x}.`), ...(editorNote ? [editorNote] : [])] : [];
  let scene: Awaited<ReturnType<typeof renderScene>> | null = null;
  if (engine.ok) {
    // A CPU engine pass can take minutes: keep the job's lease alive between progress steps.
    let last: [number, string] = [90, "Building the scene (local AI)"];
    const beat = setInterval(() => void reportProgress(job.id, last[0], last[1]).catch(() => {}), 60_000);
    try {
      scene = await renderScene({
        room, g: geometry, plan, cutouts, style: ctx.style, seed: versionNumber,
        onProgress: (pct, msg) => {
          last = [pct, msg];
          return reportProgress(job.id, pct, msg);
        },
      });
      finalImage = scene.image;
      fidelity = "scene_refined";
      model = scene.model;
      providerId = "local";
      exact = !scene.validation.identity.some((x) => !x.ok && !x.corrected);
    } catch (e) {
      tried.push(`local scene refinement: ${(e as Error).message.slice(0, 200)}`);
      extraWarnings.push(`Basic preview: the local AI refinement failed (${(e as Error).message.slice(0, 80)}).`);
    } finally {
      clearInterval(beat);
    }
  } else if (!r3d) {
    extraWarnings.push(`2D Preview (chosen): product photos placed without scene refinement — ${engine.reason ?? "local AI engine unavailable"}.`);
  }
  if (!scene && !r3d && provider && !provider.info.isMock) {
    await reportProgress(job.id, 90, "Blending light and shadows");
    try {
      const blended = await provider.render({
        mode: "harmonize",
        prompt: HARMONIZE_PROMPT,
        descriptivePrompt: "realistic professional interior photograph, natural daylight, soft realistic shadows under furniture, coherent lighting, high detail",
        roomImageDataUri: `data:image/jpeg;base64,${composed!.image.toString("base64")}`,
        referenceImageUrls: [],
        ...size,
        seed: versionNumber,
      });
      if (blended.provider === "local") {
        // The CPU engine only lightens the collage: restore the exact product pixels.
        const merged = await reapplyProducts(blended.bytes, composed!.image, composed!.productLayer, size);
        finalImage = merged.image;
        exact = merged.exactProducts;
      } else {
        // GPU editing models redraw the scene. Keep their result only if every product is still where it was
        // placed (same count, size and position); otherwise the exact placement is shown.
        const err = await productAlignmentError(blended.bytes, composed!.image, composed!.productLayer, size);
        if (err < 34) {
          finalImage = await sharp(blended.bytes).resize(size.width, size.height, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
          exact = false;
        } else {
          extraWarnings.push("The AI light-blending moved or changed some products, so the exact placement is shown instead.");
          throw new Error(`AI blend rejected (product alignment error ${Math.round(err)})`);
        }
      }
      fidelity = "product_composite";
      model = blended.model;
      providerId = blended.provider;
      tried.push(...((blended as { tried?: string[] }).tried ?? []));
    } catch (e) {
      tried.push((e as Error).message.slice(0, 300));
    }
  }
  diag.stage = "saving";
  let path: string;
  try {
    path = await putFile("renders", finalImage, "jpg");
    const back = await getFile(path);
    if (!(await sharp(back).metadata()).width) throw new Error("saved file is not a readable image");
  } catch (e) {
    throw new RenderFailure("persist_failed", `the picture was rendered but could not be saved (${(e as Error).message.slice(0, 160)})`, "saving", "Check free disk space in the app's data folder, then render again.", outcomes);
  }
  const placement = {
    engine: "planner-v1",
    geometry: {
      floor_y: geometry.floorY,
      // camera of the photo (the interactive 3-D editor uses the same projection as the renderer)
      width: geometry.W,
      height: geometry.H,
      focal_px: +geometry.focalPx.toFixed(2),
      horizon_y_exact: +geometry.horizonY.toFixed(2),
      camera_height_exact_cm: +geometry.cameraHeightCm.toFixed(2),
      near_z_cm: Math.round(geometry.nearZ),
      horizon_y: Math.round(geometry.horizonY),
      camera_height_cm: Math.round(geometry.cameraHeightCm),
      camera_source: geometry.cameraSource,
      wall_distance_cm: Math.round(geometry.wallZ),
      back_wall_width_cm: geometry.backWallWidthCm,
      confidence: geometry.confidence,
      method: geometry.method,
      objects: geometry.obstacles.filter((o) => o.source === "detector").map((o) => o.label),
    },
    items: plan.items.map((it) => ({
      item_id: it.key,
      product_id: it.productId,
      name: it.name,
      role: it.role,
      quantity_requested: it.quantityRequested,
      quantity_placed: it.quantityPlaced,
      size_cm: { w: it.dims.widthCm, d: it.dims.depthCm, h: it.dims.heightCm },
      size_source: it.dims.source,
      approximate: it.dims.approximate,
      fit: it.fit,
      size_conflict: it.sizeConflict,
      asset: assetInfo.get(it.key) ?? null,
      confidence: it.confidence,
      instances: it.instances.map((x) => ({ zone: x.zone, x_cm: Math.round(x.X), z_cm: Math.round(x.Z), px: x.rect, px_per_cm: Number(x.pxPerCm.toFixed(2)), orientation: x.orientation, mount: x.mount })),
      warnings: it.warnings,
    })),
    validation: { score: validation.score, checks_ok: validation.checks.filter((c) => c.ok).length, checks_total: validation.checks.length, warnings: validation.warnings },
    debug_path: debugPath,
    mode: "catalog_only",
    // Scene representation: one entry per physical instance (quantity = distinct instances).
    scene_instances: r3d
      ? r3d.instances
      : plan.items.flatMap((it) =>
      it.instances.map((x) => ({
        instance_id: `${it.key}#${x.index}`, product_id: it.productId, item_id: it.key, role: it.role,
        position_cm: { x: Math.round(x.X), z: Math.round(x.Z) }, rotation: x.orientation, size_cm: { w: it.dims.widthCm, d: it.dims.depthCm, h: it.dims.heightCm },
        anchor: x.mount, zone: x.zone, depth_cm: Math.round(x.Z), screen_px: x.rect, confidence: it.confidence,
      })),
    ),
    scene: scene ? { validation: scene.validation, seconds: scene.seconds, device: engine.device } : null,
    render3d: r3d ? { meshes: r3d.meshes, collisions: r3d.collisions, light: r3d.light, render_ms: r3d.ms, excluded: r3d.excluded } : null,
  };
  const meta = {
    provider: providerId, model, fidelity, exact_products: exact, render_quality: r3d ? "3d" : scene ? "refined" : "basic_preview",
    products_placed: r3d ? r3d.instances.length : composed!.drawn, products_missing: missing,
    room_objects: placement.geometry.objects, floor_y: geometry.floorY,
    placement, ms: Date.now() - started, tried,
    // Intended selection vs what is actually in the picture: a partial render says so, per product.
    partial: outcomes.some((o) => o.status === "excluded" || o.placed < o.quantity),
    render_products: outcomes,
    render_diagnostics: publicDiag(Object.assign(diag, { stage: "done", rejected: outcomes.filter((o) => o.status === "excluded").length, kind: undefined, reason: undefined, action: undefined })),
  };
  // User-facing warnings: what was not shown as asked (details are in the Placement panel).
  const important = validation.warnings.filter((w) => PLACEMENT_WARNING.test(w)).slice(0, 6);
  if (missing.length) important.unshift(`No clean product photo to place for: ${missing.join(", ")}.`);
  if (review.length) important.unshift(`Product photo needs review (cut-out failed the quality check, not placed): ${review.join(", ")}.`);
  important.unshift(...notPlaced);
  // The detector-based visibility check is kept in the metadata only: it under-detects small pieces (low recall),
  // so it would mostly produce false alarms in the user's warnings.
  important.push(...extraWarnings, ...(scene?.validation.warnings ?? []).filter((w) => !/clearly recognisable/.test(w)).slice(0, 4));
  // A re-render replaces the previous render's warnings instead of piling them up; the design's own warnings
  // (budget, catalog limitations) are kept.
  const prev = await q1<{ warnings: string[] | null }>("select warnings from design_versions where id=$1", [versionId]);
  const kept = (prev?.warnings ?? []).filter((w) => !PLACEMENT_WARNING.test(w) && !RENDER_WARNING.test(w));
  await q("update design_versions set image_status='current', image_path=$2, image_meta=$3, warnings=$4::jsonb where id=$1", [versionId, path, JSON.stringify(meta), JSON.stringify([...kept, ...important])]);
  return meta;
}

/** Where an instance sits in the picture, in words (for the editing model's instruction). */
function whereInPhoto(rect: { x: number; y: number; w: number; h: number }, W: number, H: number, mount: string): string {
  const cx = (rect.x + rect.w / 2) / W;
  const side = cx < 0.36 ? "on the left" : cx > 0.64 ? "on the right" : "in the centre";
  if (mount === "wall") return `on the wall ${side}`;
  if (mount === "ceiling") return `hanging from the ceiling ${side}`;
  if (mount === "surface") return `on top of the table ${side}`;
  const depth = (rect.y + rect.h) / H > 0.85 ? "in the foreground" : (rect.y + rect.h) / H < 0.72 ? "towards the back" : "";
  return `${side}${depth ? ` ${depth}` : ""}`;
}

/**
 * AI photo render (default, lightweight). Steps, all without local AI models:
 *   1. one clean reference per product from the merchant's own photos (product-refs.ts: cached cut-out, plain
 *      background removal, or online isolation of staged photos — cached);
 *   2. the room measured with built-in heuristics (installed models are used only if the owner installed them);
 *   3. every unit of every product placed at its catalog size and drawn into the room photo (a guide, not the result);
 *   4. the guide (+ each product photo, when the service takes several images) sent to the online image-editing
 *      service, which redraws it as one realistic photograph.
 * Nothing is substituted when a step fails: the version shows the exact reason and what to do.
 */
async function renderAiPhoto(job: JobRow, versionId: string): Promise<Record<string, unknown>> {
  const version = await getVersion(versionId);
  if (!version) throw new Error("Version not found");
  const items = await getItems(versionId);
  const diag = newDiagnostics(job, versionId, "ai_photo", items.length);
  const outcomes = diag.products;
  const outcome = (it: ItemRow & { id: string }, o: Omit<ProductOutcome, "item_id" | "product_id" | "name" | "quantity" | "placed"> & { placed?: number; quantity?: number }) => {
    const i = outcomes.findIndex((x) => x.item_id === it.id);
    const row = { item_id: it.id, product_id: it.product_id ?? null, name: it.name_snapshot, quantity: it.quantity, placed: 0, ...o };
    if (i >= 0) outcomes[i] = row;
    else outcomes.push(row);
  };
  const started = Date.now();
  await q("update design_versions set image_status='generating' where id=$1", [versionId]);
  try {
    const image = version.source_image_id
      ? await q1<{ id: string; storage_path: string; width: number; height: number }>("select id, storage_path, width, height from room_images where id=$1", [version.source_image_id])
      : await latestRoomImage(version.room_id);
    if (!image) throw new RenderFailure("no_room_photo", "the design has no room photo", "input", "Upload a room photo, then render again.");
    if (!items.length) throw new RenderFailure("no_products", "no products are selected", "input", "Add products from the catalog, then render again.");
    diag.stage = "preflight";
    await syncOnlineConsent(job.owner_user_id); // again, right before the choice: another person's job may have run in between
    const editor = getPhotoEditProvider();
    const refEditor = getReferenceRenderProvider();
    if (!refEditor && !getImageProvider()?.info.isMock && !photosAllowed())
      throw new RenderFailure("online_ai_off", "the AI photo is made by a free online AI service, and you have not allowed that yet", "preflight", "Allow online AI, then create the photo.");
    const svc = describeServices();
    diag.renderer = { ok: !!(refEditor || editor), backend: refEditor ? "online multi-reference photo render" : "online image editing", detail: (refEditor ? svc.reference : svc.chain.join(" → ")) || null };
    const brief = (version.brief ?? {}) as { styles?: string[]; room_type?: string };
    const roomType = brief.room_type ?? "living_room";
    const size = renderSize(image.width, image.height);

    // 1. product references
    diag.stage = "product photos";
    await reportProgress(job.id, 76, "Preparing the real product photos");
    const inputs: PlanInput[] = [];
    const refs = new Map<string, ProductRef>();
    const cutouts = new Map<string, Buffer>();
    const photoUrls = new Map<string, string>(); // item id → authentic catalog photo (sent to the reference render)
    let lastServiceError: string | null = null;
    let done = 0;
    for (const it of items) {
      const sem = productSemantics({ name: it.name_snapshot, categoryRole: it.design_role ?? "decor", variantLabel: it.variant_label_snapshot });
      const fit = fitsRoom(sem, roomType);
      if (!sem.placeable || !fit.ok) {
        outcome(it, { status: "excluded", stage: "product type", reason: fit.reason ?? "not a placeable product" });
        continue;
      }
      const urls = [it.image_url_snapshot, ...(await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [it.product_id])).map((r) => r.url)].filter((u): u is string => !!u);
      if (!urls.length || !it.product_id) {
        outcome(it, { status: "excluded", stage: "product photo", reason: "the catalog has no photo for this product" });
        continue;
      }
      const av = assetVariant(sem, it.name_snapshot);
      let ref: ProductRef | null = null;
      try {
        // AI isolation of staged photos is off: in tests the editing model redrew a different product (Kanop coffee
        // table → a generic round table). Staged-photo products need the catalog reference pack instead.
        ref = await getProductRef({ productId: it.product_id, name: it.name_snapshot, role: sem.role, variantKey: av.variantKey, variantLabel: it.variant_label_snapshot, urls, isSet: av.isSet, isolate: process.env.AI_ISOLATE_PRODUCTS === "1" ? editor : null });
      } catch (e) {
        lastServiceError = (e as Error).message;
      }
      if (!ref && refEditor) {
        // Staged-scene photo: the multi-reference model takes the product from the photo itself (PoC: Kanop table).
        const prod0 = await q1<{ width_cm: number | null; height_cm: number | null; depth_cm: number | null }>("select width_cm::float, height_cm::float, depth_cm::float from products where id=$1", [it.product_id]);
        const dims0 = dimsFor(sem.role, it.variant_label_snapshot, prod0);
        const aspect = dims0.widthCm && dims0.heightCm ? dims0.heightCm / dims0.widthCm : 1;
        photoUrls.set(it.id, urls[0]!);
        inputs.push({ key: it.id, productId: it.product_id, name: it.name_snapshot, role: sem.role, quantity: it.quantity, dims: dims0,
          asset: { aspect, widthPx: 512, heightPx: Math.round(512 * aspect), classification: "isolated", status: "ready", confidence: 0.5 } });
        outcome(it, { status: "rendered", stage: "product photo" });
        done++;
        continue;
      }
      if (!ref) {
        outcome(it, { status: "excluded", stage: "product photo", reason: lastServiceError ? `its photos are staged scenes and the online isolation failed (${lastServiceError.slice(0, 140)})` : sem.piece === "set" ? "sold as a whole set: its pieces cannot be placed one by one yet" : "no clean cut-out of this product yet (its photos are staged room scenes and it is not in the catalog reference pack)" });
        continue;
      }
      const prod = await q1<{ width_cm: number | null; height_cm: number | null; depth_cm: number | null }>("select width_cm::float, height_cm::float, depth_cm::float from products where id=$1", [it.product_id]);
      const dims = dimsFor(sem.role, it.variant_label_snapshot, prod);
      const prep = await prepareCutout(sem.role, ref.png);
      refs.set(it.id, ref);
      cutouts.set(it.id, prep.png);
      photoUrls.set(it.id, urls[0]!);
      inputs.push({ key: it.id, productId: it.product_id, name: it.name_snapshot, role: sem.role, quantity: it.quantity * sem.pieces, dims,
        asset: { aspect: prep.height / prep.width, widthPx: prep.width, heightPx: prep.height, classification: "isolated", status: "ready", confidence: ref.method === "ai_isolated" ? 0.6 : 0.9 } });
      outcome(it, { quantity: it.quantity * sem.pieces, status: ref.method === "ai_isolated" ? "approximate" : "rendered", stage: "product photo", reason: ref.method === "ai_isolated" ? ref.note : undefined });
      done++;
      await reportProgress(job.id, 76 + Math.round((done / items.length) * 6), `Preparing the real product photos (${done}/${items.length})`);
    }
    diag.with_photo = inputs.length;
    if (!inputs.length) {
      throw new RenderFailure(lastServiceError ? "ai_service_unavailable" : "no_product_photos", `none of the ${items.length} selected products could be prepared${lastServiceError ? ` — the online image service failed: ${lastServiceError.slice(0, 200)}` : ""}`, "product photos",
        lastServiceError ? "Try again later." : "Replace these products with other catalog products, then render again.", outcomes);
    }

    // 2–3. room measurement (heuristics unless the optional models are installed) and real-size placement → guide
    diag.stage = "placement";
    await reportProgress(job.id, 84, "Placing every product at its real size");
    const room = await sharp(await getFile(image.storage_path)).rotate().jpeg().toBuffer();
    const geometry = applyMeasurements(await analyzeRoomGeometry(room, size, { detectObjects: false }), await measurementsOf(version.room_id));
    // An edited design whose earlier version has a checked picture: unchanged pieces keep their exact place and pixels.
    const edit = refEditor ? await editOfPicture(version, image.id, geometry, inputs, items) : null;
    const variant = Math.floor(Math.random() * 2); // "Try another look": the arrangement may be mirrored
    const moves = ((version.plan ?? {}) as Partial<PersistedPlan>).moves ?? [];
    const places = new Map(inputs.flatMap((i): [string, Place][] => {
      const m = moves.find((x) => x.product_id === i.productId);
      return m ? [[i.key, { to: m.to, nearKey: inputs.find((x) => x.productId === m.near_product_id)?.key, from: edit?.from.get(i.key) }]] : [];
    }));
    const plan = planPlacement(geometry, inputs, { variant, pinned: edit?.pinned, prefer: edit?.prefer, places });
    for (const pi of plan.items) {
      const it = items.find((x) => x.id === pi.key)!;
      const o = outcomes.find((x) => x.item_id === pi.key);
      if (!o) continue;
      o.placed = pi.quantityPlaced;
      if (!pi.quantityPlaced) Object.assign(o, { status: "excluded", stage: "placement", reason: "no free place in the room for it at its real size" });
      else if (pi.quantityPlaced < pi.quantityRequested) o.reason = `${pi.quantityPlaced} of ${pi.quantityRequested} placed — no free space for more at the real size`;
    }
    const guide = await renderPlan(room, geometry, plan, cutouts, {});
    if (!guide.drawn && !refEditor) throw new RenderFailure("empty_scene", "no product could be placed in the room at its real size", "placement", "Choose fewer or smaller products, or a photo that shows more free floor, then render again.", outcomes);
    diag.rendered_instances = guide.drawn;

    // 4. Fidelity first: the result is ALWAYS the exact placement image (the user's own photo, the merchant's real
    //    product pixels at catalog size and quantity, local contact shadows, colours matched to the room light). An
    //    online "light pass" may add realistic shadows/bounce light, but only in a narrow band around each product and
    //    only if it kept the products and the room in place (mergeLightPass). In the first real test a free editing
    //    model redrew the products, removed the door and added a sofa set — such output is never shown.
    diag.stage = "lighting";
    if (!refEditor) await reportProgress(job.id, 88, editor ? "Adding realistic light and shadows (online AI)" : "Finishing the picture");
    const placedItems = plan.items.filter((p) => p.quantityPlaced > 0);
    const attrs = await q<{ id: string; materials: string[]; colors: string[] }>("select id, materials, colors from products where id = any($1::uuid[])", [placedItems.map((p) => p.productId)]);
    const lines = placedItems.map((p) => {
      const a = attrs.find((x) => x.id === p.productId);
      const look = [...(a?.colors ?? []), ...(a?.materials ?? [])].slice(0, 4).join(", ");
      const where = whereInPhoto(p.instances[0]!.rect, geometry.W, geometry.H, p.instances[0]!.mount);
      return `${p.quantityPlaced > 1 ? `${p.quantityPlaced} × ` : ""}${p.name}${look ? ` (${look})` : ""} ${where}`;
    });
    const prompt =
      `Add only realistic soft contact shadows and natural light to the objects already in this photo of a ${roomType.replace(/_/g, " ")}. ` +
      `The objects are: ${lines.join("; ")}. Do not change any object's design, shape, size, colour or position. ` +
      `Keep everything else in the image exactly the same: the same empty floor, walls, windows, doors, ceiling and camera framing. ` +
      `Do not add any furniture, sofa, table, chair, rug, plant, cushion, artwork or decoration, and do not remove anything.`;
    let finalImage = guide.image;
    // 4a. The plan is drawn into the room photo (guide) and the image model turns the drawn products into real objects
    //     (guided-render.ts). The result is checked against the plan and corrected at most AI_MAX_GENERATIONS − 1 times.
    let reference: { status: "applied" | "off"; reason: string; provider?: string; model?: string; ms?: number; generations?: number; attempts?: GuidedResult["attempts"] } = { status: "off", reason: "online AI is off" };
    let verification: GuidedResult["verification"] = null;
    if (refEditor && placedItems.length) {
      const t0 = Date.now();
      const layerOf = new Map(guide.instances.map((i) => [`${i.key}#${i.index}`, i.layer]));
      const vi: (VerifyInstance & { z: number })[] = placedItems.flatMap((p) => p.instances.map((inst) => ({
        key: p.key, index: inst.index, name: p.name, role: p.role, rect: inst.rect, layer: layerOf.get(`${p.key}#${inst.index}`) ?? null, z: inst.mount === "wall" ? 1e6 : inst.Z })));
      vi.sort((x, y) => y.z - x.z);
      const products: GuidedProduct[] = await Promise.all([...placedItems].sort((x, y) => photoPriority(x.role) - photoPriority(y.role)).map(async (p) => {
        const ref = refs.get(p.key);
        const d = inputs.find((x) => x.key === p.key)!.dims;
        const reference = ref ? await refOnWhite(ref) : await sharp(await fetchReferencePhoto(photoUrls.get(p.key)!)).rotate().resize(512, 512, { fit: "inside" }).flatten({ background: "#fff" }).jpeg({ quality: 92 }).toBuffer();
        return { key: p.key, name: p.name, role: p.role, quantity: p.quantityPlaced, reference, drawn: cutouts.has(p.key), colour: cutouts.has(p.key) ? await colourWord(cutouts.get(p.key)!) : null, size: [d.widthCm && `${Math.round(d.widthCm)} cm wide`, d.heightCm && `${Math.round(d.heightCm)} cm tall`].filter(Boolean).join(", ") };
      }));
      let r: GuidedResult;
      let pct = 86;
      try {
        r = await guidedRender(refEditor, { room, guide: guide.image, instances: vi, products, width: size.width, height: size.height, seed: Math.floor(Math.random() * 1_000_000), maxGenerations: env().AI_MAX_GENERATIONS, start: edit ? { image: edit.image, gone: edit.gone, fresh: new Set(vi.map((i) => `${i.key}#${i.index}`).filter((id) => !edit.kept.has(id))) } : undefined, onProgress: (m) => reportProgress(job.id, (pct = Math.min(97, pct + 2)), m) });
      } catch (e) {
        const msg = (e as Error).message;
        if (diag.renderer) diag.renderer.reason = msg.slice(0, 300);
        const limit = /quota|limit|429|402/i.test(msg);
        throw new RenderFailure("ai_service_unavailable", `the AI photo could not be made: ${limit ? "the free AI photo service has reached today's usage limit" : "the AI photo service did not answer"}`, "AI photo",
          limit ? "Try again later (the free quota refills within a day)." : "Press “Try again”.", outcomes);
      }
      finalImage = r.image;
      verification = r.verification;
      reference = { status: "applied", reason: "rendered from the layout plan and the authentic product photos", provider: r.provider, model: r.model, ms: Date.now() - t0, generations: r.generations, attempts: r.attempts };
      applyVerification(outcomes, verification);
      const problem = verification && unacceptable(verification);
      if (problem) throw new RenderFailure("not_verified", problem, "checking the picture", "Press “Try again” for a new picture, or choose fewer products.", outcomes);
    }
    let light: { status: "applied" | "rejected" | "unavailable" | "off"; reason: string; provider?: string; model?: string; drift?: number; room_change?: number; ms?: number } =
      { status: "off", reason: "online AI is off — the picture uses local shading only" };
    if (editor && reference.status !== "applied") {
      const t0 = Date.now();
      try {
        const refImgs = await Promise.all(placedItems.slice(0, 6).map(async (p) => `data:image/jpeg;base64,${(await refOnWhite(refs.get(p.key)!)).toString("base64")}`));
        const result = await editor.render({ mode: "design", prompt, roomImageDataUri: `data:image/jpeg;base64,${guide.image.toString("base64")}`, referenceImages: refImgs, ...size, seed: version.version_number });
        const m = await mergeLightPass(result.bytes, guide.image, guide.productLayer, size);
        finalImage = m.image;
        light = { status: m.accepted ? "applied" : "rejected", reason: m.reason, provider: result.provider, model: result.model, drift: Math.round(m.drift), room_change: Math.round(m.roomChange), ms: Date.now() - t0 };
      } catch (e) {
        const msg = (e as Error).message;
        light = { status: "unavailable", reason: /quota|limit|429|402/i.test(msg) ? "the free online lighting service is at its usage limit right now" : "the online lighting service did not answer", ms: Date.now() - t0 };
        if (diag.renderer) diag.renderer.reason = msg.slice(0, 300);
      }
    }
    diag.stage = "saving";
    let path: string;
    try {
      path = await putFile("renders", finalImage, "jpg");
      if (!(await sharp(await getFile(path)).metadata()).width) throw new Error("saved file is not a readable image");
    } catch (e) {
      throw new RenderFailure("persist_failed", `the picture was made but could not be saved (${(e as Error).message.slice(0, 160)})`, "saving", "Check free disk space, then render again.", outcomes);
    }
    const guidePath = await putFile("renders", guide.image, "jpg").catch(() => null);
    const warnings = plan.warnings.filter((w) => w.startsWith("Placement: ")); // a wish that could not be met
    if (reference.status !== "applied" && light.status !== "applied") warnings.push(`AI photo: ${light.reason}. The products and your room are shown exactly; shadows are approximate.`);
    for (const o of outcomes) {
      if (o.status === "excluded") warnings.push(`${o.name} — not placed in the picture: ${o.reason}.`);
      else if (o.status === "approximate") warnings.push(`${o.name}: ${o.reason}.`);
      else if (o.status === "missing" || o.status === "wrong") warnings.push(`AI photo: ${o.name} — ${o.reason}.`);
    }
    const meta = {
      ...(reference.status === "applied"
        ? { provider: reference.provider, model: reference.model, fidelity: "reference_edit", exact_products: false }
        : { provider: light.status === "applied" ? light.provider : "local", model: light.status === "applied" ? light.model : "exact placement", fidelity: "exact_composite", exact_products: true }),
      render_quality: "ai_photo", reference_render: reference, light_pass: light, verification,
      products_placed: verification ? verification.correct : guide.drawn, products_missing: outcomes.filter((o) => o.status === "missing" || o.status === "excluded").map((o) => o.name), ms: Date.now() - started, guide_path: guidePath,
      product_refs: [...refs.entries()].map(([k, r]) => ({ item_id: k, method: r.method, source: r.sourceUrl, note: r.note })),
      geometry: { method: geometry.method, confidence: geometry.confidence, floor_y: geometry.floorY },
      room_sizes: roomSizes(geometry),
      fit: fitAdvice(roomSizes(geometry), inputs.map((i) => ({ name: i.name, role: i.role, quantity: i.quantity, w: i.dims.widthCm, d: i.dims.depthCm, h: i.dims.heightCm }))),
      layout: { room_image_id: image.id, camera: cameraOf(geometry), items: plan.items.map((p) => ({ key: p.key, product_id: p.productId, variant_id: items.find((x) => x.id === p.key)?.variant_id ?? null, role: p.role, moved_at: moves.find((m) => m.product_id === p.productId)?.at ?? null, instances: p.instances })) } satisfies SavedLayout,
      edited_from: edit ? { version: edit.versionNumber, changed: edit.changed, removed: edit.removed } : null,
      placement: plan.items.map((p) => ({ name: p.name, role: p.role, rects: p.instances.map((i) => ({ ...i.rect, mount: i.mount, penalty: Math.round(i.penalty ?? 0) })) })),
      partial: outcomes.some((o) => ["excluded", "missing", "wrong"].includes(o.status) || o.placed < o.quantity),
      render_products: outcomes,
      render_diagnostics: publicDiag(Object.assign(diag, { stage: "done", rejected: outcomes.filter((o) => o.status === "excluded").length })),
    };
    const prev = await q1<{ warnings: string[] | null }>("select warnings from design_versions where id=$1", [versionId]);
    const kept = (prev?.warnings ?? []).filter((w) => !PLACEMENT_WARNING.test(w) && !RENDER_WARNING.test(w));
    await q("update design_versions set image_status='current', image_path=$2, image_meta=$3, warnings=$4::jsonb where id=$1", [versionId, path, JSON.stringify(meta), JSON.stringify([...kept, ...warnings])]);
    return meta;
  } catch (e) {
    // "Try another look" on a version that already has a good picture: a failed attempt never replaces it.
    const old = version.image_meta as { render_quality?: string; reference_render?: { status?: string } } | null;
    if (version.image_status === "current" && version.image_path && old?.render_quality === "ai_photo" && old.reference_render?.status === "applied") {
      const reason = e instanceof RenderFailure ? e.message : `unexpected error: ${((e as Error)?.message ?? String(e)).slice(0, 200)}`;
      await q(`update design_versions set image_status='current', image_path=$2, image_meta = ${META_OBJ} || $3::jsonb where id=$1`, [versionId, version.image_path, JSON.stringify({ last_attempt: { ok: false, kind: e instanceof RenderFailure ? e.kind : "render_failed", reason, action: e instanceof RenderFailure ? e.action : "Try again.", at: new Date().toISOString() } })]);
      return { image: "kept_previous", reason, render3d: false, refund: true };
    }
    return saveRenderFailure(versionId, diag, e);
  }
}

/** Optional measurements the client typed in (cm). */
const measurementsOf = async (roomId: string) => (await q1<{ m: { wall_width_cm?: number | null; ceiling_height_cm?: number | null; source?: "confirmed" | "device" } | null }>("select preferences->'measurements' as m from rooms where id=$1", [roomId]))?.m;

/** Where every piece stands in a picture, kept with the picture so that an edit can leave the rest alone. */
export type SavedLayout = { room_image_id: string; camera: string; items: { key: string; product_id: string; variant_id: string | null; role: string; /** the client's wish this position already follows */ moved_at?: number | null; instances: Instance[] }[] };
const cameraOf = (g: RoomGeometry) => [g.W, g.H, Math.round(g.floorY), Math.round(g.horizonY), Math.round(g.cameraHeightCm)].join("/");

/**
 * What an edit has to change in the last checked picture of this design (null = make the whole picture: first render,
 * "Try another look", another room photo, or more than half of the design changed).
 */
export function editPlan(layout: SavedLayout, inputs: { key: string; productId: string; role: string; quantity: number; variantId: string | null; movedAt?: number | null }[]) {
  const from = new Map<string, { X: number; Z: number }[]>();
  const pinned = new Map<string, Instance[]>(), prefer = new Map<string, { X: number; Z: number }[]>(), keyOf = new Map<string, string>(), left = new Map(layout.items.map((i) => [i.key, [...i.instances]]));
  for (const n of inputs) {
    const old = layout.items.find((i) => i.product_id === n.productId && i.variant_id === n.variantId && !keyOf.has(i.key));
    if (!old) continue;
    keyOf.set(old.key, n.key);
    // A new wish for this product: all its pieces leave their place and get a new one.
    const stay = (n.movedAt ?? null) === (old.moved_at ?? null) ? n.quantity : 0;
    if (!stay) from.set(n.key, old.instances.map((i) => ({ X: i.X, Z: i.Z })));
    pinned.set(n.key, old.instances.slice(0, stay));
    left.set(old.key, old.instances.slice(stay));
  }
  // A piece on a table stays only if its table stays; table keys differ between versions.
  for (const [key, list] of pinned) {
    const ok = list.flatMap((i) => {
      if (!i.supportKey) return [i];
      const table = layout.items.find((t) => t.instances.some((x) => t.key + x.index === i.supportKey)), now = table && keyOf.get(table.key);
      const index = table && i.supportKey.slice(table.key.length);
      return now && pinned.get(now)?.some((x) => String(x.index) === index) ? [{ ...i, supportKey: now + index }] : [];
    });
    if (ok.length < list.length) { const old = [...keyOf].find(([, n]) => n === key)![0]; left.get(old)!.push(...list.filter((i) => !ok.some((x) => x.index === i.index))); }
    pinned.set(key, ok);
  }
  const removed = layout.items.flatMap((i) => (left.get(i.key) ?? []).map((inst) => ({ item: i, inst })));
  // A replacement stands where the old piece of the same kind stood.
  for (const n of inputs) if (!pinned.get(n.key)?.length && !from.has(n.key)) prefer.set(n.key, removed.filter((r) => r.item.role === n.role && r.inst.mount !== "surface").map((r) => ({ X: r.inst.X, Z: r.inst.Z })));
  const kept = [...pinned.values()].reduce((s, l) => s + l.length, 0), wanted = inputs.reduce((s, n) => s + n.quantity, 0);
  return { pinned, prefer, from, removed, kept, fresh: wanted - kept };
}

async function editOfPicture(version: VersionRow, roomImageId: string, g: RoomGeometry, inputs: PlanInput[], items: (ItemRow & { id: string })[]) {
  if (version.image_status === "current") return null; // "Try another look"
  const moves = ((version.plan ?? {}) as Partial<PersistedPlan>).moves ?? [];
  let from: VersionRow | null = version;
  for (let i = 0; i < 12 && from?.parent_id; i++) {
    from = await getVersion(from.parent_id);
    const meta = from?.image_meta as { layout?: SavedLayout; verification?: { available?: boolean; instances?: { key: string; index: number; drawn: Rect | null }[] } } | null;
    if (!from || from.image_status !== "current" || !from.image_path) continue;
    if (!meta?.layout || !meta.verification?.available || meta.layout.room_image_id !== roomImageId || meta.layout.camera !== cameraOf(g)) return null;
    const p = editPlan(meta.layout, inputs.map((i) => ({ key: i.key, productId: i.productId, role: i.role, quantity: i.quantity, variantId: items.find((x) => x.id === i.key)?.variant_id ?? null, movedAt: moves.find((m) => m.product_id === i.productId)?.at ?? null })));
    if (!p.kept || p.kept < p.fresh || p.kept < p.removed.length) return null;
    const drawn = (key: string, index: number) => meta.verification!.instances?.find((x) => x.key === key && x.index === index)?.drawn ?? null;
    const image = await getFile(from.image_path).catch(() => null);
    if (!image) return null;
    const name = (id: string) => inputs.find((i) => i.key === id)?.name ?? "";
    return {
      image, pinned: p.pinned, prefer: p.prefer, from: p.from, versionNumber: from.version_number,
      kept: new Set([...p.pinned].flatMap(([key, l]) => l.map((_, i) => `${key}#${i}`))),
      gone: p.removed.map(({ item, inst }) => ({ rect: union(inst.rect, drawn(item.key, inst.index)), floor: inst.mount === "floor" })),
      changed: inputs.filter((i) => (p.pinned.get(i.key)?.length ?? 0) < i.quantity).map((i) => name(i.key)), removed: p.removed.length,
    };
  }
  return null;
}
const union = (a: Rect, b: Rect | null): Rect => { if (!b) return a; const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };

/** Turns the per-instance verdicts into one state per selected product. */
export function applyVerification(outcomes: ProductOutcome[], v: GuidedResult["verification"]) {
  for (const o of outcomes) {
    if (o.status === "excluded" || !o.placed) continue;
    if (!v) { Object.assign(o, { status: "unchecked", stage: "checking the picture", reason: "this picture was not checked automatically" }); continue; }
    const own = v.instances.filter((i) => i.key === o.item_id);
    const bad = own.filter((i) => i.verdict === "missing"), wrong = own.filter((i) => i.verdict === "wrong_product" || i.verdict === "wrong_size"), unsure = own.filter((i) => i.verdict === "uncertain");
    o.placed = own.length - bad.length - wrong.length;
    if (bad.length) Object.assign(o, { status: "missing", stage: "checking the picture", reason: own.length > 1 ? `${bad.length} of ${own.length} missing in the AI picture` : "missing in the AI picture" });
    else if (wrong.length) Object.assign(o, { status: "wrong", stage: "checking the picture", reason: wrong[0]!.note });
    else if (unsure.length) Object.assign(o, { status: "unchecked", stage: "checking the picture", reason: unsure[0]!.note });
  }
}

/** Why a checked picture must not be shown as a result; null = it may be shown (with the state of every product). */
export function unacceptable(v: NonNullable<GuidedResult["verification"]>): string | null {
  if (!v.room.kept) return "the AI changed your room, so its picture was not used";
  if (v.extras.length) return "the AI added something that is not in your list, so its picture was not used";
  const usable = v.instances.filter((i) => ["ok", "uncertain", "wrong_size"].includes(i.verdict)).length;
  if (usable * 2 < v.requested) return `only ${usable} of ${v.requested} products came out right, so the picture was not used`;
  return null;
}

/** Warnings written by a product render (placement validation) — replaced, not appended, on each re-render. */
const PLACEMENT_WARNING = /only \d+ of|ambiguous|no dimensions|overlaps|very small|very large|check its catalog size/;
const RENDER_WARNING = /^(AI photo:|Placement: |The AI changed some products|The AI changed your room|No clean product photo to place|Not shown in 3-D|Approximate 3-D|2D Preview|No render:|Layout from the 3-D editor|Real-product render failed|Product photo needs review|Basic preview|The AI light-blending|Real-product render unavailable|Visualization failed|.+ — not placed in the picture\.$|\d+ piece\(s\) changed too much|.+ placed, \d+ clearly recognisable|The refinement may have added|Light edges remain)/;
