"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { joinPath } from "@/lib/next-path";
import { ensureSession, rpc } from "@/lib/supabase/client";
import type { PublicRoom } from "@/lib/types";
import { ErrorText, Loading } from "./ui";

export function PublicRooms() {
  const [rooms, setRooms] = useState<PublicRoom[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    ensureSession()
      .then(() => rpc<PublicRoom[]>("list_public_rooms"))
      .then(setRooms)
      .catch((e) => setError(errorMessage(e)));
  }, []);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!rooms) return <Loading />;
  if (rooms.length === 0) return <p className="text-slate-400">公開中のルームはありません。</p>;
  return (
    <ul className="flex flex-col gap-3">
      {rooms.map((r) => (
        <li key={r.id}>
          <Link href={joinPath(r.id)} className="card flex items-center justify-between gap-3 hover:border-indigo-400">
            <span className="font-bold break-all">{r.title}</span>
            <span className="shrink-0 text-sm text-slate-300">
              {r.status === "waiting" ? "受付中" : "進行中"}・{r.participant_count}人
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
