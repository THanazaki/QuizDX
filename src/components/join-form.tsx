"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { errorMessage, isRateLimited } from "@/lib/errors";
import { ensureSession, rpc, supabase } from "@/lib/supabase/client";
import { ErrorText } from "./ui";

const RETRY_MS = [3000, 6000, 12000];

export function JoinForm({ path, roomId, token }: { path: string; roomId: string; token: string | null }) {
  const router = useRouter();
  const [nickname, setNickname] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // 前回のニックネームを初期値にする
  useEffect(() => {
    void (async () => {
      const { data } = await supabase().auth.getSession();
      if (!data.session) return;
      const { data: user } = await supabase()
        .from("users").select("nickname").eq("id", data.session.user.id).maybeSingle();
      if (user?.nickname) setNickname((n) => n || user.nickname);
    })();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    for (let i = 0; ; i++) {
      try {
        await ensureSession();
        await rpc("join_room", { p_room_id: roomId, p_nickname: nickname, p_token: token });
        router.replace(path);
        return;
      } catch (err) {
        setError(errorMessage(err));
        if (!isRateLimited(err) || i >= RETRY_MS.length) break;
        await new Promise((r) => setTimeout(r, RETRY_MS[i] * (1 + Math.random())));
      }
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="card flex flex-col gap-4">
      <label className="flex flex-col gap-2">
        ニックネーム（20文字まで）
        <input className="input" value={nickname} onChange={(e) => setNickname(e.target.value)}
          maxLength={20} required autoComplete="nickname" />
      </label>
      <ErrorText>{error}</ErrorText>
      <button className="btn" disabled={busy || !nickname.trim()}>{busy ? "参加しています…" : "参加する"}</button>
      <p className="text-sm text-slate-400">
        SafariまたはChromeで開いてください。プライベートブラウズやほかのアプリ内の画面では、途中で参加状態が失われることがあります。
      </p>
    </form>
  );
}
