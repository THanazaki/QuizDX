import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll } from "vitest";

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

// 作ったルームは、ファイルごとのテストの後に削除する
const created: { host: SupabaseClient; roomId: string }[] = [];
afterAll(async () => {
  await Promise.all(created.map((r) => r.host.rpc("delete_room", { p_room_id: r.roomId })));
});

export async function setup(isPublic = true, p_questions: unknown[] = questions) {
  const host = await user();
  const quizId = await call(host, "save_quiz", { p_quiz_id: null, p_title: "テスト", p_questions });
  const room = await call(host, "create_room", { p_quiz_id: quizId, p_title: "ルーム", p_is_public: isPublic });
  created.push({ host, roomId: room.room_id });
  const links = await call(host, "get_host_links", { p_room_id: room.room_id });
  return { host, quizId, roomId: room.room_id as string, code: room.recovery_code as string, links };
}
export const join = (c: SupabaseClient, roomId: string, nickname: string, token: string | null = null) =>
  call(c, "join_room", { p_room_id: roomId, p_nickname: nickname, p_token: token });

// 外部の環境を誤って書き換えないよう、ローカル以外では実行しない
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) {
  throw new Error("テストはローカルのSupabaseにだけ実行できます。.env.local を確認してください。");
}
