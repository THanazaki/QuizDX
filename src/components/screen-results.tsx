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
const STEP_MS = 800; // 1人ずつ出す間隔
const BATCH_PAUSE_MS = 2500; // 10人ずつの区切りで止める時間

type Row = FinalResult["ranking"][number];
const Row = ({ r, delayMs = 0, big = false }: { r: Row; delayMs?: number; big?: boolean }) => (
  <li className={`reveal flex items-baseline gap-[0.8em] ${big ? "font-bold text-amber-300" : ""}`} style={{ animationDelay: `${delayMs}ms` }}>
    <span className="w-[3.5em] text-right tabular-nums text-slate-400">{r.rank}位</span>
    <strong className="min-w-0 flex-1 truncate">{r.nickname}</strong>
    <span className="tabular-nums">{r.correct_count}問{r.correct_count > 0 && `・${(r.total_ms / 1000).toFixed(2)}秒`}</span>
  </li>
);

/**
 * 総合成績の発表中。1つの縦リストを、下から上へ積み上げる。
 * 11位以下は、最下位から10人ずつ、1人ずつ自動で出して、トップ10の前で止める。
 * トップ10は、司会者の操作で10位から1人ずつ出す。1位の発表まで、画面は切り替えない。
 */
function ScreenFinalStaged({ title, final }: { title: string; final: FinalResult }) {
  const lower = final.ranking.filter((r) => r.position > PAGE).sort((a, b) => b.position - a.position);
  const pages = Math.ceil(lower.length / PAGE);
  const [page, setPage] = useState(0);
  const started = final.revealed > 0;
  const batch = lower.slice(page * PAGE, (page + 1) * PAGE);
  // 10人を出し終えたら少し待ち、次の10人へ。最後の10人は、トップ10の発表まで残す
  useEffect(() => {
    if (started || page >= pages - 1) return;
    const t = setTimeout(() => setPage((p) => p + 1), batch.length * STEP_MS + BATCH_PAUSE_MS);
    return () => clearTimeout(t);
  }, [page, pages, batch.length, started]);
  const top = final.ranking.filter((r) => r.position <= PAGE).sort((a, b) => b.position - a.position);
  return (
    <main className="flex min-h-dvh flex-col gap-[3vh] p-[4vh]">
      <h1 className="text-center text-[4vh] text-slate-300">{title} 総合結果</h1>
      <ol data-testid="final-list" aria-label="総合順位" className="mx-auto flex min-h-0 w-full max-w-[120vh] flex-1 flex-col-reverse justify-start gap-[1.2vh] text-[3.8vh]">
        {started
          ? top.map((r, i) => <Row key={r.entry_id} r={r} big={i === top.length - 1 && r.correct_count > 0} />)
          : batch.map((r, i) => <Row key={`${page}-${r.entry_id}`} r={r} delayMs={i * STEP_MS} />)}
      </ol>
    </main>
  );
}

export function ScreenFinal({ title, final }: { title: string; final: FinalResult }) {
  if (final.revealed < final.top_count) return <ScreenFinalStaged title={title} final={final} />;
  const winners = final.ranking.filter((r) => r.rank === 1 && r.correct_count > 0);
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
        <>
          <p data-testid="winners" className="reveal text-[8vh] font-bold">総合優勝なし</p>
          <div className="reveal w-full max-w-[110vh] text-[3vh]"><RankingTable final={final} limit={5} /></div>
        </>
      )}
      <ul className="reveal flex flex-wrap justify-center gap-x-[4vh] gap-y-[1vh] text-[2.5vh] text-slate-300" style={{ animationDelay: "3s" }}>
        {final.period_champions.map((p) => <li key={p.period_number}>P{p.period_number} 👑 {p.nickname ?? "なし"}</li>)}
      </ul>
    </main>
  );
}
