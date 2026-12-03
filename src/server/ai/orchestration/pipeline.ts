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
import { detect } from "../detect";
import { composeRoom, reapplyProducts, visibleDims, type PlacedItem, type RoomObstacle } from "../compose";
import { parseMajorToMinor } from "@/lib/currency";
import { getFile, putFile } from "@/lib/storage";
import { q, q1 } from "@/server/db";
import { retrieveCandidates, type Candidate } from "@/server/services/catalog";
import { addMessage } from "@/server/services/conversations";
import { createVersion, getItems, getVersion, selectionToItem, type ItemRow } from "@/server/services/designs";
import { reportProgress, type JobRow } from "@/server/jobs/queue";
import { getImageProvider, getTextProvider } from "../registry";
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
export type RenderStyle = "products" | "concept";

export async function renderVersion(job: JobRow, versionId: string, style: RenderStyle = "products"): Promise<Record<string, unknown>> {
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
    const done = await renderWithRealProducts(job, versionId, version.version_number, items, image.storage_path, size, provider).catch(async (e) => {
      await q("update design_versions set warnings = warnings || $2::jsonb where id=$1", [versionId, JSON.stringify([`Real-product render unavailable (${(e as Error).message.slice(0, 120)}); showing an AI concept instead.`])]);
      return null;
    });
    if (done) return done;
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
 * Real-product render: cut out each product from its catalog photo, place it in the
 * room photo (real sizes), let a free AI blend the light, then restore the exact
 * product pixels. Works with no AI at all (returns the composed photo, labelled).
 */
async function renderWithRealProducts(
  job: JobRow,
  versionId: string,
  versionNumber: number,
  items: (ItemRow & { id: string })[],
  roomPath: string,
  size: { width: number; height: number },
  provider: ReturnType<typeof getImageProvider>,
): Promise<Record<string, unknown> | null> {
  const started = Date.now();
  await reportProgress(job.id, 76, "Cutting out the real products");
  const placed: PlacedItem[] = [];
  const missing: string[] = [];
  for (const it of items) {
    const imgs = [it.image_url_snapshot, ...(await q<{ url: string }>("select url from product_images where product_id=$1 order by position", [it.product_id])).map((r) => r.url)].filter((u): u is string => !!u);
    // One product instance (detected), else the cleanest whole-photo cut-out.
    const best = (await productInstanceCutout(imgs, it.design_role ?? "decor", it.name_snapshot).catch(() => null)) ?? (await bestCutout(imgs));
    if (!best) {
      missing.push(it.name_snapshot);
      continue;
    }
    const dims = visibleDims(it.variant_label_snapshot);
    const prod = await q1<{ width_cm: number | null; height_cm: number | null; depth_cm: number | null }>("select width_cm, height_cm, depth_cm from products where id=$1", [it.product_id]);
    placed.push({
      role: it.design_role ?? "decor",
      cutout: best.cut.png,
      cutW: best.cut.width,
      cutH: best.cut.height,
      widthCm: dims.widthCm ?? (prod ? Math.max(prod.width_cm ?? 0, prod.depth_cm ?? 0) || null : null),
      heightCm: dims.heightCm ?? prod?.height_cm ?? null,
      quantity: it.quantity,
    });
    await reportProgress(job.id, 76 + Math.round((placed.length / items.length) * 8), `Cutting out the real products (${placed.length}/${items.length})`);
  }
  if (!placed.length) return null;
  await reportProgress(job.id, 86, "Reading your room (doors, windows, furniture)");
  const room = await sharp(await getFile(roomPath)).rotate().jpeg().toBuffer();
  const rm = await sharp(room).metadata();
  const obstacles: RoomObstacle[] = (await detect(room, ["door", "window", "sofa", "armchair", "table", "cabinet", "bed", "television"], 0.3).catch(() => [])).map((d) => ({
    label: d.label,
    x: (d.box.xmin * size.width) / rm.width!,
    y: (d.box.ymin * size.height) / rm.height!,
    w: ((d.box.xmax - d.box.xmin) * size.width) / rm.width!,
    h: ((d.box.ymax - d.box.ymin) * size.height) / rm.height!,
  }));
  await reportProgress(job.id, 88, "Placing the products in your room");
  const composed = await composeRoom(room, placed, size, obstacles);

  let finalImage = composed.image;
  let fidelity: "product_composite" | "product_composite_raw" = "product_composite_raw";
  let model = "compositor";
  let providerId = "compositor";
  let exact = true;
  let tried: string[] = [];
  if (provider && !provider.info.isMock) {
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
      // GPU editing models (FLUX Kontext, Qwen Edit, Pollinations) redraw the scene coherently from the real
      // product pixels: keep their result. The CPU engine only lightens the collage: restore exact products.
      if (blended.provider === "local") {
        const merged = await reapplyProducts(blended.bytes, composed.image, composed.productLayer, size);
        finalImage = merged.image;
        exact = merged.exactProducts;
      } else {
        finalImage = await sharp(blended.bytes).resize(size.width, size.height, { fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
        exact = false;
      }
      fidelity = "product_composite";
      model = blended.model;
      providerId = blended.provider;
      tried = (blended as { tried?: string[] }).tried ?? [];
    } catch (e) {
      tried = [(e as Error).message.slice(0, 300)];
    }
  }
  const path = await putFile("renders", finalImage, "jpg");
  const meta = { provider: providerId, model, fidelity, exact_products: exact, products_placed: placed.length, products_missing: missing, room_objects: obstacles.map((o) => o.label), floor_y: composed.floorY, ms: Date.now() - started, tried };
  await q("update design_versions set image_status='current', image_path=$2, image_meta=$3 where id=$1", [versionId, path, JSON.stringify(meta)]);
  if (missing.length) {
    await q("update design_versions set warnings = warnings || $2::jsonb where id=$1", [versionId, JSON.stringify([`No clean product photo to place for: ${missing.join(", ")}.`])]);
  }
  return meta;
}
