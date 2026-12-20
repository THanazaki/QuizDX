"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { enableDemoPlayer } from "@/lib/demo";
import { errorCode, errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import type { PublicRoom } from "@/lib/types";
import { ErrorText, Loading } from "./ui";

/** 「player」の名前で参加する。ルームの指定がなければ、最も新しいデモルームを選ぶ。 */
async function joinDemo(room: string | null): Promise<string | null> {
  enableDemoPlayer();
  await ensureSession();
  const id = room ?? (await rpc<PublicRoom[]>("list_public_rooms")).find((r) => r.title === "デモルーム")?.id;
  if (!id) return null;
  for (let i = 1; ; i++) {
    try {
      await rpc("join_room", { p_room_id: id, p_nickname: i === 1 ? "player" : `player${i}` });
      return id;
    } catch (e) {
      // 別のブラウザの「player」がいる場合は、番号を付ける
      if (errorCode(e) !== "nickname_taken" || i >= 20) throw e;
    }
  }
}

export function DemoPlayer({ room }: { room: string | null }) {
  const router = useRouter();
  const [error, setError] = useState("");
  useEffect(() => {
    joinDemo(room)
      .then((id) => {
        if (id) router.replace(`/rooms/${id}/play`);
        else setError("参加できるデモルームがありません。ターミナルで npm run demo を実行してください。");
      })
      .catch((e) => setError(errorMessage(e)));
  }, [room, router]);
  return error ? <ErrorText>{error}</ErrorText> : <Loading />;
}
