"use client";

import { useEffect, useRef, useState } from "react";
import { answerText, choiceLabel, multipleNotice, orderLabel, shortLimitNotice } from "@/lib/choices";
import { errorMessage, isRejected } from "@/lib/errors";
import { rpc } from "@/lib/supabase/client";
import type { FinalResult, SessionQuestion, SessionState } from "@/lib/types";
import type { Clocked } from "@/lib/use-session-state";
import { deadlineOf, toSeconds, useReached, useRemaining } from "@/lib/use-remaining";
import { MediaView } from "./media";
import { REASON } from "./results";
import { ErrorText } from "./ui";

type Props = {
  state: Clocked<SessionState>;
  question: SessionQuestion;
  me: NonNullable<SessionState["me"]>;
  reloaded: boolean;
  refresh: () => Promise<void>;
};

const STANDING = {
  alive: ["生存中", "bg-emerald-700"],
  eliminated: ["失格（観戦中）", "bg-rose-800"],
  spectator: ["観戦中（次のピリオドから参加）", "bg-slate-700"],
} as const;

/** 最終問題かどうかは、タイマーが0になって2秒後に表示する。 */
export const FINAL_REVEAL_DELAY_MS = 2000;
export function useFinalShown(state: Clocked<SessionState>, q: SessionQuestion) {
  const reached = useReached(deadlineOf(state, q.deadline_at), FINAL_REVEAL_DELAY_MS);
  return Boolean(q.is_final_of_period) && (reached || state.status === "result" || state.status === "period_finished");
}

export function PlayQuestion({ state, question: q, me, reloaded, refresh }: Props) {
  const [label, color] = STANDING[me.standing];
  const finalShown = useFinalShown(state, q);
  const notice = shortLimitNotice(q.time_limit_seconds);
  const multi = multipleNotice(q);
  const bonus = q.kind === "order";
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col gap-5 p-4">
      <header className="flex items-center justify-between gap-3">
        <span className="truncate font-bold">{me.nickname}</span>
        <span data-testid="standing" className={`shrink-0 rounded-full px-3 py-1 text-sm font-bold ${color}`}>{label}</span>
      </header>
      {state.status === "period_finished" ? (
        <div className="my-auto flex flex-col gap-5 text-center">
          <p className="text-2xl font-bold">ピリオド {q.period_number} 終了</p>
          <ChampionLine outcome={state.outcome} me={me} />
        </div>
      ) : (
        <>
          <p className="text-sm text-slate-400">ピリオド {q.period_number}・第{q.number}問</p>
          {q.body && <h1 className="text-xl font-bold break-words">{q.body}</h1>}
          {q.media && <MediaView media={q.media} className="max-h-[40dvh] w-full rounded-xl object-contain" />}
          {bonus && <p data-testid="bonus-flag" className="rounded-xl bg-indigo-700 px-4 py-2 text-center font-bold">ボーナス問題（全員参加・成績には含まれません）</p>}
          {multi && <p data-testid="multi-notice" className="rounded-xl bg-sky-700 px-4 py-2 text-center text-xl font-bold">{multi}。すべて選んでください</p>}
          {notice && <p data-testid="short-limit" className="rounded-xl bg-amber-400 px-4 py-2 text-center text-xl font-bold text-slate-950">{notice}</p>}
          {finalShown && state.status !== "result" && <p data-testid="final-flag" className="reveal rounded-xl bg-amber-500 px-4 py-2 text-center font-bold text-slate-950">ピリオド最終問題です！</p>}
          {state.status === "question_preview" && <p className="my-auto text-center text-lg text-slate-300">まもなく回答開始です</p>}
          {(state.status === "answering" || state.status === "answer_closed") && <AnswerPanel state={state} question={q} canAnswer={me.standing === "alive" || bonus} reloaded={reloaded} refresh={refresh} />}
          {(state.status === "showing_distribution" || state.status === "result") && (bonus ? <BonusOutcome question={q} me={me} status={state.status} /> : <Outcome state={state} question={q} me={me} />)}
        </>
      )}
    </main>
  );
}

