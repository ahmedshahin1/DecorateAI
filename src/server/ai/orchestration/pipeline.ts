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
import { productAlignmentError, reapplyProducts } from "../compose";
import { planPlacement, validatePlan, type PlanInput } from "../placement";
import { prepareCutout, renderPlan } from "../plan-render";
import { dimsFor, getProductAsset } from "../product-assets";
import { analyzeRoom as analyzeRoomGeometry } from "../room-geometry";
import { releaseModel } from "../vision-models";
import { engineStatus } from "../local-engine";
import { renderScene } from "../scene-render";
import { engine3dStatus, getProductMesh, RENDERABLE } from "../mesh-assets";
import { aabb, buildScene, renderRoom3d, type SceneInstance, type SceneMesh } from "@/server/render3d/room-scene";
import { assetVariant, fitsRoom, productSemantics } from "@/server/catalog/product-semantics";
import { env } from "@/config/env";
import { parseMajorToMinor } from "@/lib/currency";
import { getFile, putFile } from "@/lib/storage";
import { q, q1 } from "@/server/db";
import { QUALITY, qualityPreset } from "@/server/services/app-settings";
import { retrieveCandidates, type Candidate } from "@/server/services/catalog";
import { addMessage } from "@/server/services/conversations";
import { createVersion, getItems, getVersion, selectionToItem, type ItemRow } from "@/server/services/designs";
import { reportProgress, type JobRow } from "@/server/jobs/queue";
import { getImageProvider, getTextProvider, syncOnlineConsent } from "../registry";
import { DEFAULT_ROLES, rulesBrief } from "../rules";
import { DesignBriefSchema, RoomAnalysisSchema, type DesignBrief, type RoomAnalysis } from "../schemas";
import { enforceBudget, planDeterministic, planWithLLM, type PlanResult } from "./planner";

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

