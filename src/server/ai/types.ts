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
  /** First image = the room photo (data URI). Following = product reference images (URLs). */
  roomImageDataUri?: string;
  referenceImageUrls?: string[];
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
   * - text_only_concept: generated from text only; the room photo was NOT used
   * - demo_composite: deterministic local demo (tests); not AI
   */
  fidelity: "reference_edit" | "room_edit" | "text_only_concept" | "demo_composite";
  provider: string;
  model: string;
  referencesUsed: number;
};

export interface ImageProvider {
  info: ProviderInfo;
  render(req: ImageRequest): Promise<ImageResult>;
}
