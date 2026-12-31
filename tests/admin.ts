import { createClient } from "@supabase/supabase-js";

// テスト・デモ専用。ローカルのSupabaseの管理キーで、単一セッションをホストの確保前に戻す。
if (!process.env.SUPABASE_SECRET_KEY) {
  try { process.loadEnvFile(".env.local"); } catch { /* 環境変数が直接渡されている場合 */ }
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) {
  throw new Error("管理キーを使う操作はローカルのSupabaseにだけ実行できます。.env.local を確認してください。");
}
const admin = () =>
  createClient(url, process.env.SUPABASE_SECRET_KEY ?? "", { auth: { persistSession: false, autoRefreshToken: false } });

/** エントリー・出題・回答を消し、ホストと公開端末の登録も外して、最初のホストが確保できる状態にする。 */
export async function resetSession() {
  const db = admin();
  const ok = async (p: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await p;
    if (error) throw new Error(error.message);
  };
  await ok(db.from("session_entries").delete().not("id", "is", null));
  await ok(db.from("periods").delete().not("id", "is", null));
  await ok(db.from("session_viewers").delete().not("user_id", "is", null));
  await ok(db.from("users").update({ role: "player" }).eq("role", "host"));
  await ok(db.from("session_state").update({
    host_id: null, quiz_id: null, title: "クイズ大会", status: "waiting",
    current_period_id: null, current_question_id: null, finished_at: null, ranking_pending: false, ranking_started: false, final_cursor: 0, bonus_pending: false, order_step: 0, order_winners_shown: false,
  }).eq("id", 1));
  // 版番号は戻さない（購読中の端末が古い状態へ戻らないように、通知は増分で出す）
  const { data } = await db.from("session_state").select("version").eq("id", 1).single();
  await ok(db.from("session_state").update({ version: (data?.version ?? 0) + 1 }).eq("id", 1));
}

/** いまのセッションの参加用トークン。ホストの操作なしで解答者を参加させたいときに使う。 */
export async function currentJoinToken(): Promise<string> {
  const { data, error } = await admin().from("session_secrets").select("join_token").eq("id", 1).single();
  if (error) throw new Error(error.message);
  return data.join_token;
}
