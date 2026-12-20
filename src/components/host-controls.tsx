"use client";

import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { rpc } from "@/lib/supabase/client";
import type { HostState } from "@/lib/types";
import type { Clocked } from "@/lib/use-room-state";
import { deadlineOf, toSeconds, useRemaining } from "@/lib/use-remaining";
import { DistributionChart } from "./distribution-chart";
import { EliminatedList, RankingTable } from "./results";
import { ErrorText } from "./ui";

const STATUS = {
  waiting: "開始前",
  question_preview: "シンキングタイム",
  answering: "回答受付中",
  showing_distribution: "分布を表示中",
  result: "正解発表",
  period_finished: "ピリオド終了",
  game_finished: "ゲーム終了",
} as const;

export function HostControls({ state, refresh }: { state: Clocked<HostState>; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { status, version, room_id, current, next_period_number: period } = state;
  const answering = status === "answering";
  const deadline = answering && current ? deadlineOf(state, current.deadline_at) : null;
  const remaining = useRemaining(deadline);
  const closesAt = deadline === null ? null : deadline + (current?.grace_ms ?? 0);

  // 締切と通信猶予が過ぎたら、自動で分布の表示に進む
  useEffect(() => {
    if (closesAt === null) return;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const close = async () => {
      try {
        await rpc("close_answering", { p_room_id: room_id, p_expected_version: version });
      } catch {
        // 時計のずれや通信エラーのときは、少し待ってやり直す
        if (active) timer = setTimeout(close, 500);
        return;
      }
      await refresh();
    };
    timer = setTimeout(close, Math.max(0, closesAt - performance.now()) + 50);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [closesAt, room_id, version, refresh]);

  async function go(fn: string, args = {}) {
    setBusy(true);
    setError("");
    try {
      await rpc(fn, { p_room_id: room_id, p_expected_version: version, ...args });
    } catch (e) {
      setError(errorMessage(e));
    }
    await refresh();
    setBusy(false);
  }

  const question = state.questions.find((q) => q.id === current?.question_id);
  const selectable = state.questions.filter((q) => q.period_number === period && !q.presented);
  const gaps = current?.answers.filter((a) => a.timing_gap) ?? [];
  const showQuestion = question && status !== "period_finished" && status !== "game_finished";

  return (
    <section className="card flex flex-col gap-4 border-indigo-500" aria-label="進行">
      <h2 className="text-lg font-bold">進行: <span data-testid="status" className="text-indigo-300">{STATUS[status]}</span></h2>
      <ErrorText>{error}</ErrorText>
      {showQuestion && <p className="text-lg font-bold">{question.body}</p>}
      {status === "question_preview" && <button className="btn" disabled={busy} onClick={() => go("start_answering")}>回答開始</button>}
      {answering && current && (
        <div className="flex items-end gap-8">
          <p>残り <strong className="text-4xl tabular-nums">{remaining === null ? "–" : toSeconds(remaining)}</strong> 秒</p>
          <p>回答 <strong data-testid="answered" className="text-4xl tabular-nums">{current.answers.length}</strong> / {current.alive_count}人</p>
        </div>
      )}
      {(status === "showing_distribution" || status === "result") && question && current && (
        <DistributionChart choices={question.choices} distribution={current.distribution} correct={status === "result" ? question.correct_answers : undefined} />
      )}
      {status === "showing_distribution" && <button className="btn" disabled={busy} onClick={() => go("reveal_result")}>正解発表</button>}
      {showQuestion && gaps.length > 0 && (
        <p className="rounded-lg border border-amber-500 px-4 py-2 text-sm text-amber-200">
          ⚠ 計測の差が大きい回答（通信の遅れでも起こります）:{" "}
          {gaps.map((a) => `${a.nickname}（端末 ${(a.response_time_ms / 1000).toFixed(2)}秒 / サーバー ${(a.server_elapsed_ms / 1000).toFixed(2)}秒）`).join("、")}
        </p>
      )}
      {status === "result" && state.outcome && <EliminatedList eliminated={state.outcome.eliminated} />}
      {state.outcome?.period_ended && (
        <p className="rounded-lg bg-amber-400 px-4 py-2 font-bold text-slate-950">
          {state.outcome.champion ? `ピリオドチャンピオン: ${state.outcome.champion.nickname}` : "ピリオドチャンピオンなし"}
        </p>
      )}
      {state.final && <RankingTable final={state.final} />}
      {status === "result" && period === null && <button className="btn" disabled={busy} onClick={() => go("finish_period")}>ピリオドを終了</button>}
      {status === "period_finished" && period === null && (
        <button className="btn" disabled={busy} onClick={() => {
          if (confirm("ゲームを終了して、総合結果を発表しますか？ 終了後は再開できません。")) void go("finish_game");
        }}>総合結果を発表</button>
      )}
      {selectable.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="font-bold">次に出す問題（ピリオド {period}）</h3>
          {state.participants.length === 0 && <p className="text-sm text-slate-400">参加者が入ると出題できます。</p>}
          {selectable.map((q) => (
            <div key={q.id} className="flex items-center justify-between gap-3 rounded-lg bg-slate-900 px-4 py-2">
              <span>{q.body}{q.is_final_of_period && <span className="ml-2 rounded bg-amber-500 px-2 py-0.5 text-xs whitespace-nowrap text-slate-950">最終問題</span>}</span>
              <button className="btn-sub shrink-0" aria-label={`出題: ${q.body}`} disabled={busy || state.participants.length === 0} onClick={() => {
                if (q.is_final_of_period && selectable.length > 1 &&
                  !confirm(`最終問題を出すと、残りの${selectable.length - 1}問は出題せずにピリオドが終わります。出題しますか？`)) return;
                void go("show_question", { p_room_question_id: q.id });
              }}>出題</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
