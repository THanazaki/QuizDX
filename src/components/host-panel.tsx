"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import type { HostState } from "@/lib/types";
import { useRoomState, type Clocked } from "@/lib/use-room-state";
import { HostControls, useHostActions } from "./host-controls";
import { ParticipantList, QuestionList } from "./host-lists";
import { JoinQr } from "./join-qr";
import { RecoveryCode } from "./recovery-code";
import { ErrorText, Loading, Page, Reconnecting } from "./ui";

const pollMs = (s: HostState | null) => (s?.status === "waiting" ? 3000 : s?.status === "answering" ? 1000 : 10000);

export function HostPanel({ roomId }: { roomId: string }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const { state, fatal, online, refresh } = useRoomState<HostState>("get_host_state", roomId, ready, pollMs);

  useEffect(() => {
    ensureSession().then(() => setReady(true)).catch((e) => setError(errorMessage(e)));
  }, []);

  if (fatal) {
    return (
      <Page title="司会者操作端末" back="/">
        <ErrorText>{errorMessage(new Error(fatal))}</ErrorText>
        <Link className="btn-sub" href="/host/recover">復旧コードで引き継ぐ</Link>
      </Page>
    );
  }
  if (!state) return error ? <Page title="司会者操作端末"><ErrorText>{error}</ErrorText></Page> : <Loading />;
  return (
    <>
      <Reconnecting show={!online} />
      <Dashboard state={state} refresh={refresh} />
    </>
  );
}

function Dashboard({ state, refresh }: { state: Clocked<HostState>; refresh: () => Promise<void> }) {
  const roomId = state.room_id;
  const [links, setLinks] = useState<{ join_token: string; screen_token: string } | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const actions = useHostActions(state, refresh);

  useEffect(() => {
    rpc<{ join_token: string; screen_token: string }>("get_host_links", { p_room_id: roomId })
      .then(setLinks).catch((e) => setError(errorMessage(e)));
  }, [roomId]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }

  if (newCode) return <Page title="復旧コードの再発行"><RecoveryCode roomId={roomId} code={newCode} onDone={() => setNewCode(null)} /></Page>;

  const waiting = state.status === "waiting";
  const finished = state.status === "game_finished";
  const qr = links && <JoinQr roomId={roomId} token={links.join_token} className="w-full max-w-56 rounded-lg" />;

  return (
    <Page title={state.title} back="/host/quizzes" wide>
      <ErrorText>{error}</ErrorText>
      {notice && <p role="status" className="rounded-lg bg-emerald-900 px-4 py-3">{notice}</p>}
      {/* 狭い画面では1列にし、進行 → 問題 → 参加受付 → 参加者の順に並べる */}
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <div className="contents lg:flex lg:flex-col lg:gap-5">
          <div className="order-1"><HostControls state={state} refresh={refresh} {...actions} /></div>
          <section className="card order-3 flex flex-wrap items-start gap-5" aria-label="参加受付">
            {waiting && qr}
            <div className="flex flex-1 flex-col items-start gap-3">
              <h2 className="text-lg font-bold">{finished ? "参加受付は終了しました" : `参加受付（${state.is_public ? "公開" : "非公開"}）`}</h2>
              <p className="text-3xl font-bold"><span data-testid="participant-count">{state.participants.length}</span><span className="text-base"> / 100人</span></p>
              {!waiting && !finished && <p className="text-sm text-slate-400">途中参加の人は、次のピリオドから回答できます。</p>}
              <div className="flex flex-wrap gap-2">
                {links && (
                  <a className="btn-sub" target="_blank" rel="noreferrer" href={`/rooms/${roomId}/screen?token=${links.screen_token}`}>公開端末の画面を開く</a>
                )}
                <button className="btn-sub" disabled={busy} onClick={() => run(async () => {
                  if (!confirm("新しい復旧コードを発行しますか？ 古いコードは使えなくなります。公開画面に映っていないことを確認してください。")) return;
                  setNewCode(await rpc<string>("reissue_recovery_code", { p_room_id: roomId }));
                })}>復旧コードを再発行</button>
              </div>
              {!waiting && !finished && (
                <details className="w-full">
                  <summary className="cursor-pointer py-1 text-sm text-indigo-300">参加用QRコードを表示</summary>
                  <div className="pt-2">{qr}</div>
                </details>
              )}
            </div>
          </section>
        </div>
        <div className="contents lg:flex lg:flex-col lg:gap-5">
          <div className="order-2">
            <QuestionList state={state} busy={actions.busy} go={actions.go}>
              {waiting && (
                <button className="btn-sub" disabled={busy} onClick={() => run(async () => {
                  await rpc("resync_room_questions", { p_room_id: roomId });
                  await refresh();
                  setNotice("クイズの最新の内容を反映しました。");
                })}>クイズの編集内容を反映</button>
              )}
            </QuestionList>
          </div>
          <div className="order-4"><ParticipantList state={state} /></div>
        </div>
      </div>
    </Page>
  );
}