function AnswerPanel({ state, question: q, canAnswer, reloaded, refresh }: Omit<Props, "me"> & { canAnswer: boolean }) {
  const shownAt = useRef<number | null>(null);
  const tapped = useRef(false);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [order, setOrder] = useState<string[]>([]); // 並べ替えで、送信前に選んだ順番
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const deadline = deadlineOf(state, q.deadline_at);
  const remaining = useRemaining(deadline);

  // 選択肢が実際に描画された後を計測の起点にする。リロード後は起点を失っているため計測しない
  // 選択肢に画像・映像があるときは、すべて読み込めてから起点にする
  const mediaTotal = q.choices?.filter((c) => c.media).length ?? 0;
  const [mediaReady, setMediaReady] = useState(0);
  const ready = mediaReady >= mediaTotal;
  useEffect(() => {
    if (reloaded || !ready) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        shownAt.current ??= performance.now();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [reloaded, ready]);

  async function answer(choiceIds: string[]) {
    const now = performance.now();
    if (tapped.current || deadline === null || now >= deadline) return;
    tapped.current = true;
    const elapsed = shownAt.current === null ? null : Math.round(now - shownAt.current);
    setPicked(choiceIds);
    setError("");
    const giveUp = deadline + (q.grace_ms ?? 0);
    for (;;) {
      try {
        const r = await rpc<{ selected: string[] }>("submit_answer", {
          p_question_id: q.id, p_selected: choiceIds, p_client_elapsed_ms: elapsed,
        });
        setPicked(r.selected);
        setSaved(true);
        void refresh();
        return;
      } catch (e) {
        // 通信エラーのときだけ、同じ計測値のまま再送する
        if (isRejected(e) || performance.now() >= giveUp) {
          setPicked(null);
          setError(errorMessage(e));
          return;
        }
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
      }
    }
  }

  const selected = q.my_answer?.selected ?? picked;
  const done = saved || Boolean(q.my_answer);
  const closed = remaining !== null && remaining <= 0;
  const ordering = q.kind === "order";
  const multiple = Boolean(q.multiple);
  const picking = ordering || multiple; // 選んでから「回答する」で送る（最後にボタンを押した時刻が回答時間）
  const locked = !canAnswer || Boolean(selected) || closed;
  const tap = (id: string) => {
    if (!picking) return void answer([id]);
    setOrder((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));
  };
  return (
    <>
      <p role="timer" className="text-center text-5xl font-bold tabular-nums">{remaining === null ? "" : toSeconds(remaining)}</p>
      {ordering && <p className="text-center font-bold text-amber-300">正しい順番にタップしてください</p>}
      {multiple && <p className="text-center font-bold text-sky-300">正解をすべて選んで「回答する」を押してください</p>}
      <div className={`grid gap-3 ${mediaTotal > 0 ? "grid-cols-2" : "grid-cols-1"}`}>
        {q.choices?.map((c, i) => {
          const shown = selected ?? (picking ? order : []);
          const mine = shown.includes(c.id);
          return (
            <button key={c.id} disabled={locked} aria-pressed={mine} onClick={() => tap(c.id)}
              className={`min-h-18 touch-manipulation rounded-2xl border-2 px-5 py-3 text-left text-lg font-bold break-all ${mine ? "border-white bg-indigo-600" : "border-slate-600 bg-slate-800 active:bg-indigo-700 disabled:opacity-50"}`}>
              {c.media && <MediaView media={c.media} onReady={() => setMediaReady((n) => n + 1)} className="mb-2 max-h-40 w-full rounded-lg object-contain" />}
              {choiceLabel(q.kind, i)}.{c.text && ` ${c.text}`}
              {ordering && mine && <span className="float-right rounded-full bg-white px-3 text-slate-950">{shown.indexOf(c.id) + 1}番目</span>}
            </button>
          );
        })}
      </div>
      {ordering && (
        <>
          <p className="min-h-6 text-center text-lg font-bold">{orderLabel(q.choices ?? [], selected ?? order)}</p>
          <button className="btn" disabled={locked || order.length !== q.choices?.length} onClick={() => answer(order)}>この順番で回答する</button>
        </>
      )}
      {multiple && <button className="btn" disabled={locked || order.length === 0} onClick={() => answer(order)}>回答する</button>}
      <ErrorText>{error}</ErrorText>
      <p role="status" className="text-center text-slate-300">
        {!canAnswer ? "この問題には回答できません" : done ? "回答を受け付けました" : selected ? "送信中…" : closed ? "受付を終了しました" : picking ? "もう一度タップすると取り消せます" : "タップした時点で確定します"}
      </p>
    </>
  );
}

function ChampionLine({ outcome, me }: Pick<SessionState, "outcome"> & Pick<Props, "me">) {
  if (!outcome?.period_ended || outcome.pending) return null;
  if (!outcome.champion) return <p className="text-lg font-bold">チャンピオンなし</p>;
  if (outcome.champion.entry_id === me.entry_id) {
    return <p data-testid="champion" className="reveal rounded-2xl bg-amber-400 px-4 py-5 text-2xl font-bold text-slate-950">👑 あなたがピリオドチャンピオンです！</p>;
  }
  return <p data-testid="champion" className="text-lg">ピリオドチャンピオン: <strong className="break-all text-amber-300">{outcome.champion.nickname}</strong></p>;
}

function Outcome({ state, question: q, me }: { state: SessionState; question: SessionQuestion; me: Props["me"] }) {
  const text = (ids?: string[]) => answerText(q.kind, q.choices, ids);
  const revealed = state.status === "result";
  const eliminated = state.outcome?.eliminated.find((e) => e.entry_id === me.entry_id);
  // 前の問題までに失格した人と途中参加の人は、この問題には参加していない
  const played = me.standing === "alive" || Boolean(eliminated);
  return (
    <div className="my-auto flex flex-col gap-4 text-center">
      {played && revealed && (
        <div data-testid="outcome" className={`reveal rounded-2xl px-4 py-6 ${eliminated ? "bg-rose-800" : state.outcome?.pending ? "bg-slate-700" : "bg-emerald-700"}`}>
          <p className="text-4xl font-bold">{q.my_correct ? "○ 正解" : q.my_answer ? "× 不正解" : "未回答"}</p>
          <p className="mt-3 text-lg font-bold">
            {eliminated ? `失格（${REASON[eliminated.reason]}）` : state.outcome?.pending ? "結果の発表をお待ちください" : "生き残りました！"}
          </p>
        </div>
      )}
      {!played && <p className="text-lg text-slate-300">観戦中です</p>}
      {played && (
        <p>
          あなたの回答: <strong>{text(q.my_answer?.selected) || "なし"}</strong>
          {q.my_answer && `（${(q.my_answer.response_time_ms / 1000).toFixed(2)}秒）`}
        </p>
      )}
      {revealed ? <p>正解: <strong className="text-emerald-300">{text(q.correct_answers)}</strong></p> : <p className="text-lg">正解発表をお待ちください</p>}
      {q.is_final_of_period && <p className="font-bold text-amber-300">ピリオド最終問題でした！</p>}
      <ChampionLine outcome={state.outcome} me={me} />
    </div>
  );
}

export function PlayFinal({ final, me }: { final: FinalResult; me: Props["me"] }) {
  const mine = final.ranking.find((r) => r.entry_id === me.entry_id);
  const winners = final.ranking.filter((r) => r.rank === 1 && r.correct_count > 0);
  const complete = final.revealed >= final.top_count;
  if (!mine && !complete) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-6 p-6 text-center">
        <h1 className="text-xl font-bold">総合結果</h1>
        <p className="break-all">{me.nickname}</p>
        <p data-testid="my-rank" className="text-3xl font-bold">順位の発表をお待ちください</p>
      </main>
    );
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-6 p-6 text-center">
      <h1 className="text-xl font-bold">総合結果</h1>
      {mine?.rank === 1 && mine.correct_count > 0 && complete && <p className="reveal w-full rounded-2xl bg-amber-400 px-4 py-6 text-3xl font-bold text-slate-950">🏆 {winners.length > 1 ? "同時優勝" : "総合優勝"}！</p>}
      <div className="card w-full">
        <p className="break-all">{me.nickname}</p>
        <p data-testid="my-rank" className="text-5xl font-bold">{mine ? `${mine.rank}位` : "順位なし"}</p>
        <p className="mt-2 text-slate-300">{mine ? `正解 ${mine.correct_count}問${mine.correct_count > 0 ? `・合計 ${(mine.total_ms / 1000).toFixed(2)}秒` : ""}` : ""}</p>
      </div>
      {complete && <p>総合優勝: <strong className="break-all text-amber-300">{winners.map((w) => w.nickname).join("、") || "なし"}</strong></p>}
    </main>
  );
}

