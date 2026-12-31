import { useEffect, useState } from "react";
import type { FinalResult, Outcome } from "@/lib/types";
import { RankingTable } from "./results";

const COLORS = ["bg-amber-400", "bg-rose-400", "bg-sky-400", "bg-emerald-400", "bg-violet-400"];

function Confetti() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden motion-reduce:hidden">
      {Array.from({ length: 60 }, (_, i) => (
        <span key={i} className={`confetti ${COLORS[i % COLORS.length]}`}
          style={{ left: `${(i * 37) % 100}%`, animationDelay: `${((i * 53) % 40) / 10}s`, animationDuration: `${3 + ((i * 29) % 30) / 10}s` }} />
      ))}
    </div>
  );
}

export function ScreenPeriodEnd({ period, champion }: { period: number; champion: Outcome["champion"] }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-[5vh] p-[4vh] text-center">
      <h1 className="text-[6vh] font-bold text-slate-300">ピリオド {period} 終了</h1>
      {champion ? (
        <>
          <Confetti />
          <p className="reveal text-[6vh] font-bold text-amber-300" style={{ animationDelay: "0.6s" }}>👑 ピリオドチャンピオン</p>
          <p data-testid="champion" className="pop text-[14vh] leading-tight font-bold break-all" style={{ animationDelay: "1.4s" }}>{champion.nickname}</p>
        </>
      ) : (
        <p data-testid="champion" className="reveal text-[10vh] font-bold">チャンピオンなし</p>
      )}
    </main>
  );
}

const PAGE = 10;
const PAGE_MS = 4000;

type Row = FinalResult["ranking"][number];
const Row = ({ r, big = false }: { r: Row; big?: boolean }) => (
  <li className={`reveal flex items-baseline gap-[0.8em] ${big ? "text-[1.4em] font-bold text-amber-300" : ""}`}>
    <span className="w-[3.5em] text-right tabular-nums text-slate-400">{r.rank}位</span>
    <strong className="min-w-0 flex-1 truncate">{r.nickname}</strong>
    <span className="tabular-nums">{r.correct_count}問・{(r.total_ms / 1000).toFixed(2)}秒</span>
  </li>
);

/** 総合成績の発表中。11位以下は最下位から10人ずつ自動で、トップ10は司会者の操作で10位から1人ずつ出す。 */
function ScreenFinalStaged({ title, final }: { title: string; final: FinalResult }) {
  const lower = final.ranking.filter((r) => r.position > PAGE).sort((a, b) => b.position - a.position);
  const pages = Math.ceil(lower.length / PAGE);
  const [page, setPage] = useState(final.revealed > 0 ? pages : 0);
  useEffect(() => {
    if (page >= pages) return;
    const t = setTimeout(() => setPage((p) => p + 1), PAGE_MS);
    return () => clearTimeout(t);
  }, [page, pages]);
  const top = final.ranking.filter((r) => r.position <= PAGE).sort((a, b) => b.position - a.position);
  const showTop = final.revealed > 0;
  const shown = Math.min(page, pages - 1);
  return (
    <main className="flex min-h-dvh flex-col gap-[3vh] p-[4vh]">
      <h1 className="text-center text-[4vh] text-slate-300">{title} 総合結果</h1>
      {showTop ? (
        <ul data-testid="final-top" className="mx-auto flex w-full max-w-[120vh] flex-col gap-[1vh] text-[3.6vh]" aria-label="トップ10">
          {top.map((r, i) => <Row key={r.entry_id} r={r} big={i === top.length - 1} />)}
        </ul>
      ) : page < pages ? (
        <div className="mx-auto flex w-full max-w-[120vh] flex-1 flex-col gap-[2vh] text-[3.6vh]">
          <p className="text-slate-300">{lower[shown * PAGE].position}位 〜 {lower[Math.min(lower.length, (shown + 1) * PAGE) - 1].position}位</p>
          <ul key={shown} data-testid="final-lower" className="flex flex-col gap-[1vh]">
            {lower.slice(shown * PAGE, (shown + 1) * PAGE).map((r) => <Row key={r.entry_id} r={r} />)}
          </ul>
        </div>
      ) : (
        <p data-testid="final-wait" className="reveal my-auto text-center text-[8vh] font-bold text-amber-300">いよいよ トップ10 の発表！</p>
      )}
    </main>
  );
}

export function ScreenFinal({ title, final }: { title: string; final: FinalResult }) {
  if (final.revealed < final.top_count) return <ScreenFinalStaged title={title} final={final} />;
  const winners = final.ranking.filter((r) => r.rank === 1);
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-[3vh] p-[4vh] text-center">
      <h1 className="text-[4vh] text-slate-300">{title} 総合結果</h1>
      {winners.length > 0 ? (
        <>
          <Confetti />
          <p className="reveal text-[5vh] font-bold text-amber-300" style={{ animationDelay: "0.6s" }}>🏆 {winners.length > 1 ? "同時優勝" : "総合優勝"}</p>
          <p data-testid="winners" className={`pop leading-tight font-bold break-all ${winners.length > 1 ? "text-[6vh]" : "text-[10vh]"}`} style={{ animationDelay: "1.4s" }}>
            {winners.slice(0, 6).map((w) => w.nickname).join("・")}{winners.length > 6 && ` ほか${winners.length - 6}人`}
          </p>
          <div className="reveal w-full max-w-[110vh] text-[3vh]" style={{ animationDelay: "2.4s" }}><RankingTable final={final} limit={5} /></div>
        </>
      ) : (
        <p data-testid="winners" className="reveal text-[8vh] font-bold">総合優勝なし</p>
      )}
      <ul className="reveal flex flex-wrap justify-center gap-x-[4vh] gap-y-[1vh] text-[2.5vh] text-slate-300" style={{ animationDelay: "3s" }}>
        {final.period_champions.map((p) => <li key={p.period_number}>P{p.period_number} 👑 {p.nickname ?? "なし"}</li>)}
      </ul>
    </main>
  );
}
