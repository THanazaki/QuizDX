"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import type { HostState } from "@/lib/types";
import { useRoomState } from "@/lib/use-room-state";
import { HostControls } from "./host-controls";
import { JoinQr } from "./join-qr";
import { RecoveryCode } from "./recovery-code";
import { ErrorText, Loading, Page, Reconnecting } from "./ui";

const pollMs = (s: HostState | null) => (s?.status === "waiting" ? 3000 : s?.status === "answering" ? 1000 : 10000);

export function HostPanel({ roomId }: { roomId: string }) {
  const [ready, setReady] = useState(false);
  const [links, setLinks] = useState<{ join_token: string; screen_token: string } | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const { state, fatal, online, refresh } = useRoomState<HostState>("get_host_state", roomId, ready, pollMs);

  useEffect(() => {
    ensureSession().then(() => setReady(true)).catch((e) => setError(errorMessage(e)));
  }, []);
  const loaded = state !== null;
  useEffect(() => {
    if (!loaded) return;
    rpc<{ join_token: string; screen_token: string }>("get_host_links", { p_room_id: roomId })
      .then(setLinks).catch((e) => setError(errorMessage(e)));
  }, [loaded, roomId]);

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

  if (fatal) {
    return (
      <Page title="司会者操作端末" back="/">
        <ErrorText>{errorMessage(new Error(fatal))}</ErrorText>
        <Link className="btn-sub" href="/host/recover">復旧コードで引き継ぐ</Link>
      </Page>
    );
  }
  if (!state) return error ? <Page title="司会者操作端末"><ErrorText>{error}</ErrorText></Page> : <Loading />;
  if (newCode) return <Page title="復旧コードの再発行"><RecoveryCode roomId={roomId} code={newCode} onDone={() => setNewCode(null)} /></Page>;

  return (
    <Page title={state.title} back="/host/quizzes">
      <Reconnecting show={!online} />
      <ErrorText>{error}</ErrorText>
      {notice && <p role="status" className="rounded-lg bg-emerald-900 px-4 py-3">{notice}</p>}
      <HostControls state={state} refresh={refresh} />
      <section className="card grid gap-5 sm:grid-cols-[14rem_1fr]">
        {links ? <JoinQr roomId={roomId} token={links.join_token} className="w-full max-w-56 rounded-lg" /> : <Loading />}
        <div className="flex flex-col items-start gap-3">
          <h2 className="text-lg font-bold">参加受付（{state.is_public ? "公開" : "非公開"}）</h2>
          <p data-testid="participant-count" className="text-3xl font-bold">{state.participants.length}<span className="text-base"> / 100人</span></p>
          {links && (
            <a className="btn-sub" target="_blank" rel="noreferrer" href={`/rooms/${roomId}/screen?token=${links.screen_token}`}>公開端末の画面を開く</a>
          )}
          <button className="btn-sub" disabled={busy} onClick={() => run(async () => {
            if (!confirm("新しい復旧コードを発行しますか？ 古いコードは使えなくなります。公開画面に映っていないことを確認してください。")) return;
            setNewCode(await rpc<string>("reissue_recovery_code", { p_room_id: roomId }));
          })}>復旧コードを再発行</button>
        </div>
      </section>
      <section className="card flex flex-col gap-3">
        <h2 className="text-lg font-bold">参加者</h2>
        {state.participants.length === 0 && <p className="text-slate-400">まだ参加者はいません。</p>}
        <ul className="flex flex-wrap gap-2">
          {state.participants.map((p) => <li key={p.entry_id} className="rounded-full bg-slate-700 px-3 py-1 text-sm">{p.nickname}</li>)}
        </ul>
      </section>
      <section className="card flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">問題リスト</h2>
          {state.status === "waiting" && (
            <button className="btn-sub" disabled={busy} onClick={() => run(async () => {
              await rpc("resync_room_questions", { p_room_id: roomId });
              await refresh();
              setNotice("クイズの最新の内容を反映しました。");
            })}>クイズの編集内容を反映</button>
          )}
        </div>
        <ol className="flex flex-col gap-2">
          {state.questions.map((q) => (
            <li key={q.id} className="rounded-lg bg-slate-900 px-4 py-3">
              <span className="mr-2 text-sm text-slate-400">P{q.period_number}-{q.order_in_period}</span>
              {q.body}
              <span className="ml-2 text-sm text-slate-400">{q.time_limit_seconds}秒{q.is_final_of_period && "・最終問題"}{q.presented && "・出題済み"}</span>
            </li>
          ))}
        </ol>
      </section>
    </Page>
  );
}