async function analyzeRoom(room: RoomCtx, image: { id: string; storage_path: string } | null): Promise<RoomAnalysis | null> {
  await syncOnlineConsent();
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

async function extractBrief(prompt: string, room: RoomCtx, analysis: RoomAnalysis | null): Promise<{ brief: DesignBrief; source: string }> {
  const rules = rulesBrief(prompt, { room_type: analysis?.room_type && analysis.room_type !== "other" ? analysis.room_type : room.room_type });
  const prefs = room.preferences as Partial<DesignBrief>;
  let brief = rules;
  let source = "rules";
  await syncOnlineConsent();
  const llm = getTextProvider();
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
    } catch {
      /* fall back to rules */
    }
  }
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
    const analysis = await analyzeRoom(room, image);

    await reportProgress(job.id, 30, "Understanding your brief");
    const { brief, source: briefSource } = await extractBrief(payload.prompt, room, analysis);
    const budgetMinor = brief.budget_max !== null ? parseMajorToMinor(String(brief.budget_max), room.currency) : room.budget_minor;
    await q(
      `update rooms set budget_minor = $2, room_type = $3,
         preferences = preferences || jsonb_build_object('styles', $4::jsonb, 'colors', $5::jsonb, 'materials', $6::jsonb) where id = $1`,
      [room.id, budgetMinor, brief.room_type, JSON.stringify(brief.styles), JSON.stringify(brief.colors), JSON.stringify(brief.materials)],
    );

    await reportProgress(job.id, 45, "Finding real products");
    // Named items come first; the room's default roles complete the design unless the user asked for "only" those.
    const onlyNamed = /\bonly\b|فقط|بس\b/i.test(payload.prompt) && brief.include_roles.length > 0;
    const defaults = DEFAULT_ROLES[brief.room_type] ?? DEFAULT_ROLES.other!;
    const roles = [...new Set([...brief.include_roles, ...(onlyNamed ? [] : defaults)])].filter((r) => !brief.exclude_roles.includes(r)).slice(0, 8);
    const candidates = await retrieveCandidates({
      roles,
      terms: [...brief.styles, ...brief.colors, ...brief.materials],
      currency: room.currency,
      market: room.market_code,
      maxUnitPriceMinor: budgetMinor,
      limitPerRole: 6,
      indoor: brief.room_type !== "outdoor",
    });
    const byRole = new Map<string, Candidate[]>();
    for (const c of candidates) byRole.set(c.role ?? "", [...(byRole.get(c.role ?? "") ?? []), c]);

    await reportProgress(job.id, 60, "Planning the design");
    let plan: PlanResult;
    await syncOnlineConsent();
  const llm = getTextProvider();
    if (llm && candidates.length) {
      try {
        plan = await planWithLLM(llm, brief, analysis, candidates, budgetMinor, room.currency);
        if (!plan.selections.length) throw new Error("empty plan");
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
      imageStatus: getImageProvider() ? "generating" : "none",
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

/** A requested 3-D render could not be produced. Never replaced by a 2-D picture (that is a separate, explicit mode). */
export class Render3dUnavailable extends Error {}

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

export async function renderVersion(job: JobRow, versionId: string, style: RenderStyle = "products", mode: "3d" | "2d_preview" = "3d"): Promise<Record<string, unknown>> {
  await syncOnlineConsent();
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
  // Default: the merchant's REAL product photos placed into the room photo (see compose.ts).
  if (style === "products" && image && items.length && !provider.info.isMock) {
    let unavailable: string | null = null;
    const done = await renderWithRealProducts(job, versionId, version.version_number, items, image.storage_path, size, provider, { roomType: brief.room_type ?? "living_room", style: (brief.styles ?? []).join(", ") || "modern", mode }).catch(async (e) => {
      if (e instanceof Render3dUnavailable) {
        unavailable = e.message;
        return null;
      }
      await q("update design_versions set warnings = warnings || $2::jsonb where id=$1", [versionId, JSON.stringify([`Real-product render failed (${(e as Error).message.slice(0, 120)}).`])]);
      return null;
    });
    if (unavailable) {
      // The design (products, quantities, prices) is kept; only the picture is missing, with the exact reason.
      const prev = await q1<{ warnings: string[] | null }>("select warnings from design_versions where id=$1", [versionId]);
      const kept = (prev?.warnings ?? []).filter((w) => !RENDER_WARNING.test(w));
      const msg = `No render: 3-D render not available — ${unavailable}. No 2-D picture was substituted. Open Settings → Local AI engine to start or repair it, then press Render again (or choose “2D Preview” explicitly).`;
      await q("update design_versions set image_status='failed', image_meta = coalesce(image_meta,'{}'::jsonb) || $3::jsonb, warnings=$2::jsonb where id=$1", [versionId, JSON.stringify([...kept, msg]), JSON.stringify({ render_error: { kind: "3d_unavailable", reason: unavailable, at: new Date().toISOString() } })]);
      return { image: "not_rendered", reason: unavailable, render3d: false, refund: true };
    }
    if (done) return done;
  }
  // Catalog-only rule: a real render may show the merchant's catalog products and nothing else. The former
  // "AI concept" (a generator inventing furniture from a text prompt) is disabled — no fallback to it.
  if (!provider.info.isMock) {
    const why = !image ? "no room photo" : !items.length ? "no products selected" : "the real-product render did not complete";
    await q("update design_versions set image_status='failed', warnings = warnings || $2::jsonb where id=$1", [versionId, JSON.stringify([`No render: ${why}. Only catalog products are ever shown — no AI-generated furniture.`])]);
    return { image: "not_rendered", reason: why };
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
 * Real-product render (placement pipeline, see docs/AI_PIPELINE.md "Product placement"):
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
  ctx: { roomType: string; style: string; mode?: "3d" | "2d_preview" } = { roomType: "living_room", style: "modern" },
): Promise<Record<string, unknown> | null> {
  const want3d = ctx.mode !== "2d_preview";
  const started = Date.now();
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
      continue;
    }
    const role = sem.role;
    const imgs = [it.image_url_snapshot, ...(await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [it.product_id])).map((r) => r.url)].filter((u): u is string => !!u);
    const prod = it.product_id ? await q1<{ width_cm: number | null; height_cm: number | null; depth_cm: number | null; materials: string[] }>("select width_cm::float, height_cm::float, depth_cm::float, materials from products where id=$1", [it.product_id]) : null;
    const dims = dimsFor(role, it.variant_label_snapshot, prod);
    let png: Buffer | null = null;
    let asset: PlanInput["asset"] = null;
    if (it.product_id) {
      const av = assetVariant(sem, it.name_snapshot);
      const res = await getProductAsset({ productId: it.product_id, role, name: it.name_snapshot, urls: imgs, dims, ...av }).catch(() => null);
      if (res && !res.best && res.all.some((a) => a.qualityStatus === "needs_review")) {
        // Every photo failed the quality gate: never fall back to a whole-photo cut-out (it would be broken too).
        review.push(it.name_snapshot);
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
      continue;
    }
    const prep = await prepareCutout(role, png);
    cutouts.set(it.id, prep.png);
    inputs.push({ key: it.id, productId: it.product_id ?? it.id, name: it.name_snapshot, role, quantity: it.quantity, dims, asset: { ...asset, aspect: prep.height / prep.width, widthPx: prep.width, heightPx: prep.height } });
    done++;
    await reportProgress(job.id, 76 + Math.round((done / items.length) * 8), `Preparing the real product photos (${done}/${items.length})`);
  }
  if (!inputs.length) return null;
  await reportProgress(job.id, 86, "Measuring your room (floor, walls, doors, windows)");
  const room = await sharp(await getFile(roomPath)).rotate().jpeg().toBuffer();
  // Free each photo model as soon as its step is done: detector + segmenter + depth held together peaked at
  // ~7 GB in the worker (the desktop app's main process). Reloading costs seconds; running out of memory costs the job.
  await releaseModel("sam");
  const geometry = await analyzeRoomGeometry(room, size);
  await releaseModel("depth");
  await releaseModel("detector");
  await reportProgress(job.id, 88, "Placing every product at its real size");
  let plan = planPlacement(geometry, inputs);

  // ---- 3-D render (default when available): every catalog product as a reconstructed, validated mesh ----
  let r3d: { image: Buffer; instances: SceneInstance[]; collisions: unknown[]; light: unknown; ms: number; excluded: string[]; meshes: Record<string, unknown> } | null = null;
  const tried: string[] = [];
  const approx: string[] = [];
  let editorNote: string | null = null;
  const st3d = !want3d ? { ok: false, reason: "2D Preview chosen" } : env().RENDER_3D === "off" ? { ok: false, reason: "disabled (RENDER_3D=off)" } : await engine3dStatus();
  if (want3d && !st3d.ok) throw new Render3dUnavailable(st3d.reason ?? "local AI engine not running");
  if (st3d.ok) {
    let last: [number, string] = [89, "Building 3-D models of the products"];
    const beat = setInterval(() => void reportProgress(job.id, last[0], last[1]).catch(() => {}), 60_000);
    try {
      const meshes = new Map<string, SceneMesh>();
      const excluded: string[] = [];
      const meshInfo: Record<string, unknown> = {};
      for (const [k, inp] of inputs.entries()) {
        const src = meshSrc.get(inp.key);
        last = [89 + Math.round((k / inputs.length) * 6), `Building 3-D models of the products (${k + 1}/${inputs.length})`];
        await reportProgress(job.id, last[0], last[1]);
        if (!src) {
          excluded.push(`${inp.name}: no validated product photo for a 3-D model`);
          continue;
        }
        const { mesh, glb } = await getProductMesh({
          productId: inp.productId, variantKey: src.variantKey, variantLabel: src.variantLabel, siblingLabels: src.siblingLabels, urls: src.urls, name: inp.name, role: inp.role,
          dims: inp.dims, refPng: src.ref, isolatedPng: src.isolated, sourceUrl: src.sourceUrl, materials: src.materials,
        });
        if (mesh?.reviewDecision === "rejected") {
          excluded.push(`${inp.name}: 3-D model was rejected on the 3-D Assets page — rebuild it there to use it`);
          continue;
        }
        if (!mesh || !glb || !RENDERABLE.has(mesh.status) || !mesh.stats) {
          // Never render a damaged reconstruction: the piece is left out and reported, after the bounded retries.
          excluded.push(`${inp.name}: 3-D model needs review after ${mesh?.attempts?.length ?? 0} reconstruction attempt(s) (${mesh?.quality?.reasons.slice(0, 3).join("; ") || "reconstruction failed"})`);
          continue;
        }
        if (mesh.status === "approximate") approx.push(`${inp.name}: 3-D model is approximate — ${mesh.quality?.estimated ?? "part of the shape is inferred"}`);
        const s = mesh.stats.size_cm;
        meshes.set(inp.key, { glb, meshRef: mesh.meshPath!, sizeCm: { w: s.w, h: s.h, d: s.d }, confidence: mesh.confidence, variantId: items.find((x) => x.id === inp.key)?.variant_id ?? null, roughness: mesh.stats.material?.roughness, metalness: mesh.stats.material?.metalness });
        meshInfo[inp.key] = {
          path: mesh.meshPath, views: mesh.viewsPath, vertices: mesh.stats.vertices, faces: mesh.stats.faces, size_cm: s, method: mesh.method, confidence: mesh.confidence,
          status: mesh.status, strategy: mesh.strategy, shapeClass: mesh.shapeClass, dimensionErrors: mesh.stats.dimension_errors, assumed: mesh.stats.assumed, attempts: mesh.attempts?.length ?? 0,
        };
      }
      if (meshes.size) {
        last = [96, "Rendering the room in 3-D (camera, light, shadows)"];
        await reportProgress(job.id, last[0], last[1]);
        const plan3d = planPlacement(geometry, inputs.filter((i) => meshes.has(i.key)));
        const edits = (await q1<{ scene_edits: SceneEdits | null }>("select scene_edits from design_versions where id=$1", [versionId]))?.scene_edits ?? null;
        const inst = applySceneEdits(buildScene(geometry, plan3d, meshes, { seed: versionNumber }), edits);
        if (edits?.instances?.length) editorNote = `Layout from the 3-D editor: ${edits.instances.length} piece${edits.instances.length === 1 ? "" : "s"} placed by you.`;
        const r = await renderRoom3d(room, geometry, inst, meshes, { shadowMap: QUALITY[await qualityPreset()].shadowMap });
        plan = plan3d;
        r3d = { ...r, excluded, meshes: meshInfo };
      } else tried.push("3-D: no product had a validated 3-D model");
    } catch (e) {
      tried.push(`3-D render: ${(e as Error).message.slice(0, 200)}`);
    } finally {
      clearInterval(beat);
    }
  } else tried.push(`3-D render unavailable: ${st3d.reason}`);
  if (want3d && !r3d) throw new Render3dUnavailable(tried.filter((t) => t.startsWith("3-D")).join("; ").slice(0, 300) || "the 3-D render did not complete");

  // 2-D preview path (fallback; labelled "2D Preview" in the app). Refined scene render needs the local engine.
  const engine = r3d ? { ok: false, device: null, reason: "3-D render used" } : await engineStatus();
  const validation = validatePlan(geometry, plan, inputs);
  const composed = await renderPlan(room, geometry, plan, cutouts, { debug: true });
  const debugPath = composed.debug ? await putFile("renders", composed.debug, "jpg") : null;

  let finalImage = r3d?.image ?? composed.image;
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
        roomImageDataUri: `data:image/jpeg;base64,${composed.image.toString("base64")}`,
        referenceImageUrls: [],
        ...size,
        seed: versionNumber,
      });
      if (blended.provider === "local") {
        // The CPU engine only lightens the collage: restore the exact product pixels.
        const merged = await reapplyProducts(blended.bytes, composed.image, composed.productLayer, size);
        finalImage = merged.image;
        exact = merged.exactProducts;
      } else {
        // GPU editing models redraw the scene. Keep their result only if every product is still where it was
        // placed (same count, size and position); otherwise the exact placement is shown.
        const err = await productAlignmentError(blended.bytes, composed.image, composed.productLayer, size);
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
  const path = await putFile("renders", finalImage, "jpg");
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
    products_placed: r3d ? r3d.instances.length : composed.drawn, products_missing: missing,
    room_objects: placement.geometry.objects, floor_y: geometry.floorY,
    placement, ms: Date.now() - started, tried,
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

/** Warnings written by a product render (placement validation) — replaced, not appended, on each re-render. */
const PLACEMENT_WARNING = /only \d+ of|ambiguous|no dimensions|overlaps|very small|very large|check its catalog size/;
const RENDER_WARNING = /^(No clean product photo to place|Not shown in 3-D|Approximate 3-D|2D Preview|No render:|Layout from the 3-D editor|Real-product render failed|Product photo needs review|Basic preview|The AI light-blending|Real-product render unavailable|Visualization failed|.+ — not placed in the picture\.$|\d+ piece\(s\) changed too much|.+ placed, \d+ clearly recognisable|The refinement may have added|Light edges remain)/;
