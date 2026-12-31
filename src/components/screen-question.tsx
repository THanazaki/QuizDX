"use client";

import { choiceLabel, multipleNotice, shortLimitNotice } from "@/lib/choices";
import type { SessionQuestion, SessionState } from "@/lib/types";
import type { Clocked } from "@/lib/use-session-state";
import { deadlineOf, toSeconds, useRemaining } from "@/lib/use-remaining";
import { useEffect, useState } from "react";
import { EliminatedList, PressRanking, REASON } from "./results";
import { MediaView } from "./media";
import { useFinalShown } from "./play-question";
import { ScreenPeriodEnd } from "./screen-results";

export function ScreenQuestion({ state, question: q }: { state: Clocked<SessionState>; question: SessionQuestion }) {
  const showChoices = ["answering", "answer_closed", "showing_distribution", "result"].includes(state.status);
  const maxCount = Math.max(1, ...(q.distribution?.map((d) => d.count) ?? [1]));
  const remaining = useRemaining(state.status === "answering" ? deadlineOf(state, q.deadline_at) : null);
  const finalShown = useFinalShown(state, q);
  const notice = shortLimitNotice(q.time_limit_seconds);
  const multi = multipleNotice(q);
  const bonus = q.kind === "order";
  if (state.status === "period_finished") {
    return <ScreenPeriodEnd period={q.period_number} champion={state.outcome?.champion ?? null} />;
  }
  // 押した順は、問題とは別の画面に出す
  if (state.status === "result" && state.ranking && state.outcome) return <ScreenRanking state={state} question={q} />;
  const many = (q.choices?.length ?? 0) > 4;
  return (
    <main className="flex min-h-dvh flex-col gap-[1.8vh] p-[3vh]">
      <header className="flex items-center justify-between text-[3.5vh] text-slate-300">
        <span>ピリオド {q.period_number}・第{q.number}問</span>
        <span>生存 <strong data-testid="alive-count" className="text-white">{state.alive_count}</strong> 人</span>
      </header>
      <h1 className={`font-bold break-words ${state.status === "question_preview" ? "my-auto text-center text-[9vh] leading-tight" : "text-[5.5vh] leading-tight"}`}>
        {q.body}
      </h1>
      {q.media && <MediaView media={q.media} className={`mx-auto min-h-0 w-auto max-w-full rounded-2xl object-contain ${state.status === "question_preview" ? "max-h-[50vh]" : "max-h-[30vh]"}`} />}
      {bonus && <p data-testid="bonus-flag" className="mx-auto rounded-2xl bg-indigo-700 px-[4vh] py-[1vh] text-[4.5vh] font-bold">ボーナス問題（全員参加）</p>}
      {multi && <p data-testid="multi-notice" className="mx-auto rounded-2xl bg-sky-700 px-[4vh] py-[1vh] text-[5vh] font-bold">{multi}</p>}
      {notice && state.status !== "result" && <p data-testid="short-limit" className="mx-auto rounded-2xl bg-amber-400 px-[4vh] py-[1vh] text-[5vh] font-bold text-slate-950">{notice}</p>}
      {finalShown && state.status !== "result" && <p data-testid="final-flag" className="reveal mx-auto rounded-2xl bg-amber-500 px-[4vh] py-[1vh] text-[5vh] font-bold text-slate-950">ピリオド最終問題！</p>}
      {showChoices && (
        <>
          <p role="timer" className={`text-center text-[10vh] leading-none font-bold tabular-nums ${remaining !== null && remaining <= 5000 ? "text-amber-400" : ""}`}>
            {state.status === "answering" ? (remaining === null ? "" : toSeconds(remaining)) : 0}
          </p>
          <p data-testid="answered" className="text-center text-[4vh]">回答 <strong className="tabular-nums text-[5vh]">{q.answer_count ?? 0}</strong> 人 / {bonus ? `全員 ${state.participant_count}` : `生存 ${state.alive_count}`} 人</p>
          {q.kind === "order" && <p className="mt-auto text-center text-[4vh] font-bold text-amber-300">正しい順番に並べ替えてください</p>}
          {/* 分布と正解は、回答中と同じ選択肢の上に重ねる（画面は切り替えない） */}
          <ol className={`mt-auto grid gap-[2vh] text-[4vh] ${many ? "grid-cols-3" : "grid-cols-2"}`}>
            {q.choices?.map((c, i) => {
              const count = q.kind === "order" ? null : q.distribution?.find((d) => d.choice_id === c.id)?.count ?? 0;
              const isCorrect = q.kind !== "order" && Boolean(q.correct_answers?.includes(c.id));
              const judged = q.correct_answers !== undefined && q.kind !== "order";
              return (
                <li key={c.id} data-testid={q.distribution && q.kind !== "order" ? `choice-${c.id}` : undefined}
                  className={`relative flex flex-col items-center gap-[1vh] overflow-hidden rounded-2xl px-[3vh] py-[1.2vh] break-all transition-colors duration-500 ${
                    judged ? (isCorrect ? "bg-emerald-800 ring-[0.6vh] ring-emerald-400" : "bg-slate-800 opacity-50") : "bg-slate-800"}`}>
                  {c.media && <MediaView media={c.media} className={`w-full rounded-xl object-contain ${many ? "max-h-[12vh]" : "max-h-[16vh]"}`} />}
                  <span>{choiceLabel(q.kind, i)}.{c.text && ` ${c.text}`}</span>
                  {count !== null && q.distribution && (
                    <>
                      <strong className="pop tabular-nums text-[5vh]">{count}人{isCorrect && <span className="ml-[1vh] text-emerald-300">✓ 正解</span>}</strong>
                      <span aria-hidden className={`absolute inset-x-0 bottom-0 h-[1vh] origin-left transition-transform duration-700 ${isCorrect ? "bg-emerald-400" : "bg-indigo-500"}`}
                        style={{ transform: `scaleX(${count / maxCount})` }} />
                    </>
                  )}
                </li>
              );
            })}
          </ol>
          {bonus && <BonusPanel state={state} question={q} />}
          {/* 複数正解の問題は、分布は通常どおり出し、正解発表のあとに正解した人数を出す */}
          {q.multiple && state.status === "result" && q.correct_count !== undefined && (
            <p data-testid="correct-people" className="pop text-center text-[6vh] font-bold text-emerald-300">正解：{q.correct_count}人</p>
          )}
        </>
      )}
      {state.status === "result" && !bonus && state.outcome && !state.outcome.pending && (
        <p data-testid="eliminated" className="text-center text-[3vh] text-rose-300">
          失格 {state.outcome.eliminated.length}人
          {(["wrong", "no_answer", "slowest"] as const).map((r) => ({ r, n: state.outcome!.eliminated.filter((e) => e.reason === r).length }))
            .filter((x) => x.n > 0).map((x) => `　${REASON[x.r]} ${x.n}人`).join("")}
        </p>
      )}
      {state.status === "result" && !bonus && (
        <footer className="reveal flex items-center justify-between gap-[2vh] text-[3.5vh]" style={{ animationDelay: "1.6s" }}>
          <span>正解者 <strong>{q.correct_count}</strong> 人 / 回答 {q.answer_count} 人</span>
          {q.is_final_of_period && <strong className="rounded-xl bg-amber-400 px-[3vh] py-[1vh] text-slate-950">この問題がピリオド最終問題でした！</strong>}
          {state.outcome?.period_ended && !state.outcome.pending && !q.is_final_of_period && (
            <strong className="rounded-xl bg-amber-400 px-[3vh] py-[1vh] text-slate-950">
              {state.alive_count === 1 ? "生存者が1人になりました！" : "生存者がいなくなりました"}
            </strong>
          )}
        </footer>
      )}
    </main>
  );
}

