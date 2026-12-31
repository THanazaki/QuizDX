import { notFound } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import { DemoPlayer } from "@/components/demo-player";
import { Page } from "@/components/ui";
import { isLocalDemo } from "@/lib/demo";

/** ローカル専用。参加用トークンは管理キーでサーバー側から読み、ホストの操作なしで参加できるようにする。 */
async function joinToken(): Promise<string | null> {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) return null;
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false } });
  const { data } = await db.from("session_secrets").select("join_token").eq("id", 1).maybeSingle();
  return data?.join_token ?? null;
}

export default async function PlayerPage() {
  if (!isLocalDemo) notFound();
  return <Page title="デモの解答者として参加" back="/"><DemoPlayer token={await joinToken()} /></Page>;
}
