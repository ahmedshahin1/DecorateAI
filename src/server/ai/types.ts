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

export type ProviderInfo = { id: string; label: string; model: string; isMock: boolean; capabilities: ProviderCapabilities };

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
  prompt: string;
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
   * - text_only_concept: generated from text only; the room photo was NOT used
   * - demo_composite: deterministic local demo (tests); not AI
   */
  fidelity: "reference_edit" | "text_only_concept" | "demo_composite";
  provider: string;
  model: string;
  referencesUsed: number;
};

export interface ImageProvider {
  info: ProviderInfo;
  render(req: ImageRequest): Promise<ImageResult>;
}
