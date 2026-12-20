"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { choiceLabel, orderLabel } from "@/lib/choices";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc, supabase } from "@/lib/supabase/client";
import type { QuestionInput } from "@/lib/types";
import { ErrorText, Loading } from "./ui";

type Draft = Omit<QuestionInput, "period_number"> & { key: string };

const TIME_LIMIT = { choice: 10, order: 15 } as const;

const blank = (): Draft => ({
  key: crypto.randomUUID(),
  kind: "choice",
  body: "",
  choices: ["a", "b", "c", "d"].map((id) => ({ id, text: "" })),
  correct_answers: ["a"],
  time_limit_seconds: TIME_LIMIT.choice,
});

export function QuizEditor({ quizId }: { quizId: string | null }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [periods, setPeriods] = useState<Draft[][] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        await ensureSession();
        if (!quizId) return setPeriods([[blank()]]);
        const { data, error } = await supabase()
          .from("quizzes")
          .select("title,questions(id,period_number,order_in_period,kind,body,choices,correct_answers,time_limit_seconds)")
          .eq("id", quizId).maybeSingle();
        if (error) throw error;
        if (!data) throw new Error("quiz_not_found");
        const grouped: Draft[][] = [];
        for (const q of [...data.questions].sort((a, b) => a.order_in_period - b.order_in_period)) {
          (grouped[q.period_number - 1] ??= []).push({
            key: q.id, kind: q.kind, body: q.body, choices: q.choices,
            correct_answers: q.correct_answers, time_limit_seconds: q.time_limit_seconds,
          });
        }
        setTitle(data.title);
        setPeriods(grouped);
      } catch (e) {
        setError(errorMessage(e));
      }
    })();
  }, [quizId]);

  if (!periods) return error ? <ErrorText>{error}</ErrorText> : <Loading />;

  const setPeriod = (pi: number, f: (qs: Draft[]) => Draft[]) =>
    setPeriods(periods.map((qs, i) => (i === pi ? f(qs) : qs)).filter((qs) => qs.length > 0));
  const patch = (pi: number, key: string, value: Partial<Draft>) =>
    setPeriod(pi, (qs) => qs.map((q) => (q.key === key ? { ...q, ...value } : q)));
  const move = (pi: number, from: number, to: number) =>
    setPeriod(pi, (qs) => {
      const next = [...qs];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });

  // 種類を変えたら正解を選び直す。制限時間は、初期値のままなら新しい種類の初期値にする
  const setKind = (pi: number, q: Draft, kind: Draft["kind"]) =>
    patch(pi, q.key, {
      kind,
      correct_answers: kind === "order" ? q.choices.map((c) => c.id) : [q.choices[0].id],
      time_limit_seconds: q.time_limit_seconds === TIME_LIMIT[q.kind] ? TIME_LIMIT[kind] : q.time_limit_seconds,
    });
  // 選んだ選択肢と、もともとその順番にあった選択肢を入れ替える
  const setOrder = (pi: number, q: Draft, position: number, id: string) => {
    const order = [...q.correct_answers];
    order[order.indexOf(id)] = order[position];
    order[position] = id;
    patch(pi, q.key, { correct_answers: order });
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const questions: QuestionInput[] = periods!.flatMap((qs, pi) =>
        qs.map((q) => ({
          period_number: pi + 1, kind: q.kind, body: q.body, choices: q.choices,
          correct_answers: q.correct_answers, time_limit_seconds: q.time_limit_seconds,
        })),
      );
      await rpc("save_quiz", { p_quiz_id: quizId, p_title: title, p_questions: questions });
      router.push("/host/quizzes");
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-5">
      <label className="flex flex-col gap-2">
        クイズのタイトル
        <input className="input" required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      {periods.map((qs, pi) => (
        <section key={pi} className="flex flex-col gap-4" aria-label={`ピリオド${pi + 1}`}>
          <h2 className="text-xl font-bold text-indigo-300">ピリオド {pi + 1}</h2>
          {qs.map((q, qi) => (
            <fieldset key={q.key} className="card flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-auto font-bold">
                  第{qi + 1}問{qi === qs.length - 1 && <span className="ml-2 rounded bg-amber-500 px-2 py-0.5 text-xs text-slate-950">最終問題</span>}
                </span>
                <button type="button" className="btn-sub" disabled={qi === 0 || q.kind === "order"} onClick={() => move(pi, qi, qi - 1)} aria-label="上へ移動">↑</button>
                <button type="button" className="btn-sub" disabled={qi === qs.length - 1 || qs[qi + 1].kind === "order"} onClick={() => move(pi, qi, qi + 1)} aria-label="下へ移動">↓</button>
                <button type="button" className="btn-sub" disabled={periods.flat().length === 1}
                  onClick={() => setPeriod(pi, (all) => all.filter((x) => x.key !== q.key))}>削除</button>
              </div>
              <label className="flex flex-col gap-1 text-sm">
                問題文
                <textarea className="input" rows={2} required maxLength={500} value={q.body}
                  onChange={(e) => patch(pi, q.key, { body: e.target.value })} />
              </label>
              {qi === qs.length - 1 && (
                <label className="flex items-center gap-3 text-sm">
                  <input type="checkbox" className="size-5" checked={q.kind === "order"}
                    onChange={(e) => setKind(pi, q, e.target.checked ? "order" : "choice")} />
                  並べ替えクイズにする
                </label>
              )}
              <p className="text-sm text-slate-400">{q.kind === "order" ? "選択肢" : "選択肢（左の印が付いたものが正解）"}</p>
              {q.choices.map((c, ci) => (
                <div key={c.id} className="flex items-center gap-3">
                  {q.kind === "choice" && (
                    <input type="radio" className="size-5 shrink-0" name={`correct-${q.key}`} aria-label={`選択肢${ci + 1}を正解にする`}
                      checked={q.correct_answers.includes(c.id)} onChange={() => patch(pi, q.key, { correct_answers: [c.id] })} />
                  )}
                  <span aria-hidden className="w-5 shrink-0 text-center font-bold">{choiceLabel(q.kind, ci)}</span>
                  <input className="input" required maxLength={100} aria-label={`選択肢${choiceLabel(q.kind, ci)}`} value={c.text}
                    onChange={(e) => patch(pi, q.key, {
                      choices: q.choices.map((x) => (x.id === c.id ? { ...x, text: e.target.value } : x)),
                    })} />
                </div>
              ))}
              {q.kind === "order" && (
                <div className="flex flex-wrap items-center gap-3 text-sm" role="group" aria-label="正しい順番">
                  <span>正しい順番: {orderLabel(q.choices, q.correct_answers)}</span>
                  {q.correct_answers.map((id, position) => (
                    <label key={position} className="flex items-center gap-1">
                      {position + 1}番目
                      <select className="input w-20" value={id} onChange={(e) => setOrder(pi, q, position, e.target.value)}>
                        {q.choices.map((c, ci) => <option key={c.id} value={c.id}>{choiceLabel("order", ci)}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
              )}
              <label className="flex items-center gap-3 text-sm">
                制限時間（秒）
                <input type="number" className="input max-w-28" required min={1} max={300} value={q.time_limit_seconds || ""}
                  onChange={(e) => patch(pi, q.key, { time_limit_seconds: Number(e.target.value) })} />
              </label>
            </fieldset>
          ))}
          <button type="button" className="btn-sub" onClick={() => setPeriod(pi, (all) =>
            all.at(-1)?.kind === "order" ? [...all.slice(0, -1), blank(), all.at(-1)!] : [...all, blank()])}>
            ピリオド{pi + 1}に問題を追加
          </button>
        </section>
      ))}
      <button type="button" className="btn-sub" onClick={() => setPeriods([...periods, [blank()]])}>ピリオドを追加</button>
      <p className="text-sm text-slate-400">各ピリオドの一番下の問題が、自動的に最終問題になります。</p>
      <ErrorText>{error}</ErrorText>
      <button className="btn" disabled={busy}>{busy ? "保存しています…" : "保存する"}</button>
    </form>
  );
}
