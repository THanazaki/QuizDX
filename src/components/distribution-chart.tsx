import { choiceLabel, orderLabel } from "@/lib/choices";
import { MediaView } from "./media";
import type { Choice, Distribution, QuestionKind } from "@/lib/types";

type Props = {
  kind?: QuestionKind;
  choices: Choice[];
  distribution: Distribution;
  correct?: string[];
  /** 選択肢が別に表示されているときは、一覧を出さない。 */
  hideChoices?: boolean;
};

export function DistributionChart(props: Props) {
  return props.kind === "order" ? <OrderDistribution {...props} /> : <ChoiceDistribution {...props} />;
}

/** 並べ替えは、多かった順番を上位から表示する。 */
function OrderDistribution({ choices, distribution, correct, hideChoices }: Props) {
  const key = correct?.join();
  const count = distribution.find((d) => d.order?.join() === key)?.count ?? 0;
  return (
    <div className="flex w-full flex-col gap-[0.6em]">
      {!hideChoices && <ul className="flex flex-wrap gap-x-[1.5em] gap-y-[0.2em]" aria-label="選択肢">
        {choices.map((c, i) => <li key={c.id} className="break-all">{choiceLabel("order", i)}.{c.text && ` ${c.text}`}{c.media && <MediaView media={c.media} className="ml-[0.4em] inline-block h-[1.6em] align-middle" />}</li>)}
      </ul>}
      {correct && (
        <p data-testid="correct-order" className="font-bold text-emerald-300">
          ✓ 正解 {orderLabel(choices, correct)}（{count}人）
        </p>
      )}
      <ul className="flex flex-col gap-[0.3em]" aria-label="回答された順番ごとの人数">
        {distribution.slice(0, 3).map((d) => (
          <li key={d.order!.join()} className={`flex justify-between gap-[1em] ${correct && d.order!.join() !== key ? "text-slate-400" : "text-white"}`}>
            <span>{orderLabel(choices, d.order!)}</span>
            <strong className="tabular-nums">{d.count}人</strong>
          </li>
        ))}
      </ul>
      {distribution.length > 3 && <p className="text-slate-400">ほか {distribution.length - 3}通り</p>}
    </div>
  );
}

/** 選択肢ごとの人数。値を直接表示するため凡例は不要。正解の発表後は色と文字の両方で示す。 */
function ChoiceDistribution({ choices, distribution, correct }: Props) {
  const max = Math.max(1, ...distribution.map((d) => d.count));
  return (
    <ul className="flex w-full flex-col gap-[0.6em]" aria-label="選択肢ごとの回答人数">
      {choices.map((c, i) => {
        const count = distribution.find((d) => d.choice_id === c.id)?.count ?? 0;
        const isCorrect = correct?.includes(c.id);
        return (
          <li key={c.id} data-testid={`choice-${c.id}`} className={correct && !isCorrect ? "text-slate-400" : "text-white"}>
            <div className="flex items-baseline justify-between gap-[1em] text-left">
              <span className="break-all">
                {i + 1}.{c.text && ` ${c.text}`}
                {c.media && <MediaView media={c.media} className="ml-[0.4em] inline-block h-[2em] align-middle rounded" />}
                {isCorrect && <strong className="ml-[0.6em] whitespace-nowrap text-emerald-300">✓ 正解</strong>}
              </span>
              <strong className="shrink-0 tabular-nums">{count}人</strong>
            </div>
            <div className="mt-[0.2em] h-[0.5em] border-l border-slate-500">
              <div
                className={`h-full rounded-r transition-[width] duration-700 ${correct ? (isCorrect ? "bg-emerald-500" : "bg-slate-600") : "bg-indigo-500"}`}
                style={{ width: `${(count / max) * 100}%` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
