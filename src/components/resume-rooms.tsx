"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { rpc, supabase } from "@/lib/supabase/client";
import type { HostRoom } from "@/lib/types";

type Target = { href: string; role: string; title: string };

/** このブラウザで直近に使っていたルームに戻る。セッションがなければ何も表示しない。 */
export function ResumeRooms() {
  const [targets, setTargets] = useState<Target[]>([]);
  useEffect(() => {
    void (async () => {
      const { data } = await supabase().auth.getSession();
      if (!data.session) return;
      const [hosted, joined] = await Promise.all([
        rpc<HostRoom[]>("list_my_rooms"),
        rpc<{ id: string; title: string }[]>("list_joined_rooms"),
      ]);
      const latest = hosted.find((r) => r.status !== "game_finished");
      setTargets([
        ...(latest ? [{ href: `/rooms/${latest.id}/host`, role: "司会者として", title: latest.title }] : []),
        ...joined.map((r) => ({ href: `/rooms/${r.id}/play`, role: "解答者として", title: r.title })),
      ]);
    })().catch(() => {}); // 取得できなくても、ほかの導線から入れる
  }, []);
  if (targets.length === 0) return null;
  return (
    <section className="card flex flex-col gap-3 border-indigo-500" aria-label="直近のルームに戻る">
      <h2 className="text-lg font-bold">直近のルームに戻る</h2>
      {targets.map((t) => (
        <Link key={t.href} className="btn-sub break-all" href={t.href}>{t.role}「{t.title}」に戻る</Link>
      ))}
    </section>
  );
}
