"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { rpc, supabase } from "@/lib/supabase/client";
import type { HostState } from "@/lib/types";
import { useSessionState, type Clocked } from "@/lib/use-session-state";
import { HostControls, useHostActions } from "./host-controls";
import { ParticipantList, QuestionList } from "./host-lists";
import { ConnectLinks } from "./connect-links";
import { JoinQr } from "./join-qr";
import { RecoveryCode } from "./recovery-code";
import { ErrorText, Loading, Page, Reconnecting } from "./ui";

const pollMs = (s: HostState | null) => (s?.status === "waiting" ? 3000 : s?.status === "answering" ? 1000 : 10000);

/** 司会者操作端末。呼び出し側（HostGate）が、司会者本人であることを確認している。 */
export function HostPanel() {
  const { state, fatal, online, refresh } = useSessionState<HostState>("get_host_state", true, pollMs);

  if (fatal) {
    return (
      <Page title="司会者操作端末" back="/">
        <ErrorText>{errorMessage(new Error(fatal))}</ErrorText>
        <Link className="btn-sub" href="/host">司会者の確認に戻る</Link>
      </Page>
    );
  }
  if (!state) return <Loading />;
  return (
    <>
      <Reconnecting show={!online} />
      <Dashboard state={state} refresh={refresh} />
    </>
  );
}

type QuizOption = { id: string; title: string };

/** 開始前だけ、使用するクイズを選べる。選び直すと、クイズの編集内容も反映される。 */
function QuizPicker({ state, busy, run, refresh }: {
  state: HostState;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  refresh: () => Promise<void>;
}) {
  const [quizzes, setQuizzes] = useState<QuizOption[]>([]);
  useEffect(() => {
    void supabase().from("quizzes").select("id,title").order("created_at", { ascending: false })
      .then(({ data }) => setQuizzes(data ?? []));
  }, []);
  const waiting = state.status === "waiting";
  const select = (id: string) => run(async () => {
    await rpc("set_session_quiz", { p_quiz_id: id });
    await refresh();
  });
  return (
    <section className="card flex flex-col gap-3" aria-label="使用するクイズ">
      <h2 className="text-lg font-bold">使用するクイズ</h2>
      <select className="input" aria-label="使用するクイズ" value={state.quiz_id ?? ""} disabled={busy || !waiting}
        onChange={(e) => e.target.value && void select(e.target.value)}>
        <option value="">選んでください</option>
        {quizzes.map((q) => <option key={q.id} value={q.id}>{q.title}</option>)}
      </select>
      <div className="flex flex-wrap gap-2">
        {waiting && state.quiz_id && (
          <button className="btn-sub" disabled={busy} onClick={() => select(state.quiz_id!)}>クイズの編集内容を反映</button>
        )}
        <Link className="btn-sub" href="/host/quizzes">クイズを作る・編集する</Link>
      </div>
      {!waiting && <p className="text-sm text-slate-400">開始後は選び直せません。リセットすると、開始前に戻ります。</p>}
    </section>
  );
}

