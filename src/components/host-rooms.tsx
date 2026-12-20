"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import type { HostRoom } from "@/lib/types";
import { ErrorText } from "./ui";

/** 作成したルームの一覧。最近動きがあった順に並べ、終了・アーカイブ・削除ができる。 */
export function HostRooms() {
  const [rooms, setRooms] = useState<HostRoom[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(
    () => ensureSession()
      .then(() => rpc<HostRoom[]>("list_my_rooms"))
      .then(setRooms)
      .catch((e) => setError(errorMessage(e))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function act(message: string | null, fn: string, args: Record<string, unknown>) {
    if (message && !confirm(message)) return;
    setBusy(true);
    setError("");
    try {
      await rpc(fn, args);
    } catch (e) {
      setError(errorMessage(e));
    }
    await load();
    setBusy(false);
  }

  if (!error && rooms.length === 0) return null;
  const archived = rooms.filter((r) => r.archived).length;
  return (
    <section className="flex flex-col gap-3" aria-label="作成したルーム">
      <h2 className="text-lg font-bold">作成したルーム</h2>
      <ErrorText>{error}</ErrorText>
      <ul className="flex flex-col gap-3">
        {rooms.filter((r) => showArchived || !r.archived).map((r) => {
          const finished = r.status === "game_finished";
          const id = { p_room_id: r.id };
          return (
            <li key={r.id} className="card flex flex-col gap-2">
              <Link className="font-bold break-all text-indigo-300 underline" href={`/rooms/${r.id}/host`}>{r.title}</Link>
              <p className="text-sm text-slate-400">
                {finished ? "終了" : r.status === "waiting" ? "開始前" : "進行中"}
                {r.archived && "・アーカイブ済み"}・{r.participant_count}人・
                {new Date(r.created_at).toLocaleString("ja-JP", { dateStyle: "short", timeStyle: "short" })} 作成・ID {r.id.slice(0, 8)}
              </p>
              <div className="flex flex-wrap gap-2">
                {!finished && (
                  <button className="btn-sub" disabled={busy} onClick={() => act(`「${r.title}」を終了しますか？ 再開できません。`, "close_room", id)}>終了</button>
                )}
                {finished && (
                  <button className="btn-sub" disabled={busy} onClick={() => act(null, "archive_room", { ...id, p_archived: !r.archived })}>
                    {r.archived ? "一覧に戻す" : "アーカイブ"}
                  </button>
                )}
                <button className="btn-sub" disabled={busy} onClick={() => act(`「${r.title}」を削除しますか？ 参加者と回答結果も消え、元に戻せません。`, "delete_room", id)}>削除</button>
              </div>
            </li>
          );
        })}
      </ul>
      {archived > 0 && (
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" className="size-5" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          アーカイブしたルーム（{archived}件）も表示する
        </label>
      )}
    </section>
  );
}
