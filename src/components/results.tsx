import { choiceLabel } from "@/lib/choices";
import type { Choice, EliminationReason, FinalResult, Outcome, Ranking } from "@/lib/types";
import { MediaView } from "./media";

export const REASON: Record<EliminationReason, string> = {
  wrong: "不正解",
  no_answer: "時間切れ",
  slowest: "正解者の中で最遅",
};

/** 失格者を理由ごとに表示する。`limit` を超える人数は「ほか○人」にまとめる。 */
export function EliminatedList({ eliminated, limit = Infinity }: { eliminated: Outcome["eliminated"]; limit?: number }) {
  if (eliminated.length === 0) return <p className="font-bold">失格者なし</p>;
  return (
    <div data-testid="eliminated" className="flex flex-col gap-[0.5em]">
      <p className="font-bold text-rose-300">失格 {eliminated.length}人</p>
      {(Object.keys(REASON) as EliminationReason[]).map((reason) => {
        const list = eliminated.filter((e) => e.reason === reason);
        if (list.length === 0) return null;
        return (
          <p key={reason} className="flex flex-wrap items-baseline gap-x-[0.8em] gap-y-[0.2em]">
            <span className="text-slate-300">{REASON[reason]}（{list.length}人）</span>
            {list.slice(0, limit).map((e) => <strong key={e.entry_id} className="max-w-[12em] truncate">{e.nickname}</strong>)}
            {list.length > limit && <span>ほか{list.length - limit}人</span>}
          </p>
        );
      })}
    </div>
  );
}

/** 1人ずつ表示する間隔（秒）。 */
const STEP_S = 1;

/**
 * 正解者の押した順。最終問題は「早押しベスト10」で、下（10位側）から上へ1位まで順に出す。
 * それ以外は「早押しワースト10」で、上から下へ最遅まで順に出す。発表待ちの1人は、名前もまだ端末に届いていない。
 */
export function PressRanking({ ranking }: { ranking: Ranking }) {
  const slowest = ranking.kind === "slowest";
  return (
    <section data-testid="press-ranking" aria-label={slowest ? "早押しワースト10" : "早押しベスト10"} className="flex flex-col gap-[0.5em]">
      <h2 className="font-bold text-amber-300">{slowest ? "早押しワースト10" : "早押しベスト10"}</h2>
      <ol className={`flex gap-[0.2em] ${slowest ? "flex-col" : "flex-col-reverse"}`}>
        {ranking.entries.map((e, i) => (
          <li key={e.entry_id} className="reveal flex items-baseline gap-[0.6em]" style={{ animationDelay: ranking.pending ? `${i * STEP_S}s` : "0s" }}>
            <span className="w-[3.5em] text-right text-slate-400 tabular-nums">{e.rank}位</span>
            <strong className="min-w-0 flex-1 truncate">{e.nickname}</strong>
            <span className="tabular-nums">{(e.response_time_ms / 1000).toFixed(2)}秒</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function RankingTable({ final, limit = Infinity }: { final: FinalResult; limit?: number }) {
  if (final.ranking.length === 0) return <p className="font-bold">参加者がいません</p>;
  return (
    <table data-testid="ranking" className="w-full text-left">
      <caption className="sr-only">総合順位</caption>
      <thead className="text-[0.75em] text-slate-400">
        <tr><th scope="col">順位</th><th scope="col">ニックネーム</th><th scope="col" className="text-right">正解数</th><th scope="col" className="text-right">合計時間</th></tr>
      </thead>
      <tbody>
        {final.ranking.slice(0, limit).map((r) => (
          <tr key={r.entry_id} className={`border-t border-slate-700 ${r.rank === 1 && r.correct_count > 0 ? "font-bold text-amber-300" : ""}`}>
            <td className="py-[0.3em] whitespace-nowrap">{r.rank}位</td>
            <td className="break-all">{r.nickname}</td>
            <td className="text-right tabular-nums">{r.correct_count}問</td>
            <td className="text-right tabular-nums">{r.correct_count > 0 ? `${(r.total_ms / 1000).toFixed(2)}秒` : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * 並べ替え（ボーナス）の、順番ごとの表。上から1番目。
 * `correct` がない間（チャンピオンの答えの表示時）は、記号の横に選択肢の名前を出す。
 * 正解発表からは、チャンピオンの記号だけを残し、右に正解の記号・名前・解説を出す（未公開の位置は「？」）。
 */
export function BonusTable({ choices, champion, correct, notes = {} }: {
  choices: Choice[];
  champion: { selected: string[]; answered: boolean };
  correct?: string[];
  notes?: Record<string, string | undefined>;
}) {
  const find = (id: string) => choices.findIndex((c) => c.id === id);
  const name = (id: string) => {
    const c = choices[find(id)];
    return (
      <>
        {c?.text}
        {c?.media && <MediaView media={c.media} className="ml-[0.4em] inline-block h-[1.6em] align-middle" />}
      </>
    );
  };
  const columns = correct ? "grid-cols-[3.5em_3em_1fr]" : "grid-cols-[3.5em_1fr]";
  return (
    <div className="flex w-full flex-col gap-[0.3em] text-left">
      <div aria-hidden className={`grid ${columns} gap-[0.6em] text-[0.7em] text-slate-400`}>
        <span />
        {correct ? <><span className="text-center">👑</span><span>正解</span></> : <span>チャンピオンの答え</span>}
      </div>
      <ol data-testid="order-rows" className="flex flex-col gap-[0.3em]">
        {choices.map((_, i) => {
          const picked = champion.answered ? champion.selected[i] : undefined;
          const right = correct?.[i];
          return (
            <li key={i} data-testid="order-row" className={`grid ${columns} items-center gap-[0.6em] rounded-xl bg-slate-800 px-[0.6em] py-[0.25em]`}>
              <span className="text-slate-400 tabular-nums">{i + 1}番目</span>
              <span data-testid="champion-cell" className={`font-bold break-all ${correct ? "text-center" : ""} ${right ? (right === picked ? "text-emerald-300" : "text-rose-400") : ""}`}>
                {picked ? choiceLabel("order", find(picked)) : "—"}
                {right && picked && (right === picked ? "✓" : "✗")}
                {!correct && picked && <>. {name(picked)}</>}
              </span>
              {correct && (
                <span data-testid="correct-cell" className={`flex min-w-0 flex-wrap items-baseline gap-x-[0.8em] break-all ${right ? "reveal font-bold text-emerald-300" : "text-slate-500"}`}>
                  {right ? <span>{choiceLabel("order", find(right))}. {name(right)}</span> : "？"}
                  {right && notes[right] && <span data-testid="choice-note" className="min-w-0 text-[0.75em] font-normal text-slate-200">{notes[right]}</span>}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