function Dashboard({ state, refresh }: { state: Clocked<HostState>; refresh: () => Promise<void> }) {
  const [links, setLinks] = useState<{ join_token: string; screen_token: string } | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const actions = useHostActions(state, refresh);

  // デモモード: 回答受付が始まったら、架空の参加者の回答を1問につき1回だけ作る
  const answered = useRef<string | null>(null);
  const questionId = state.current?.question_id;
  useEffect(() => {
    if (state.status !== "answering" || state.demo_count === 0 || !questionId || answered.current === questionId) return;
    answered.current = questionId;
    const timer = setTimeout(() => {
      rpc("demo_answer").then(() => refresh(), () => { answered.current = null; });
    }, 1500);
    return () => clearTimeout(timer);
  }, [state.status, state.demo_count, questionId, refresh]);

  // 参加用トークンはリセットと終了で変わるため、版番号が変わるたびに取り直す
  useEffect(() => {
    rpc<{ join_token: string; screen_token: string }>("get_host_links")
      .then(setLinks).catch((e) => setError(errorMessage(e)));
  }, [state.version]);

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

  if (newCode) return <Page title="復旧コードの再発行"><RecoveryCode code={newCode} onDone={() => setNewCode(null)} /></Page>;

  const waiting = state.status === "waiting";
  const finished = state.status === "game_finished";
  const qr = links && <JoinQr token={links.join_token} className="w-full max-w-56 rounded-lg" />;

  return (
    <Page title={state.title} back="/" wide>
      <ErrorText>{error}</ErrorText>
      {notice && <p role="status" className="rounded-lg bg-emerald-900 px-4 py-3">{notice}</p>}
      {/* 狭い画面では1列にし、進行 → 問題 → 参加受付 → 参加者の順に並べる */}
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <div className="contents lg:flex lg:flex-col lg:gap-5">
          <div className="order-1"><HostControls state={state} refresh={refresh} {...actions} /></div>
          <div className="order-2"><QuizPicker state={state} busy={busy} run={run} refresh={refresh} /></div>
          <section className="card order-3 flex flex-wrap items-start gap-5" aria-label="参加受付">
            {waiting && qr}
            <div className="flex flex-1 flex-col items-start gap-3">
              <h2 className="text-lg font-bold">{finished ? "参加受付は終了しました" : "参加受付"}</h2>
              <p className="text-3xl font-bold"><span data-testid="participant-count">{state.participants.length}</span><span className="text-base"> / 100人</span></p>
              {waiting && (
                <div className="flex flex-col gap-1">
                  <button className="btn-sub" disabled={busy || !state.quiz_id} onClick={() => run(async () => {
                    await rpc("demo_fill_session");
                    await refresh();
                    setNotice("デモモード: 参加者が100人になりました。回答は、回答開始のあとに自動で入ります。");
                  })}>デモモード（100人が参加した状態にする）</button>
                  <p className="text-xs text-slate-400">架空の参加者が、約85%正解・約8%無回答でばらけて回答します。リセットで消えます。</p>
                </div>
              )}
              {state.demo_count > 0 && !waiting && !finished && <p className="text-sm text-amber-300">デモモード中（架空の参加者 {state.demo_count}人）</p>}
              {!waiting && !finished && <p className="text-sm text-slate-400">途中参加の人は、次のピリオドから回答できます。</p>}
              {links && <ConnectLinks joinToken={links.join_token} screenToken={links.screen_token} finished={finished} />}
              <div className="flex flex-wrap gap-2">
                <button className="btn-sub" disabled={busy} onClick={() => run(async () => {
                  if (!confirm("新しい復旧コードを発行しますか？ 古いコードは使えなくなります。公開画面に映っていないことを確認してください。")) return;
                  setNewCode(await rpc<string>("reissue_recovery_code"));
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
          <div className="order-2"><QuestionList state={state} busy={actions.busy} go={actions.go} /></div>
          <div className="order-4"><ParticipantList state={state} /></div>
          <section className="card order-5 flex flex-col gap-3 border-rose-500/60" aria-label="セッションの管理">
            <h2 className="text-lg font-bold">セッションの管理</h2>
            <p className="text-sm text-slate-400">リセットすると、参加者・回答・進行状況を消して開始前に戻します。クイズと司会者は変わりません。</p>
            <div className="flex flex-wrap gap-2">
              {!finished && (
                <button className="btn-sub" disabled={busy} onClick={() => run(async () => {
                  if (!confirm("クイズを終了しますか？ 再開できません。")) return;
                  await rpc("close_session");
                  await refresh();
                })}>クイズを終了</button>
              )}
              <button className="btn-sub border-rose-500" disabled={busy} onClick={() => run(async () => {
                if (!confirm("セッションをリセットしますか？ 参加者と回答結果がすべて消え、元に戻せません。")) return;
                if (!finished && !confirm("まだ終了していません。本当にリセットしますか？ 参加者は参加用QRコードを読み取り直す必要があります。")) return;
                await rpc("reset_session");
                await refresh();
                setNotice("セッションをリセットしました。参加者は、新しいQRコードから参加してください。");
              })}>セッションをリセット</button>
            </div>
          </section>
        </div>
      </div>
    </Page>
  );
}
