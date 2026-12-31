const MESSAGES: Record<string, string> = {
  not_authenticated: "接続情報を確認できませんでした。ページを読み込み直してください。",
  not_host: "司会者の権限がありません。",
  not_member: "まだ参加していません。",
  invalid_title: "タイトルは1〜100文字で入力してください。",
  invalid_question: "問題文（または画像・映像）・選択肢（2〜6個）・正解・制限時間（1〜300秒）を確認してください。",
  order_not_last: "並べ替えクイズ（ボーナス）は、最終問題の手前の問題がある、各ピリオドの最後の1問にだけ設定できます。",
  invalid_periods: "ピリオド番号は1から続けて設定してください。",
  no_questions: "問題を1〜200問の範囲で登録してください。",
  quiz_not_found: "クイズが見つかりません。",
  session_started: "開始後はクイズを選び直せません。リセットしてから選んでください。",
  session_finished: "このクイズは終了しました。",
  session_full: "定員（100人）に達しています。",
  host_cannot_join: "司会者のブラウザでは、解答者として参加できません。別のブラウザか端末で開いてください。",
  host_taken: "すでに司会者が決まっています。復旧コードで引き継いでください。",
  invalid_token: "URLが正しくないか、無効になっています。QRコードを読み取り直してください。",
  invalid_nickname: "ニックネームは1〜20文字で入力してください。",
  nickname_taken: "そのニックネームは使われています。別の名前を入力してください。",
  invalid_code: "復旧コードが違います。",
  too_many_attempts: "失敗が続いたため制限中です。1時間ほど空けてください。",
  invalid_transition: "今の段階ではこの操作はできません。",
  question_unavailable: "この問題は出題できません。",
  no_participants: "参加者が1人もいないため、出題できません。",
  too_early: "まだ回答を受け付けています。",
  answer_closed: "回答の受付は終了しました。",
  not_alive: "この問題には回答できません。次のピリオドまでお待ちください。",
  invalid_answer: "回答の形式が正しくありません。",
  correct_not_set: "正解が決まっていません。正解を選んでください。",
  media_type: "画像（PNG/JPEG/WebP/GIF）か映像（MP4/WebM）を選んでください。",
  media_size: "ファイルが大きすぎます（画像は5MB、映像は50MBまで）。",
  already_host: "このブラウザはすでに司会者です。",
};

export function errorCode(e: unknown): string {
  return typeof e === "object" && e && "message" in e ? String(e.message) : String(e);
}

/** サーバーが理由を示して拒否したエラー。再送しても結果は変わらない。 */
export function isRejected(e: unknown): boolean {
  return errorCode(e) in MESSAGES;
}

export function isRateLimited(e: unknown): boolean {
  return typeof e === "object" && e !== null && "status" in e && e.status === 429;
}

export function errorMessage(e: unknown): string {
  if (isRateLimited(e)) return "混み合っています。少し待ってからもう一度お試しください。";
  return MESSAGES[errorCode(e)] ?? "通信に失敗しました。接続を確認して、もう一度お試しください。";
}
