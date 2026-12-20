/**
 * Provider-independent AI contracts. The app depends only on these
 * interfaces; concrete providers are chosen in registry.ts from env config,
 * so switching to a paid provider later is configuration, not a rewrite.
 */
import type { ZodType, ZodTypeDef } from "zod";

export type ProviderCapabilities = {
  structuredOutput: boolean;
  imageInput: boolean;
  multipleReferenceImages: number; // 0 = none
  imageEditing: boolean;
  maskEditing: boolean;
  imageGeneration: boolean;
  maxInputImagePx: number;
};

export type ProviderInfo = {
  id: string;
  label: string;
  model: string;
  isMock: boolean;
  capabilities: ProviderCapabilities;
  /** Hard request-size limit of the service (e.g. keyless tiers); prompts are trimmed to fit. */
  maxInputChars?: number;
};

export type JsonRequest<T> = {
  system: string;
  user: string;
  /** data: URIs or https URLs */
  images?: string[];
  schema: ZodType<T, ZodTypeDef, unknown>;
  /** JSON shape description shown to the model */
  shapeHint: string;
  maxTokens?: number;
};

/** Text + optional vision LLM producing validated JSON. */
export interface TextAIProvider {
  info: ProviderInfo;
  generateJSON<T>(req: JsonRequest<T>): Promise<T>;
}

export type ImageRequest = {
  /** Instruction-style prompt for editing models ("Furnish this room with ..."). */
  prompt: string;
  /** Caption-style prompt for diffusion models ("interior photo of a ... with ..."). */
  descriptivePrompt?: string;
  /** design = restyle/furnish the room; harmonize = only blend light/shadows of an already-composed photo. */
  mode?: "design" | "harmonize";
  /** First image = the room photo (data URI). Following = product reference images (URLs). */
  roomImageDataUri?: string;
  referenceImageUrls?: string[];
  /** Product reference photos as data URIs (for services that accept several input images). */
  referenceImages?: string[];
  width: number;
  height: number;
  seed?: number;
};

export type ImageResult = {
  bytes: Buffer;
  mime: string;
  /**
   * Honest fidelity label shown to users:
   * - reference_edit: the room photo + product photos were sent to an editing model
   * - room_edit: the room photo was edited/used for structure; products described in text
   * - product_composite: the merchant's real product photos placed into the room photo, light blended by AI
   * - product_composite_raw: the same without AI blending (no AI service available)
   * - render_3d: catalog products as reconstructed 3-D meshes rendered with the room photo's camera, light and
   *   shadows (render3d/room-scene.ts)
   * - scene_refined: the real product photos placed in a 3-D-calibrated scene and refined by the local engine
   *   (depth/edge-guided inpainting of contact zones and illustrative furniture; product pixels kept, relit)
   * - text_only_concept: generated from text only; the room photo was NOT used
   * - demo_composite: deterministic local demo (tests); not AI
   */
  fidelity: "reference_edit" | "room_edit" | "text_only_concept" | "demo_composite" | "product_composite" | "product_composite_raw" | "scene_refined" | "render_3d";
  provider: string;
  model: string;
  referencesUsed: number;
};

export interface ImageProvider {
  info: ProviderInfo;
  render(req: ImageRequest): Promise<ImageResult>;
}
