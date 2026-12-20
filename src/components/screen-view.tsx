"use client";

import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import type { RoomState } from "@/lib/types";
import { useRoomState } from "@/lib/use-room-state";
import { ScreenFinal } from "./screen-results";
import { ScreenQuestion } from "./screen-question";
import { JoinQr } from "./join-qr";
import { ErrorText, Loading, Page, Reconnecting } from "./ui";

const pollMs = (s: RoomState | null) => (s?.status === "waiting" ? 3000 : 10000);

export function ScreenView({ roomId, token }: { roomId: string; token: string | null }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const { state, fatal, online } = useRoomState<RoomState>("get_room_state", roomId, ready, pollMs);

  useEffect(() => {
    void (async () => {
      try {
        await ensureSession();
        if (token) {
          await rpc("register_screen", { p_room_id: roomId, p_token: token });
          // 投影画面にトークンを映さない
          window.history.replaceState(null, "", window.location.pathname);
        }
        setReady(true);
      } catch (e) {
        setError(errorMessage(e));
      }
    })();
  }, [roomId, token]);

  if (error || fatal) {
    return (
      <Page title="公開端末">
        <ErrorText>{error || "この端末は登録されていません。司会者端末のリンクから開き直してください。"}</ErrorText>
      </Page>
    );
  }
  if (!state) return <Loading />;
  if (state.question) return <><Reconnecting show={!online} /><ScreenQuestion state={state} question={state.question} /></>;
  if (state.final) return <><Reconnecting show={!online} /><ScreenFinal title={state.title} final={state.final} /></>;
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-[3vh] p-[3vh] text-center">
      <Reconnecting show={!online} />
      <h1 className="text-[6vh] leading-tight font-bold break-all">{state.title}</h1>
      {state.join_token && (
        <>
          <JoinQr roomId={roomId} token={state.join_token} className="h-[55vh] rounded-2xl" />
          <p className="text-[4vh]">スマートフォンのカメラで読み取って参加</p>
        </>
      )}
      <p className="text-[4vh]">参加者 <strong data-testid="participant-count">{state.participant_count}</strong> 人</p>
    </main>
  );
}