/** 正解発表のあと、司会者の操作で出す押した順の専用画面。 */
function ScreenRanking({ state, question: q }: { state: SessionState; question: SessionQuestion }) {
  const ranking = state.ranking!;
  const outcome = state.outcome!;
  // 最遅の人は、左の押した順に出てから、少し遅れて右の失格者にも出す
  const [lateShown, setLateShown] = useState(false);
  useEffect(() => {
    if (ranking.pending) return;
    const t = setTimeout(() => setLateShown(true), 1800);
    return () => clearTimeout(t);
  }, [ranking.pending]);
  const late = lateShown && !ranking.pending;
  const eliminated = late ? outcome.eliminated : outcome.eliminated.filter((e) => e.reason !== "slowest");
  return (
    <main className="flex min-h-dvh flex-col gap-[3vh] p-[4vh]">
      <header className="flex items-center justify-between text-[3.5vh] text-slate-300">
        <span>ピリオド {q.period_number}・第{q.number}問の結果</span>
        <span>生存 <strong data-testid="alive-count" className="text-white">{state.alive_count}</strong> 人</span>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[3fr_2fr] gap-[4vh]">
        <div className="text-[3.6vh]"><PressRanking ranking={ranking} /></div>
        <div className="flex flex-col gap-[3vh] text-[3vh]">
          <EliminatedList eliminated={eliminated} limit={eliminated.length > 12 ? 3 : undefined} />
        </div>
      </div>
      <footer className="reveal flex items-center justify-between gap-[2vh] text-[3.5vh]">
        <span>正解者 <strong>{q.correct_count}</strong> 人 / 回答 {q.answer_count} 人</span>
        {q.is_final_of_period && <strong className="rounded-xl bg-amber-400 px-[3vh] py-[1vh] text-slate-950">この問題がピリオド最終問題でした！</strong>}
        {late && outcome.period_ended && !outcome.pending && !q.is_final_of_period && (
          <strong className="rounded-xl bg-amber-400 px-[3vh] py-[1vh] text-slate-950">
            {state.alive_count === 1 ? "生存者が1人になりました！" : "生存者がいなくなりました"}
          </strong>
        )}
      </footer>
    </main>
  );
}

