import type { HostState, Standing } from "@/lib/types";
import type { Go } from "./host-controls";

/** 全問題の一覧。出題できる問題にだけボタンを付ける。 */
export function QuestionList({ state, busy, go, children }: {
  state: HostState;
  busy: boolean;
  go: Go;
  children?: React.ReactNode;
}) {
  const { questions, next_period_number: next, current, status } = state;
  const currentPeriod = questions.find((q) => q.id === current?.question_id)?.period_number;
  const periods = [...new Set(questions.map((q) => q.period_number))];
  const remaining = questions.filter((q) => q.period_number === next && !q.presented).length;
  const live = status === "question_preview" || status === "answering" || status === "showing_distribution";

  return (
    <section className="card flex flex-col gap-3" aria-label="問題リスト">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">問題リスト</h2>
        {children}
      </div>
      <div className="flex flex-col gap-3 lg:max-h-[45vh] lg:overflow-y-auto" tabIndex={0} role="region" aria-label="問題の一覧">
        {periods.map((period) => (
          <details key={period} open={period === (next ?? currentPeriod)}>
            <summary className="cursor-pointer py-1 font-bold text-indigo-300">ピリオド {period}</summary>
            <ol className="flex flex-col gap-2 pt-1">
              {questions.filter((q) => q.period_number === period).map((q) => {
                const selectable = (period === next && !q.presented) || q.id === state.bonus_question_id;
                return (
                  <li key={q.id} className={`flex min-h-14 items-center justify-between gap-3 rounded-lg px-4 py-2 ${live && q.id === current?.question_id ? "bg-indigo-950 ring-1 ring-indigo-400" : "bg-slate-900"}`}>
                    <div className={q.presented ? "text-slate-400" : ""}>
                      <p className="break-words">{q.order_in_period}. {q.body || "（画像・映像のみ）"}</p>
                      <p className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
                        {q.time_limit_seconds}秒
                        {q.media && <span className="rounded bg-slate-600 px-2 text-xs text-white">{q.media.kind === "video" ? "映像" : "画像"}</span>}
                        {q.correct_unset && <span className="rounded bg-sky-700 px-2 text-xs text-white">正解は後で決める</span>}
                        {q.kind === "order" && <span className="rounded bg-indigo-700 px-2 text-xs text-white">ボーナス（並べ替え）</span>}
                        {q.multiple && <span className="rounded bg-sky-700 px-2 text-xs text-white">複数正解</span>}
                        {q.is_final_of_period && <span className="rounded bg-amber-500 px-2 text-xs text-slate-950">最終問題</span>}
                        {q.presented && <span>{live && q.id === current?.question_id ? "出題中" : "出題済み"}</span>}
                      </p>
                    </div>
                    {selectable && (
                      <button className="btn-sub shrink-0 border-indigo-400" aria-label={`出題: ${q.body || "画像・映像のみ"}`} disabled={busy || state.participants.length === 0} onClick={() => {
                        if (q.is_final_of_period && remaining > 1 &&
                          !confirm(`最終問題を出すと、残りの${remaining - 1}問は出題せずにピリオドが終わります。出題しますか？`)) return;
                        void go("show_question", { p_question_id: q.id });
                      }}>出題</button>
                    )}
                  </li>
                );
              })}
            </ol>
          </details>
        ))}
      </div>
    </section>
  );
}

const GROUPS: [Standing, string, string][] = [
  ["alive", "生存", "bg-emerald-800 text-white"],
  ["eliminated", "失格", "bg-rose-950 text-rose-200"],
  ["spectator", "観戦（次のピリオドから）", "bg-slate-700 text-slate-200"],
];

/** 参加者を生存・失格・観戦に分けて表示する。回答受付中は、回答済みの人に印を付ける。 */
export function ParticipantList({ state }: { state: HostState }) {
  const started = state.status !== "waiting" && state.status !== "game_finished";
  const answered = new Set(state.status === "answering" ? state.current?.answers.map((a) => a.entry_id) : []);
  const groups = started
    ? GROUPS.map(([standing, label, color]) => ({ label, color, people: state.participants.filter((p) => p.standing === standing) }))
    : [{ label: "", color: "bg-slate-700", people: state.participants }];
  return (
    <section className="card flex flex-col gap-3" aria-label="参加者">
      <h2 className="text-lg font-bold">
        参加者{state.status === "answering" && <span className="ml-3 text-sm font-normal text-slate-400">✓ は回答済み</span>}
      </h2>
      {state.participants.length === 0 && <p className="text-slate-400">まだ参加者はいません。</p>}
      <div className="flex flex-col gap-3 lg:max-h-[35vh] lg:overflow-y-auto" tabIndex={0} role="region" aria-label="参加者の一覧">
        {groups.filter((g) => g.people.length > 0).map((g) => (
          <div key={g.label} data-testid={g.label ? `group-${g.label.slice(0, 2)}` : undefined}>
            {g.label && <h3 className="mb-2 text-sm font-bold text-slate-300">{g.label} {g.people.length}人</h3>}
            <ul className="flex flex-wrap gap-2">
              {g.people.map((p) => (
                <li key={p.entry_id} className={`rounded-full px-3 py-1 text-sm break-all ${g.color}`}>
                  {answered.has(p.entry_id) && <span aria-label="回答済み">✓ </span>}{p.nickname}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
