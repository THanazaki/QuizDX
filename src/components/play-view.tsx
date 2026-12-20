"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { joinPath } from "@/lib/next-path";
import { supabase } from "@/lib/supabase/client";
import type { RoomState } from "@/lib/types";
import { useRoomState } from "@/lib/use-room-state";
import { PlayFinal, PlayQuestion } from "./play-question";
import { ErrorText, Loading, Page, Reconnecting } from "./ui";

const pollMs = () => 10000;

export function PlayView({ roomId, token }: { roomId: string; token: string | null }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const { state, initial, refresh, fatal, online } = useRoomState<RoomState>("get_room_state", roomId, ready, pollMs);
  const joined = Boolean(state?.me);
  const needsJoin = fatal !== null || (state !== null && !joined);

  useEffect(() => {
    supabase().auth.getSession()
      .then(({ data, error }) => {
        if (error) throw error;
        if (data.session) setReady(true);
        else router.replace(joinPath(roomId, token));
      })
      .catch((e) => setError(errorMessage(e)));
  }, [roomId, token, router]);

  useEffect(() => {
    if (needsJoin) router.replace(joinPath(roomId, token));
  }, [needsJoin, roomId, token, router]);

  // 参加を確認できたら、URLからトークンを消す
  useEffect(() => {
    if (joined && window.location.search) window.history.replaceState(null, "", window.location.pathname);
  }, [joined]);

  if (error) return <Page title="ルーム"><ErrorText>{error}</ErrorText></Page>;
  if (!state?.me) return <><Reconnecting show={ready && !online} /><Loading /></>;
  if (state.final) return <><Reconnecting show={!online} /><PlayFinal final={state.final} me={state.me} /></>;
  if (state.question) {
    // ページを開いた時点で回答受付中だった問題は、選択肢の表示時刻が分からない
    const reloaded = initial?.status === "answering" && initial.question?.id === state.question.id;
    return (
      <>
        <Reconnecting show={!online} />
        <PlayQuestion key={state.question.id} state={state} question={state.question} me={state.me} reloaded={reloaded} refresh={refresh} />
      </>
    );
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-6 p-6 text-center">
      <Reconnecting show={!online} />
      <h1 className="text-xl font-bold break-all">{state.title}</h1>
      <p className="card w-full">
        <span className="block text-sm text-slate-400">あなたのニックネーム</span>
        <strong data-testid="nickname" className="text-3xl break-all">{state.me.nickname}</strong>
      </p>
      <p className="text-lg">
        参加しました。開始までお待ちください。
      </p>
    </main>
  );
}