/** ボーナス（並べ替え）の、チャンピオンの答えと、司会者の操作で先頭から公開される正解。 */
function BonusOutcome({ question: q, me, status }: { question: SessionQuestion; me: Props["me"]; status: SessionState["status"] }) {
  const choices = q.choices ?? [];
  const label = (id: string) => `${choiceLabel("order", choices.findIndex((c) => c.id === id))}. ${choices.find((c) => c.id === id)?.text || ""}`;
  const revealed = q.correct_answers ?? [];
  const complete = q.my_correct !== undefined;
  return (
    <div data-testid="bonus-outcome" className="my-auto flex flex-col gap-4 text-center">
      {q.champion_answer && (
        <p>ピリオドチャンピオン <strong className="break-all text-amber-300">{q.champion_answer.nickname}</strong> の答え:{" "}
          <strong>{q.champion_answer.answered ? orderLabel(choices, q.champion_answer.selected) : "未回答"}</strong></p>
      )}
      <p>あなたの回答: <strong>{answerText("order", choices, q.my_answer?.selected) || "なし"}</strong></p>
      {status === "showing_distribution" && <p className="text-lg">正解発表をお待ちください</p>}
      {status === "result" && (
        <ol className="flex flex-col gap-1 text-left">
          {Array.from({ length: choices.length }, (_, i) => (
            <li key={i}>{i + 1}番目: <strong className="text-emerald-300">{revealed[i] ? label(revealed[i]) : "？"}</strong>
              {revealed[i] && q.choice_notes?.[revealed[i]] && <span data-testid="choice-note" className="block text-sm text-slate-300">{q.choice_notes[revealed[i]]}</span>}
            </li>
          ))}
        </ol>
      )}
      {q.champion_correct !== undefined && (
        <p data-testid="bonus-champion">ピリオドチャンピオンは <strong className={q.champion_correct ? "text-emerald-300" : "text-rose-300"}>{q.champion_correct ? "正解" : "不正解"}</strong></p>
      )}
      {complete && (
        <p data-testid="bonus-result" className={`reveal rounded-2xl px-4 py-5 text-3xl font-bold ${q.my_correct ? "bg-emerald-700" : "bg-slate-700"}`}>
          {q.my_correct ? "○ 正解！" : q.my_answer ? "× 不正解" : "未回答"}
          <span className="block text-base font-normal">（ボーナス問題です。{me.nickname} さんの成績には含まれません）</span>
        </p>
      )}
      {q.order_winners && q.order_winners.length > 0 && (
        <p className="text-sm text-slate-300">正解者: {q.order_winners.map((w) => w.nickname).join("、")}</p>
      )}
    </div>
  );
}
