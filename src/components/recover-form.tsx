"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import { RecoveryCode } from "./recovery-code";
import { ErrorText } from "./ui";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function RecoverForm() {
  const router = useRouter();
  const [roomId, setRoomId] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newCode, setNewCode] = useState<string | null>(null);
  const id = roomId.trim().toLowerCase();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!UUID.test(id)) throw new Error("invalid_code");
      await ensureSession();
      const r = await rpc<{ ok: boolean; error?: string; recovery_code?: string }>(
        "claim_host", { p_room_id: id, p_code: code });
      if (!r.ok) throw new Error(r.error);
      setNewCode(r.recovery_code!);
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  }

  if (newCode) return <RecoveryCode roomId={id} code={newCode} onDone={() => router.replace(`/rooms/${id}/host`)} />;
  return (
    <form onSubmit={submit} className="card flex flex-col gap-4">
      <p className="text-sm text-slate-300">
        元の司会者のすべてのクイズとルームを、このブラウザに引き継ぎます。元の端末では操作できなくなります。
      </p>
      <label className="flex flex-col gap-2">
        ルームID
        <input className="input font-mono" required value={roomId} onChange={(e) => setRoomId(e.target.value)} />
      </label>
      <label className="flex flex-col gap-2">
        復旧コード
        <input className="input font-mono" required autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      <button className="btn" disabled={busy}>{busy ? "確認しています…" : "引き継ぐ"}</button>
    </form>
  );
}
