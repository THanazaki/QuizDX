import { ensureSession, supabase } from "./supabase/client";
import type { Media } from "./types";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/webm": "webm",
};

/** 画像・映像を Storage に保存して、問題に保存する形で返す。 */
export async function uploadMedia(file: File): Promise<Media> {
  const ext = EXT[file.type];
  if (!ext) throw new Error("media_type");
  const kind = file.type.startsWith("video/") ? "video" : "image";
  if (file.size > (kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) throw new Error("media_size");
  const uid = await ensureSession();
  const path = `${uid}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase().storage.from("quiz-media").upload(path, file, { contentType: file.type, cacheControl: "31536000" });
  if (error) throw error;
  return { kind, path };
}
