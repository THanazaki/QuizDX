import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isDemoPlayer } from "../demo";

let demoClient: SupabaseClient | null = null;

// createBrowserClient はブラウザ内で同じインスタンスを返す
export function supabase(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
  if (isDemoPlayer()) {
    // 同じブラウザの司会者とは別のセッションを使う
    demoClient ??= createBrowserClient(url, key, { isSingleton: false, cookieOptions: { name: "sb-demo-player" } });
    return demoClient;
  }
  return createBrowserClient(url, key);
}

let pending: Promise<string> | null = null;

/** 既存のセッションがなければ匿名サインインする。同時に呼んでもユーザーは1人しか作らない。 */
export function ensureSession(): Promise<string> {
  pending ??= signIn().finally(() => {
    pending = null;
  });
  return pending;
}

async function signIn(): Promise<string> {
  const { auth } = supabase();
  const { data, error } = await auth.getUser();
  if (data.user) return data.user.id;
  // 通信エラーで新しいユーザーを作ると参加状態を失うため、未ログインと確認できた場合だけ作成する
  const noSession =
    error?.name === "AuthSessionMissingError" ||
    error?.code === "user_not_found" ||
    error?.code === "session_not_found" ||
    error?.code === "refresh_token_not_found";
  if (error && !noSession) throw error;
  const created = await auth.signInAnonymously();
  if (created.error) throw created.error;
  return created.data.user!.id;
}

/** RPCを呼び、失敗時は例外にする。 */
export async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}
