"use client";

import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { rpc } from "@/lib/supabase/client";
import type { HostState } from "@/lib/types";
import type { Clocked } from "@/lib/use-session-state";
import { deadlineOf, toSeconds, useRemaining } from "@/lib/use-remaining";
import { DistributionChart } from "./distribution-chart";
import { EliminatedList, PressRanking, RankingTable } from "./results";
import { ErrorText } from "./ui";

const STATUS = {
  waiting: "開始前",
  question_preview: "シンキングタイム",
  answering: "回答受付中",
  answer_closed: "回答締切",
  showing_distribution: "分布を表示中",
  result: "正解発表",
  period_finished: "ピリオド終了",
  game_finished: "ゲーム終了",
} as const;

export type Go = (fn: string, args?: Record<string, unknown>) => Promise<void>;

/** 進行の操作。版番号を付けて呼ぶため、連打しても一度しか進まない。 */
export function useHostActions(state: HostState, refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const go: Go = async (fn, args = {}) => {
    setBusy(true);
    setError("");
    try {
      await rpc(fn, { p_expected_version: state.version, ...args });
    } catch (e) {
      setError(errorMessage(e));
    }
    await refresh();
    setBusy(false);
  };
  return { busy, error, go };
}

export function HostControls({ state, refresh, busy, error, go }: {
  state: Clocked<HostState>;
  refresh: () => Promise<void>;
  busy: boolean;
  error: string;
  go: Go;
}) {
  const { status, version, current, next_period_number: period } = state;
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState("");
  const startDemo = async () => {
    setDemoBusy(true);
    setDemoError("");
    try {
      await rpc("demo_fill_session");
    } catch (e) {
      setDemoError(errorMessage(e));
    }
    await refresh();
    setDemoBusy(false);
  };
  const answering = status === "answering";
  const deadline = answering && current ? deadlineOf(state, current.deadline_at) : null;
  const remaining = useRemaining(deadline);
  const closesAt = deadline === null ? null : deadline + (current?.grace_ms ?? 0);

  // 締切と通信猶予が過ぎたら、自動で回答締切に進む。分布の表示は司会者の操作
  useEffect(() => {
    if (closesAt === null) return;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const close = async () => {
      try {
        await rpc("close_answering", { p_expected_version: version });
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
  }, [closesAt, version, refresh]);

  const question = state.questions.find((q) => q.id === current?.question_id);
  const hasNextPeriod = Boolean(question && state.questions.some((x) => x.period_number > question.period_number && !x.presented));
  const gaps = current?.answers.filter((a) => a.timing_gap) ?? [];
  const showQuestion = question && status !== "period_finished" && status !== "game_finished";

  const choosing = status === "waiting" || ((status === "result" || status === "period_finished") && period !== null && !state.ranking_pending);

  return (
    <section className="card flex flex-col gap-4 border-indigo-500" aria-label="進行">
      <h2 className="text-lg font-bold">進行: <span data-testid="status" className="text-indigo-300">{STATUS[status]}</span></h2>
      <ErrorText>{error || demoError}</ErrorText>
      {status === "waiting" && (
        <div className="flex flex-col gap-1 rounded-lg border border-amber-500/60 p-3">
          <button className="btn bg-amber-600 hover:bg-amber-500" disabled={busy || demoBusy || !state.quiz_id} onClick={startDemo}>
            デモモード開始（100人が参加した状態にする）
          </button>
          <p className="text-xs text-slate-300">
            {state.quiz_id ? "架空の参加者100人が入り、回答開始のあとに約85%正解・約8%無回答でばらけて回答します。リセットで消えます。" : "先に「使用するクイズ」を選んでください。"}
          </p>
        </div>
      )}
      {state.demo_count > 0 && status !== "waiting" && status !== "game_finished" && (
        <p className="text-sm text-amber-300">デモモード中（架空の参加者 {state.demo_count}人）</p>
      )}
      {showQuestion && <p className="text-xl font-bold break-words">{question.body || "（画像・映像のみ）"}</p>}

      {/* 次の操作は常に上に置き、結果が長くなっても位置が動かないようにする */}
      {status === "question_preview" && <button className="btn" disabled={busy} onClick={() => go("start_answering")}>回答開始</button>}
      {(answering || status === "answer_closed") && current && (
        <div className="flex items-end gap-8">
          <p>残り <strong className="text-6xl tabular-nums">{status === "answer_closed" ? 0 : remaining === null ? "–" : toSeconds(remaining)}</strong> 秒</p>
          <p>回答 <strong data-testid="answered" className="text-6xl tabular-nums">{current.answers.length}</strong> / {current.alive_count}人</p>
        </div>
      )}
      {status === "answer_closed" && (
        <button className="btn" disabled={busy} onClick={() => go("show_distribution")}>{question?.kind === "order" ? "ピリオドチャンピオンの答えを表示" : "分布を表示"}</button>
      )}
      {(status === "answer_closed" || status === "showing_distribution") && question?.correct_unset && (
        <CorrectPicker question={question} busy={busy} go={go} />
      )}
      {status === "showing_distribution" && (
        <button className="btn" disabled={busy || (question?.correct_unset && question.correct_answers.length === 0)} onClick={() => go("reveal_result")}>正解発表</button>
      )}
      {status === "result" && state.ranking_pending && !state.ranking_started && (
        <button className="btn bg-amber-600 hover:bg-amber-500" disabled={busy} onClick={() => go("start_ranking")}>
          {state.ranking?.kind === "fastest" ? "早押しベスト10を表示" : "早押しワースト10を表示"}
        </button>
      )}
      {status === "result" && state.ranking_pending && state.ranking_started && (
        <button className="btn bg-amber-600 hover:bg-amber-500" disabled={busy} onClick={() => go("reveal_ranking")}>
          {state.ranking?.kind === "fastest" ? "最速の人を発表" : "最遅の人を発表"}
        </button>
      )}
      {status === "result" && state.bonus_pending && (
        <button className="btn bg-amber-600 hover:bg-amber-500" disabled={busy} onClick={() => go("reveal_order_step")}>
          {bonusStepLabel(state.order_step, question?.choices.length ?? 4)}
        </button>
      )}
      {status === "result" && question?.kind === "order" && !state.bonus_pending && state.bonus?.champion_correct === false && !state.order_winners_shown && (
        <button className="btn bg-amber-600 hover:bg-amber-500" disabled={busy} onClick={() => go("reveal_order_winners")}>ほかの正解者全員を表示</button>
      )}
      {(status === "result" || status === "period_finished") && state.bonus_question_id && (
        <p className="rounded-lg bg-indigo-950 px-4 py-3 text-indigo-100">
          ボーナス問題（並べ替え）を出題できます。問題リストの「出題」を押してください。出さない場合は、そのまま次へ進めます。
        </p>
      )}
      {status === "result" && !state.ranking_pending && !state.bonus_pending && period === null && (
        <>
          <p className="rounded-lg bg-indigo-950 px-4 py-3 text-indigo-100">
            ピリオド {question?.period_number} は終了しました。{hasNextPeriod ? "次のピリオドの問題は、「ピリオドを終了」を押すと選べます。次のピリオドでは全員が復活します。" : "「ピリオドを終了」のあと、総合結果を発表できます。"}
          </p>
          <button className="btn" disabled={busy} onClick={() => go("finish_period")}>ピリオドを終了{hasNextPeriod ? "（次のピリオドへ）" : ""}</button>
        </>
      )}
      {status === "period_finished" && period === null && (
        <button className="btn" disabled={busy} onClick={() => {
          if (confirm("ゲームを終了して、総合結果を発表しますか？ 終了後は再開できません。")) void go("finish_game");
        }}>総合結果を発表</button>
      )}
      {choosing && (
        <p className="rounded-lg bg-indigo-950 px-4 py-3 text-indigo-100">
          {state.participants.length === 0 ? "参加者が入ると出題できます。" : status === "period_finished" ? `ピリオド ${period} の問題を、問題リストから選んで出題してください。全員が復活します。` : `問題リストから、ピリオド ${period} の次の問題を選んで出題してください。`}
        </p>
      )}

      {state.outcome?.period_ended && (
        <p className="rounded-lg bg-amber-400 px-4 py-2 font-bold break-all text-slate-950">
          {state.outcome.champion ? `ピリオドチャンピオン: ${state.outcome.champion.nickname}` : "ピリオドチャンピオンなし"}
        </p>
      )}
      {(status === "answer_closed" || status === "showing_distribution" || status === "result") && question && current && (
        <DistributionChart kind={question.kind} choices={question.choices} distribution={current.distribution} correct={status === "result" ? question.correct_answers : undefined} />
      )}
      {status === "result" && state.ranking && (
        <div className="max-h-64 overflow-y-auto" tabIndex={0} role="region" aria-label="押した順">
          <PressRanking ranking={{ ...state.ranking, pending: false }} />
        </div>
      )}
      {status === "result" && state.outcome && (
        <div className="max-h-48 overflow-y-auto" tabIndex={0} role="region" aria-label="この問題の失格者">
          <EliminatedList eliminated={state.outcome.eliminated} />
        </div>
      )}
      {showQuestion && gaps.length > 0 && (
        <p className="rounded-lg border border-amber-500 px-4 py-2 text-sm text-amber-200">
          ⚠ 計測の差が大きい回答（通信の遅れでも起こります）:{" "}
          {gaps.map((a) => `${a.nickname}（端末 ${(a.response_time_ms / 1000).toFixed(2)}秒 / サーバー ${(a.server_elapsed_ms / 1000).toFixed(2)}秒）`).join("、")}
        </p>
      )}
      {status === "game_finished" && state.final && state.final.revealed < state.final.top_count && (
        <button className="btn bg-amber-600 hover:bg-amber-500" disabled={busy} onClick={() => go("reveal_final_next")}>
          {state.final.top_count - state.final.revealed}位を表示
        </button>
      )}
      {status === "result" && question?.kind === "order" && state.bonus?.champion_correct !== undefined && (
        <p data-testid="host-champion-verdict" className="font-bold">
          ピリオドチャンピオン: <span className={state.bonus.champion_correct ? "text-emerald-300" : "text-rose-300"}>{state.bonus.champion_correct ? "正解" : "不正解"}</span>
        </p>
      )}
      {status === "result" && question?.kind === "order" && question.choices.some((c) => c.note) && (
        <ul className="rounded-lg bg-slate-900 px-3 py-2 text-sm">
          {question.correct_answers.map((id, i) => {
            const c = question.choices.find((x) => x.id === id);
            return c?.note ? <li key={id}>{i + 1}番目（{c.text || "画像"}）: {c.note}</li> : null;
          })}
        </ul>
      )}
      {state.bonus?.order_winners && status === "result" && (
        <p className="text-sm text-slate-300">ほかの正解者（回答順）: {state.bonus.order_winners.map((w) => w.nickname).join("、") || "なし"}</p>
      )}
      {state.final && (
        <div className="max-h-[60vh] overflow-y-auto" tabIndex={0} role="region" aria-label="総合順位">
          <RankingTable final={state.final} />
        </div>
      )}
    </section>
  );
}

/** 正解を後で決める問題は、回答の締切後に、司会者が正解を選ぶ（複数正解の問題は、複数選んで決定する）。 */
function CorrectPicker({ question, busy, go }: { question: HostState["questions"][number]; busy: boolean; go: Go }) {
  const chosen = question.correct_answers;
  const [picked, setPicked] = useState<string[]>([]);
  const multiple = Boolean(question.multiple);
  const on = multiple ? picked : chosen;
  return (
    <div data-testid="correct-picker" className="flex flex-col gap-2 rounded-lg border border-sky-500 p-3">
      <p className="font-bold text-sky-200">
        {chosen.length === 0 ? `正解を選んでください${multiple ? "（複数選べます）" : ""}（選ぶまで正解発表できません）` : "正解を選びました（正解発表の前なら変更できます）"}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {question.choices.map((c, i) => (
          <button key={c.id} className={`btn-sub text-left ${on.includes(c.id) ? "border-emerald-400 bg-emerald-900" : ""}`} aria-pressed={on.includes(c.id)}
            disabled={busy} onClick={() => (multiple ? setPicked((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id])) : go("set_correct_answers", { p_ids: [c.id] }))}>
            {i + 1}. {c.text || (c.media?.kind === "video" ? "（映像）" : "（画像）")}
          </button>
        ))}
      </div>
      {multiple && <button className="btn" disabled={busy || picked.length === 0} onClick={() => go("set_correct_answers", { p_ids: picked })}>この{picked.length}つを正解にする</button>}
    </div>
  );
}

/** 正解の公開は、1番目 → 2番目 → 3・4番目（残り）の順。 */
function bonusStepLabel(step: number, n: number) {
  const total = Math.min(3, n);
  if (step + 1 >= total) return total === 2 ? "2番目の正解を表示" : `3番目${n > 3 ? "以降" : ""}の正解を表示`;
  return `${step + 1}番目の正解を表示`;
}