/** ボーナス（並べ替え）: チャンピオンの答え → 正解を1番目・2番目・3/4番目の順に公開 → ほかの正解者。 */
function BonusPanel({ state, question: q }: { state: SessionState; question: SessionQuestion }) {
  const choices = q.choices ?? [];
  const champ = q.champion_answer;
  const text = (id: string) => {
    const i = choices.findIndex((c) => c.id === id);
    return `${choiceLabel("order", i)}. ${choices[i]?.text ?? ""}`;
  };
  if (state.status === "answer_closed" || state.status === "answering" || !champ) return null;
  const revealed = q.correct_answers ?? [];
  const step = q.order_step ?? 0;
  const total = q.order_total ?? 3;
  return (
    <div className="flex flex-col gap-[1.5vh] text-[3.6vh]">
      <p data-testid="champion-answer" className="text-center">
        👑 ピリオドチャンピオン <strong className="text-amber-300">{champ.nickname}</strong> の答え:{" "}
        {champ.answered ? (
          <strong data-testid="champion-order">
            {champ.selected.map((id, i) => {
              const mark = state.status !== "result" || revealed[i] === undefined ? "" : revealed[i] === id ? " ✓" : " ✗";
              return (
                <span key={id}>
                  {i > 0 && " → "}
                  {choiceLabel("order", choices.findIndex((c) => c.id === id))}
                  <span className={mark === " ✓" ? "text-emerald-300" : "text-rose-400"}>{mark}</span>
                </span>
              );
            })}
          </strong>
        ) : <strong>未回答</strong>}
      </p>
      {state.status === "result" && (
        <>
          <ol data-testid="order-slots" className="grid grid-cols-2 gap-x-[4vh] gap-y-[1vh]">
            {choices.map((_, i) => (
              <li key={i} className={revealed[i] ? "reveal font-bold text-emerald-300" : "text-slate-500"}>
                {i + 1}番目: {revealed[i] ? text(revealed[i]) : "？"}
                {revealed[i] && q.choice_notes?.[revealed[i]] && (
                  <span data-testid="choice-note" className="reveal block text-[2.8vh] font-normal text-slate-200">{q.choice_notes[revealed[i]]}</span>
                )}
              </li>
            ))}
          </ol>
          {step >= total && q.champion_correct !== undefined && (
            <p data-testid="champion-verdict" className="reveal text-center text-[5vh] font-bold">
              {q.champion_correct ? "👑 チャンピオンは正解！" : "チャンピオンは不正解…"}
            </p>
          )}
          {q.order_winners && (
            <p data-testid="order-winners" className="reveal text-center">
              正解者（回答順）: {q.order_winners.length === 0 ? "なし" : q.order_winners.slice(0, 10).map((w) => w.nickname).join("、")}
              {q.order_winners.length > 10 && ` ほか${q.order_winners.length - 10}人`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
