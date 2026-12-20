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

export function ScreenFinal({ title, final }: { title: string; final: FinalResult }) {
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
