"use client";

import { choiceLabel } from "@/lib/choices";
import type { SessionQuestion, SessionState } from "@/lib/types";
import type { Clocked } from "@/lib/use-session-state";
import { deadlineOf, toSeconds, useRemaining } from "@/lib/use-remaining";
import { EliminatedList, PressRanking } from "./results";
import { ScreenPeriodEnd } from "./screen-results";
import { DistributionChart } from "./distribution-chart";

export function ScreenQuestion({ state, question: q }: { state: Clocked<SessionState>; question: SessionQuestion }) {
  const answering = state.status === "answering" || state.status === "answer_closed";
  const remaining = useRemaining(state.status === "answering" ? deadlineOf(state, q.deadline_at) : null);
  if (state.status === "period_finished") {
    return <ScreenPeriodEnd period={q.period_number} champion={state.outcome?.champion ?? null} />;
  }
  return (
    <main className="flex min-h-dvh flex-col gap-[3vh] p-[4vh]">
      <header className="flex items-center justify-between text-[3.5vh] text-slate-300">
        <span>ピリオド {q.period_number}・第{q.number}問</span>
        <span>生存 <strong data-testid="alive-count" className="text-white">{state.alive_count}</strong> 人</span>
      </header>
      <h1 className={`font-bold break-words ${state.status === "question_preview" ? "my-auto text-center text-[9vh] leading-tight" : "text-[5.5vh] leading-tight"}`}>
        {q.body}
      </h1>
      {answering && (
        <>
          <p role="timer" className={`text-center text-[18vh] leading-none font-bold tabular-nums ${remaining !== null && remaining <= 5000 ? "text-amber-400" : ""}`}>
            {state.status === "answer_closed" ? 0 : remaining === null ? "" : toSeconds(remaining)}
          </p>
          <p data-testid="answered" className="text-center text-[5vh]">回答 <strong className="tabular-nums text-[7vh]">{q.answer_count ?? 0}</strong> 人 / 生存 {state.alive_count} 人</p>
          {q.kind === "order" && <p className="mt-auto text-center text-[4vh] font-bold text-amber-300">正しい順番に並べ替えてください</p>}
          <ol className="mt-auto grid grid-cols-2 gap-[2vh] text-[4vh]">
            {q.choices?.map((c, i) => <li key={c.id} className="rounded-2xl bg-slate-800 px-[3vh] py-[2vh] break-all">{choiceLabel(q.kind, i)}. {c.text}</li>)}
          </ol>
        </>
      )}
      {q.distribution && q.choices && (
        <div className={state.status === "result" ? "text-[2.2vh]" : "my-auto text-[4.5vh]"}>
          <DistributionChart kind={q.kind} choices={q.choices} distribution={q.distribution} correct={q.correct_answers} />
        </div>
      )}
      {state.status === "result" && state.outcome && (!state.outcome.pending || state.ranking) && (
        <div className="my-auto flex flex-col gap-[2vh] text-[3vh]">
          {state.ranking && <div className="text-[2.8vh]"><PressRanking ranking={state.ranking} columns /></div>}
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
