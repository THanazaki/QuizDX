"use client";

import { choiceLabel, shortLimitNotice } from "@/lib/choices";
import type { SessionQuestion, SessionState } from "@/lib/types";
import type { Clocked } from "@/lib/use-session-state";
import { deadlineOf, toSeconds, useRemaining } from "@/lib/use-remaining";
import { useEffect, useState } from "react";
import { EliminatedList, PressRanking } from "./results";
import { MediaView } from "./media";
import { useFinalShown } from "./play-question";
import { ScreenPeriodEnd } from "./screen-results";
import { DistributionChart } from "./distribution-chart";

export function ScreenQuestion({ state, question: q }: { state: Clocked<SessionState>; question: SessionQuestion }) {
  const answering = state.status === "answering" || state.status === "answer_closed";
  const remaining = useRemaining(state.status === "answering" ? deadlineOf(state, q.deadline_at) : null);
  const finalShown = useFinalShown(state, q);
  const notice = shortLimitNotice(q.time_limit_seconds);
  if (state.status === "period_finished") {
    return <ScreenPeriodEnd period={q.period_number} champion={state.outcome?.champion ?? null} />;
  }
  // 押した順は、問題とは別の画面に出す
  if (state.status === "result" && state.ranking && state.outcome) return <ScreenRanking state={state} question={q} />;
  const many = (q.choices?.length ?? 0) > 4;
  return (
    <main className="flex min-h-dvh flex-col gap-[3vh] p-[4vh]">
      <header className="flex items-center justify-between text-[3.5vh] text-slate-300">
        <span>ピリオド {q.period_number}・第{q.number}問</span>
        <span>生存 <strong data-testid="alive-count" className="text-white">{state.alive_count}</strong> 人</span>
      </header>
      <h1 className={`font-bold break-words ${state.status === "question_preview" ? "my-auto text-center text-[9vh] leading-tight" : "text-[5.5vh] leading-tight"}`}>
        {q.body}
      </h1>
      {q.media && <MediaView media={q.media} className={`mx-auto min-h-0 w-auto max-w-full rounded-2xl object-contain ${state.status === "question_preview" ? "max-h-[50vh]" : "max-h-[30vh]"}`} />}
      {notice && state.status !== "result" && <p data-testid="short-limit" className="mx-auto rounded-2xl bg-amber-400 px-[4vh] py-[1vh] text-[5vh] font-bold text-slate-950">{notice}</p>}
      {finalShown && state.status !== "result" && <p data-testid="final-flag" className="reveal mx-auto rounded-2xl bg-amber-500 px-[4vh] py-[1vh] text-[5vh] font-bold text-slate-950">ピリオド最終問題！</p>}
      {answering && (
        <>
          <p role="timer" className={`text-center text-[18vh] leading-none font-bold tabular-nums ${remaining !== null && remaining <= 5000 ? "text-amber-400" : ""}`}>
            {state.status === "answer_closed" ? 0 : remaining === null ? "" : toSeconds(remaining)}
          </p>
          <p data-testid="answered" className="text-center text-[5vh]">回答 <strong className="tabular-nums text-[7vh]">{q.answer_count ?? 0}</strong> 人 / 生存 {state.alive_count} 人</p>
          {q.kind === "order" && <p className="mt-auto text-center text-[4vh] font-bold text-amber-300">正しい順番に並べ替えてください</p>}
          <ol className={`mt-auto grid gap-[2vh] text-[4vh] ${many ? "grid-cols-3" : "grid-cols-2"}`}>
            {q.choices?.map((c, i) => (
              <li key={c.id} className="flex flex-col items-center gap-[1vh] rounded-2xl bg-slate-800 px-[3vh] py-[2vh] break-all">
                {c.media && <MediaView media={c.media} className={`w-full rounded-xl object-contain ${many ? "max-h-[14vh]" : "max-h-[20vh]"}`} />}
                <span>{choiceLabel(q.kind, i)}.{c.text && ` ${c.text}`}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {q.distribution && q.choices && (
        <div className={state.status === "result" ? "text-[2.2vh]" : "my-auto text-[4.5vh]"}>
          <DistributionChart kind={q.kind} choices={q.choices} distribution={q.distribution} correct={q.correct_answers} />
        </div>
      )}
      {state.status === "result" && state.outcome && !state.outcome.pending && (
        <div className="my-auto text-[3vh]">
          <EliminatedList eliminated={state.outcome.eliminated} limit={state.outcome.eliminated.length > 12 ? 3 : undefined} />
        </div>
      )}
      {state.status === "result" && (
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
