"use client";

import { useState } from "react";

/** 復旧コードは一度しか表示できないため、控えたことを確認してから進む。 */
export function RecoveryCode({ roomId, code, onDone }: { roomId: string; code: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <section className="card flex flex-col gap-4 border-amber-500">
      <h2 className="text-lg font-bold text-amber-300">復旧コードを控えてください</h2>
      <p className="text-sm text-slate-300">
        端末の故障などで司会者の権限を失ったとき、別の端末で引き継ぐために必要です。
        この画面でしか表示されません。コードを知っている人は、あなたのすべてのクイズとルームを引き継げます。
      </p>
      <dl className="grid gap-2 rounded-lg bg-slate-950 p-4">
        <dt className="text-xs text-slate-400">ルームID</dt>
        <dd className="font-mono text-sm break-all select-all">{roomId}</dd>
        <dt className="text-xs text-slate-400">復旧コード</dt>
        <dd data-testid="recovery-code" className="font-mono text-2xl select-all">
          {code.match(/.{4}/g)?.join("-")}
        </dd>
      </dl>
      <label className="flex items-center gap-3">
        <input type="checkbox" className="size-5" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        ルームIDと復旧コードを控えました
      </label>
      <button className="btn" disabled={!saved} onClick={onDone}>
        次へ
      </button>
    </section>
  );
}
