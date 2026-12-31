import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";

export const anon = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
export async function user() {
  const c = anon();
  const { error } = await c.auth.signInAnonymously();
  if (error) throw error;
  return c;
}
export async function call(c: SupabaseClient, fn: string, args: Record<string, unknown> = {}) {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}
export const q = (period_number: number, body: string, extra = {}) => ({
  period_number, body, time_limit_seconds: 20, correct_answers: ["a"],
  choices: ["a", "b", "c", "d"].map((id) => ({ id, text: `選択肢${id}` })), ...extra,
});
export const questions = [q(1, "1-1"), q(1, "1-2"), q(2, "2-1")];

import { resetSession } from "./admin";

/** 単一セッションを初期化し、新しい匿名ユーザーをホストにしてクイズを選ぶ。ファイル内のテストは順番に実行する。 */
export async function setup(p_questions: unknown[] = questions) {
  await resetSession();
  const host = await user();
  const claimed = await call(host, "claim_session_host");
  const quizId = await call(host, "save_quiz", { p_quiz_id: null, p_title: "テスト", p_questions });
  await call(host, "set_session_quiz", { p_quiz_id: quizId });
  const links = await call(host, "get_host_links");
  return { host, quizId, code: claimed.recovery_code as string, links };
}
export const join = (c: SupabaseClient, nickname: string, token: string | null = null) =>
  call(c, "join_session", { p_nickname: nickname, p_token: token });

// 外部の環境を誤って書き換えないよう、ローカル以外では実行しない
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) {
  throw new Error("テストはローカルのSupabaseにだけ実行できます。.env.local を確認してください。");
}
