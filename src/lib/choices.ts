import type { Choice, QuestionKind } from "./types";

/** 選択肢の記号。4択は 1,2,3,4、並べ替えは A,B,C,D。 */
export const choiceLabel = (kind: QuestionKind | undefined, index: number) =>
  kind === "order" ? "ABCDEF"[index] : String(index + 1);

/** 並べ替えの順番を「B → D → A → C」の形にする。 */
export const orderLabel = (choices: Choice[], ids: string[]) =>
  ids.map((id) => choiceLabel("order", choices.findIndex((c) => c.id === id))).join(" → ");

/** 回答や正解を、記号を付けた文章にする。 */
export function answerText(kind: QuestionKind | undefined, choices: Choice[] = [], ids: string[] = []) {
  const item = (c: Choice) => `${choiceLabel(kind, choices.indexOf(c))}. ${c.text || (c.media?.kind === "video" ? "（映像）" : "（画像）")}`;
  if (kind === "order") return ids.flatMap((id) => choices.filter((c) => c.id === id).map(item)).join(" → ");
  return choices.filter((c) => ids.includes(c.id)).map(item).join("、");
}

/** 制限時間が10秒未満の問題は、回答者に短いことを知らせる。 */
export const SHORT_LIMIT_SECONDS = 10;
export const shortLimitNotice = (seconds: number | undefined) =>
  seconds !== undefined && seconds < SHORT_LIMIT_SECONDS ? `${seconds}秒でお答えください` : null;

/** 複数正解の問題の案内。個数が決まっていれば「正解は○つ」。 */
export const multipleNotice = (q: { multiple?: boolean; correct_total?: number | null }) =>
  q.multiple ? (q.correct_total ? `正解は${q.correct_total}つ` : "正解は複数あります") : null;
