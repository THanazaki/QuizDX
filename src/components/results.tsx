import type { EliminationReason, FinalResult, Outcome, Ranking } from "@/lib/types";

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

/** 正解者の押した順。発表待ちの1人は「？？？」で示す（名前はまだ端末に届いていない）。 */
export function PressRanking({ ranking, columns = false }: { ranking: Ranking; columns?: boolean }) {
  const slowest = ranking.kind === "slowest";
  const shown = ranking.entries.length + (ranking.pending ? 1 : 0);
  return (
    <section data-testid="press-ranking" aria-label={slowest ? "最後に押した人" : "最初に押した人"} className="flex flex-col gap-[0.5em]">
      <h2 className="font-bold text-amber-300">
        {slowest ? `正解者の中で最後に押した${shown}人（早い順）` : `最初に押した${shown}人（遅い順）`}
      </h2>
      <ol className={columns ? "grid grid-flow-col grid-rows-5 gap-x-[2em] gap-y-[0.2em]" : "flex flex-col gap-[0.2em]"}>
        {ranking.entries.map((e, i) => (
          <li key={e.entry_id} className="reveal flex items-baseline gap-[0.6em]" style={{ animationDelay: ranking.pending ? `${i * STEP_S}s` : "0s" }}>
            <span className="w-[3.5em] text-right text-slate-400 tabular-nums">{e.rank}位</span>
            <strong className="min-w-0 flex-1 truncate">{e.nickname}</strong>
            <span className="tabular-nums">{(e.response_time_ms / 1000).toFixed(2)}秒</span>
          </li>
        ))}
        {ranking.pending && (
          <li data-testid="press-pending" className="reveal flex animate-pulse items-baseline gap-[0.6em] text-amber-300" style={{ animationDelay: `${ranking.entries.length * STEP_S}s` }}>
            <span className="w-[3.5em] text-right">{slowest ? "最遅" : "最速"}</span>
            <strong className="flex-1">？？？</strong>
          </li>
        )}
      </ol>
    </section>
  );
}

export function RankingTable({ final, limit = Infinity }: { final: FinalResult; limit?: number }) {
  if (final.ranking.length === 0) return <p className="font-bold">総合優勝なし（正解者がいませんでした）</p>;
  return (
    <table data-testid="ranking" className="w-full text-left">
      <caption className="sr-only">総合順位</caption>
      <thead className="text-[0.75em] text-slate-400">
        <tr><th scope="col">順位</th><th scope="col">ニックネーム</th><th scope="col" className="text-right">正解数</th><th scope="col" className="text-right">合計時間</th></tr>
      </thead>
      <tbody>
        {final.ranking.slice(0, limit).map((r) => (
          <tr key={r.entry_id} className={`border-t border-slate-700 ${r.rank === 1 ? "font-bold text-amber-300" : ""}`}>
            <td className="py-[0.3em] whitespace-nowrap">{r.rank}位</td>
            <td className="break-all">{r.nickname}</td>
            <td className="text-right tabular-nums">{r.correct_count}問</td>
            <td className="text-right tabular-nums">{(r.total_ms / 1000).toFixed(2)}秒</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
