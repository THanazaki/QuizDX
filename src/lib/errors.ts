const MESSAGES: Record<string, string> = {
  not_authenticated: "接続情報を確認できませんでした。ページを読み込み直してください。",
  not_host: "このルームを操作する権限がありません。",
  not_member: "このルームに参加していません。",
  invalid_title: "タイトルは1〜100文字で入力してください。",
  invalid_question: "問題文・選択肢・正解・制限時間（1〜300秒）を確認してください。",
  invalid_periods: "ピリオド番号は1から続けて設定してください。",
  no_questions: "問題を1〜200問の範囲で登録してください。",
  quiz_not_found: "クイズが見つかりません。",
  room_started: "開始後は問題を反映できません。",
  room_not_found: "ルームが見つかりません。",
  room_finished: "このルームは終了しました。",
  room_full: "定員（100人）に達しています。",
  host_cannot_join: "自分が司会をしているルームには、解答者として参加できません。",
  invalid_token: "URLが正しくないか、無効になっています。QRコードを読み取り直してください。",
  token_required: "このルームには、会場のQRコードから参加してください。",
  invalid_nickname: "ニックネームは1〜20文字で入力してください。",
  nickname_taken: "そのニックネームは使われています。別の名前を入力してください。",
  invalid_code: "ルームIDまたは復旧コードが違います。",
  too_many_attempts: "失敗が続いたため制限中です。1時間ほど空けてください。",
  already_host: "このブラウザはすでに司会者です。",
};

export function errorCode(e: unknown): string {
  return typeof e === "object" && e && "message" in e ? String(e.message) : String(e);
}

export function isRateLimited(e: unknown): boolean {
  return typeof e === "object" && e !== null && "status" in e && e.status === 429;
}

export function errorMessage(e: unknown): string {
  if (isRateLimited(e)) return "混み合っています。少し待ってからもう一度お試しください。";
  return MESSAGES[errorCode(e)] ?? "通信に失敗しました。接続を確認して、もう一度お試しください。";
}
