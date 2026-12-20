/**
 * Private local file storage (room photos, renders). Files are never served
 * statically: route handlers check authorization, then stream them.
 * Interface kept tiny so it can be swapped for Supabase Storage (signed URLs).
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { env } from "@/config/env";

const root = () => resolve(env().STORAGE_DIR);

function safePath(rel: string): string {
  const full = resolve(root(), rel);
  if (!full.startsWith(root() + sep)) throw new Error("Invalid storage path");
  return full;
}

export async function putFile(folder: "rooms" | "renders" | "product-refs", bytes: Buffer, ext: string): Promise<string> {
  const rel = join(folder, `${randomUUID()}.${ext.replace(/[^a-z0-9]/gi, "")}`).replace(/\\/g, "/");
  const full = safePath(rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, bytes);
  return rel;
}

export async function getFile(rel: string): Promise<Buffer> {
  return readFile(safePath(rel));
}

export async function deleteFile(rel: string): Promise<void> {
  await rm(safePath(rel), { force: true });
}

export function mimeFor(rel: string): string {
  if (rel.endsWith(".png")) return "image/png";
  if (rel.endsWith(".webp")) return "image/webp";
  if (rel.endsWith(".glb")) return "model/gltf-binary";
  return "image/jpeg";
}
