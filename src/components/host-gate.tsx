"use client";

import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc } from "@/lib/supabase/client";
import type { HostStatus } from "@/lib/types";
import { HostPanel } from "./host-panel";
import { RecoverForm } from "./recover-form";
import { RecoveryCode } from "./recovery-code";
import { ErrorText, Loading, Page } from "./ui";

/** /host の入口。司会者本人（users.role = 'host'）だけに操作画面を出し、それ以外は確保か引き継ぎを案内する。 */
export function HostGate() {
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(
    () => ensureSession().then(() => rpc<HostStatus>("get_host_status")).then(setStatus)
      .catch((e) => setError(errorMessage(e))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function claim() {
    setBusy(true);
    setError("");
    try {
      setCode((await rpc<{ recovery_code: string }>("claim_session_host")).recovery_code);
    } catch (e) {
      setError(errorMessage(e));
      await load();
    }
    setBusy(false);
  }

  if (code) return <Page title="復旧コード"><RecoveryCode code={code} onDone={() => { setCode(null); void load(); }} /></Page>;
  if (!status) return error ? <Page title="司会者操作端末"><ErrorText>{error}</ErrorText></Page> : <Loading />;
  if (status.is_host) return <HostPanel />;
  if (!status.host_claimed) {
    return (
      <Page title="司会者操作端末" back="/">
        <section className="card flex flex-col gap-4">
          <p>司会者はまだ決まっていません。このブラウザを司会者にしますか？ 司会者は1人だけで、あとから変更するには復旧コードが必要です。</p>
          <ErrorText>{error}</ErrorText>
          <button className="btn" disabled={busy} onClick={claim}>このブラウザを司会者にする</button>
        </section>
      </Page>
    );
  }
  return (
    <Page title="司会者の権限を引き継ぐ" back="/">
      <p className="text-slate-300">このブラウザには司会者の権限がありません。司会者の端末を失った場合は、復旧コードで引き継げます。</p>
      <RecoverForm onDone={() => void load()} />
    </Page>
  );
}
