"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { choiceLabel, orderLabel } from "@/lib/choices";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc, supabase } from "@/lib/supabase/client";
import type { Media, QuestionInput } from "@/lib/types";
import { uploadMedia } from "@/lib/upload";
import { MediaView } from "./media";
import { ErrorText, Loading } from "./ui";

const IDS = "abcdef".split("");
/** ピリオドの最終問題は、ボーナス（並べ替え）を除いた最後の問題。 */
const lastChoice = (qs: { kind: string }[]) => qs.map((q) => q.kind).lastIndexOf("choice");

type Draft = Omit<QuestionInput, "period_number"> & { key: string };

const TIME_LIMIT = { choice: 10, order: 15 } as const;

const blank = (): Draft => ({
  key: crypto.randomUUID(),
  kind: "choice",
  body: "",
  choices: ["a", "b", "c", "d"].map((id) => ({ id, text: "" })),
  correct_answers: ["a"],
  time_limit_seconds: TIME_LIMIT.choice,
  media: null,
  multiple: false,
  answer_note: "",
});

export function QuizEditor({ quizId }: { quizId: string | null }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [periods, setPeriods] = useState<Draft[][] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        await ensureSession();
        if (!quizId) return setPeriods([[blank()]]);
        const { data, error } = await supabase()
          .from("quizzes")
          .select("title,questions(id,period_number,order_in_period,kind,body,choices,correct_answers,time_limit_seconds,media,multiple,answer_note)")
          .eq("id", quizId).maybeSingle();
        if (error) throw error;
        if (!data) throw new Error("quiz_not_found");
        const grouped: Draft[][] = [];
        for (const q of [...data.questions].sort((a, b) => a.order_in_period - b.order_in_period)) {
          (grouped[q.period_number - 1] ??= []).push({
            key: q.id, kind: q.kind, body: q.body, choices: q.choices,
            correct_answers: q.correct_answers, time_limit_seconds: q.time_limit_seconds, media: q.media ?? null,
            multiple: q.multiple ?? false, answer_note: q.answer_note ?? "",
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
  // 画像のアップロードは非同期のため、完了時点の最新の内容に対して更新する
  const modify = (pi: number, key: string, f: (q: Draft) => Partial<Draft>) =>
    setPeriods((all) => all?.map((qs, i) => (i === pi ? qs.map((q) => (q.key === key ? { ...q, ...f(q) } : q)) : qs)) ?? all);
  const setChoiceMedia = (pi: number, q: Draft, id: string, media: Media | null) =>
    modify(pi, q.key, (cur) => ({ choices: cur.choices.map((x) => (x.id === id ? { ...x, media } : x)) }));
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
      multiple: false,
      correct_answers: kind === "order" ? q.choices.map((c) => c.id) : [q.choices[0].id],
      time_limit_seconds: q.time_limit_seconds === TIME_LIMIT[q.kind] ? TIME_LIMIT[kind] : q.time_limit_seconds,
    });
  // 選択肢は2〜6個。並べ替えは全選択肢の順番が正解になるため、増減のたびに順番を作り直す
  const setChoices = (pi: number, q: Draft, choices: Draft["choices"]) =>
    patch(pi, q.key, {
      choices,
      correct_answers: q.kind === "order" ? choices.map((c) => c.id)
        : q.correct_answers.length === 0 ? [] : q.correct_answers.filter((id) => choices.some((c) => c.id === id)).slice(0, 1).concat(
            q.correct_answers.some((id) => choices.some((c) => c.id === id)) ? [] : [choices[0].id]),
    });
  const toggleCorrect = (pi: number, q: Draft, id: string) =>
    patch(pi, q.key, { correct_answers: q.correct_answers.includes(id) ? q.correct_answers.filter((x) => x !== id) : [...q.correct_answers, id] });
  const addChoice = (pi: number, q: Draft) =>
    setChoices(pi, q, [...q.choices, { id: IDS.find((id) => !q.choices.some((c) => c.id === id))!, text: "" }]);
  async function pick(file: File | undefined, set: (m: Media) => void) {
    if (!file) return;
    setUploadError("");
    try {
      set(await uploadMedia(file));
    } catch (e) {
      setUploadError(errorMessage(e));
    }
  }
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
          correct_answers: q.correct_answers, time_limit_seconds: q.time_limit_seconds, media: q.media ?? null,
          multiple: q.kind === "choice" && Boolean(q.multiple),
          answer_note: q.kind === "order" ? q.answer_note?.trim() || null : null,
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
                  第{qi + 1}問
                  {q.kind === "order" ? <span className="ml-2 rounded bg-indigo-600 px-2 py-0.5 text-xs">ボーナス（並べ替え）</span>
                    : qi === lastChoice(qs) && <span className="ml-2 rounded bg-amber-500 px-2 py-0.5 text-xs text-slate-950">最終問題</span>}
                </span>
                <button type="button" className="btn-sub" disabled={qi === 0 || q.kind === "order"} onClick={() => move(pi, qi, qi - 1)} aria-label="上へ移動">↑</button>
                <button type="button" className="btn-sub" disabled={qi === qs.length - 1 || qs[qi + 1].kind === "order"} onClick={() => move(pi, qi, qi + 1)} aria-label="下へ移動">↓</button>
                <button type="button" className="btn-sub" disabled={periods.flat().length === 1}
                  onClick={() => setPeriod(pi, (all) => all.filter((x) => x.key !== q.key))}>削除</button>
              </div>
              <label className="flex flex-col gap-1 text-sm">
                問題文
                <textarea className="input" rows={2} required={!q.media} maxLength={500} value={q.body}
                  onChange={(e) => patch(pi, q.key, { body: e.target.value })} />
              </label>
              <MediaField label="問題の画像・映像" media={q.media ?? null} onPick={(f) => pick(f, (m) => patch(pi, q.key, { media: m }))}
                onClear={() => patch(pi, q.key, { media: null })} />
              {qi === qs.length - 1 && qs.length >= 2 && (
                <label className="flex items-center gap-3 text-sm">
                  <input type="checkbox" className="size-5" checked={q.kind === "order"}
                    onChange={(e) => setKind(pi, q, e.target.checked ? "order" : "choice")} />
                  並べ替えクイズ（ボーナス）にする。最終問題のあとに、全員で答える（成績には含めない）
                </label>
              )}
              {q.kind === "choice" && (
                <label className="flex items-center gap-3 text-sm">
                  <input type="checkbox" className="size-5" checked={Boolean(q.multiple)}
                    onChange={(e) => patch(pi, q.key, {
                      multiple: e.target.checked,
                      correct_answers: e.target.checked ? q.correct_answers : q.correct_answers.slice(0, 1),
                    })} />
                  正解を複数にする（すべて選ばないと失格。出題時に「正解は○つ」と表示）
                </label>
              )}
              {q.kind === "choice" && (
                <label className="flex items-center gap-3 text-sm">
                  <input type="checkbox" className="size-5" checked={q.correct_answers.length === 0}
                    onChange={(e) => patch(pi, q.key, { correct_answers: e.target.checked ? [] : [q.choices[0].id] })} />
                  正解は出題中に司会者が決める（作成時は決めない）
                </label>
              )}
              <p className="text-sm text-slate-400">{q.kind === "order" ? "選択肢（2〜6個）" : "選択肢（2〜6個。左の印が付いたものが正解）"}</p>
              {q.choices.map((c, ci) => (
                <div key={c.id} className="flex flex-wrap items-center gap-3">
                  {q.kind === "choice" && q.correct_answers.length > 0 && (q.multiple ? (
                    <input type="checkbox" className="size-5 shrink-0" aria-label={`選択肢${ci + 1}を正解にする`}
                      checked={q.correct_answers.includes(c.id)} onChange={() => toggleCorrect(pi, q, c.id)} />
                  ) : (
                    <input type="radio" className="size-5 shrink-0" name={`correct-${q.key}`} aria-label={`選択肢${ci + 1}を正解にする`}
                      checked={q.correct_answers.includes(c.id)} onChange={() => patch(pi, q.key, { correct_answers: [c.id] })} />
                  ))}
                  <span aria-hidden className="w-5 shrink-0 text-center font-bold">{choiceLabel(q.kind, ci)}</span>
                  <input className="input min-w-40 flex-1" required={!c.media} maxLength={100} aria-label={`選択肢${choiceLabel(q.kind, ci)}`} value={c.text}
                    onChange={(e) => patch(pi, q.key, {
                      choices: q.choices.map((x) => (x.id === c.id ? { ...x, text: e.target.value } : x)),
                    })} />
                  <MediaField compact label={`選択肢${choiceLabel(q.kind, ci)}の画像・映像`} media={c.media ?? null}
                    onPick={(f) => pick(f, (m) => setChoiceMedia(pi, q, c.id, m))}
                    onClear={() => setChoiceMedia(pi, q, c.id, null)} />
                  <button type="button" className="btn-sub" disabled={q.choices.length <= 2} aria-label={`選択肢${choiceLabel(q.kind, ci)}を削除`}
                    onClick={() => setChoices(pi, q, q.choices.filter((x) => x.id !== c.id))}>削除</button>
                </div>
              ))}
              <button type="button" className="btn-sub self-start" disabled={q.choices.length >= 6} onClick={() => addChoice(pi, q)}>選択肢を追加</button>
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
              {q.kind === "order" && (
                <label className="flex flex-col gap-1 text-sm">
                  正解発表時に表示する補足情報（任意。正解の順番をすべて公開したときに出ます）
                  <textarea className="input" rows={2} maxLength={500} value={q.answer_note ?? ""}
                    onChange={(e) => patch(pi, q.key, { answer_note: e.target.value })} />
                </label>
              )}
              <label className="flex items-center gap-3 text-sm">
                制限時間（秒）
                <input type="number" className="input max-w-28" required min={1} max={300} value={q.time_limit_seconds || ""}
                  onChange={(e) => patch(pi, q.key, { time_limit_seconds: Number(e.target.value) })} />
                {q.time_limit_seconds > 0 && q.time_limit_seconds < 10 && <span className="text-amber-300">10秒未満のため「{q.time_limit_seconds}秒でお答えください」と表示します</span>}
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
      <ErrorText>{uploadError}</ErrorText>
      <ErrorText>{error}</ErrorText>
      <button className="btn" disabled={busy}>{busy ? "保存しています…" : "保存する"}</button>
    </form>
  );
}

function MediaField({ label, media, onPick, onClear, compact = false }: {
  label: string;
  media: Media | null;
  onPick: (file: File | undefined) => void;
  onClear: () => void;
  compact?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {media && <MediaView media={media} className={compact ? "h-12 rounded" : "max-h-40 rounded-lg"} />}
      <label className="btn-sub cursor-pointer">
        {media ? "差し替え" : compact ? "画像・映像" : "画像・映像を追加"}
        <input type="file" className="sr-only" aria-label={label} accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm"
          onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      {media && <button type="button" className="btn-sub" onClick={onClear}>画像・映像を外す</button>}
    </div>
  );
}
