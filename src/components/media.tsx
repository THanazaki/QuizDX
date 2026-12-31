"use client";

import { supabase } from "@/lib/supabase/client";
import type { Media } from "@/lib/types";

export const MEDIA_BUCKET = "quiz-media";

/** Storage の公開URL。パスは推測できない値で、公開する段階になるまで端末へ送らない。 */
export const mediaUrl = (m: Media) => supabase().storage.from(MEDIA_BUCKET).getPublicUrl(m.path).data.publicUrl;

/** 画像または映像。`onReady` は、表示できる状態になったときに1回呼ばれる（回答時間の計測の起点に使う）。 */
export function MediaView({ media, className = "", onReady }: { media: Media; className?: string; onReady?: () => void }) {
  const url = mediaUrl(media);
  if (media.kind === "video") {
    return (
      <video src={url} className={className} controls={false} muted playsInline autoPlay loop preload="auto" onLoadedData={onReady} onError={onReady} />
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" className={className} onLoad={onReady} onError={onReady} />;
}
