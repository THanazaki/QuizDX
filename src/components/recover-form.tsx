"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import { RecoveryCode } from "./recovery-code";
import { ErrorText } from "./ui";

/** 復旧コードで、別の端末の司会者の権限とクイズをこのブラウザに引き継ぐ。 */
export function RecoverForm({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newCode, setNewCode] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await ensureSession();
      const r = await rpc<{ ok: boolean; error?: string; recovery_code?: string }>("claim_host", { p_code: code });
      if (!r.ok) throw new Error(r.error);
      setNewCode(r.recovery_code!);
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  }

  if (newCode) return <RecoveryCode code={newCode} onDone={onDone} />;
  return (
    <form onSubmit={submit} className="card flex flex-col gap-4">
      <p className="text-sm text-slate-300">
        元の司会者のクイズと司会者の権限を、このブラウザに引き継ぎます。元の端末では操作できなくなります。
      </p>
      <label className="flex flex-col gap-2">
        復旧コード
        <input className="input font-mono" required autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      <button className="btn" disabled={busy}>{busy ? "確認しています…" : "引き継ぐ"}</button>
    </form>
  );
}
