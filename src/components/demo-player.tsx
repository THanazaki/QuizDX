"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { enableDemoPlayer } from "@/lib/demo";
import { errorCode, errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import { ErrorText, Loading } from "./ui";

/** 「player」の名前で参加する。参加用トークンは、ローカル専用のサーバー側から渡される。 */
async function joinDemo(token: string | null): Promise<boolean> {
  enableDemoPlayer();
  await ensureSession();
  if (!token) return false;
  for (let i = 1; ; i++) {
    try {
      await rpc("join_session", { p_nickname: i === 1 ? "player" : `player${i}`, p_token: token });
      return true;
    } catch (e) {
      // 別のブラウザの「player」がいる場合は、番号を付ける
      if (errorCode(e) !== "nickname_taken" || i >= 20) throw e;
    }
  }
}

export function DemoPlayer({ token }: { token: string | null }) {
  const router = useRouter();
  const [error, setError] = useState("");
  useEffect(() => {
    joinDemo(token)
      .then((ok) => {
        if (ok) router.replace("/play");
        else setError("参加できません。.env.local に SUPABASE_SECRET_KEY を設定し、npm run dev を再起動してください。");
      })
      .catch((e) => setError(errorMessage(e)));
  }, [token, router]);
  return error ? <ErrorText>{error}</ErrorText> : <Loading />;
}
