/**
 * Room photo upload processing (Stage A).
 * - size limit, real content check by decoding (not by extension/MIME)
 * - EXIF orientation applied, then ALL metadata stripped (GPS etc.)
 * - re-encoded to JPEG, max 2048px, plus a 480px thumbnail
 * - stored privately; served only through authorised routes
 */
import sharp from "sharp";
import { createHash } from "node:crypto";
import { HttpError } from "@/server/auth/session";
import { putFile } from "@/lib/storage";
import { q1 } from "@/server/db";

export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const ALLOWED = new Set(["jpeg", "png", "webp", "heif", "avif"]);

export async function processRoomUpload(roomId: string, file: File) {
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, "Image is larger than 12 MB");
  const input = Buffer.from(await file.arrayBuffer());
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(input, { limitInputPixels: 50_000_000 }).metadata();
  } catch {
    throw new HttpError(415, "This file is not a supported image");
  }
  if (!meta.format || !ALLOWED.has(meta.format)) throw new HttpError(415, "Use a JPEG, PNG, WebP or HEIC photo");
  // rotate() applies EXIF orientation; output has no metadata unless withMetadata() is called.
  const main = await sharp(input).rotate().resize(2048, 2048, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 86, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  const thumb = await sharp(main.data).resize(480, 480, { fit: "inside" }).jpeg({ quality: 78 }).toBuffer();
  const sha = createHash("sha256").update(main.data).digest("hex");
  const storagePath = await putFile("rooms", main.data, "jpg");
  const thumbPath = await putFile("rooms", thumb, "jpg");
  return q1<{ id: string }>(
    "insert into room_images(room_id, storage_path, thumb_path, mime, width, height, bytes, sha256) values ($1,$2,$3,'image/jpeg',$4,$5,$6,$7) returning id",
    [roomId, storagePath, thumbPath, main.info.width, main.info.height, main.data.length, sha],
  );
}
