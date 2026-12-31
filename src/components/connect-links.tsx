"use client";

import { useState } from "react";
import { isLocalDemo } from "@/lib/demo";
import { joinUrl } from "./join-qr";

/** 同じセッションを公開端末と解答者端末で開くための接続先。 */
export function ConnectLinks({ joinToken, screenToken, finished }: {
  joinToken: string;
  screenToken: string;
  finished: boolean;
}) {
  const [copied, setCopied] = useState("");
  const copy = async (label: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(`${label}のURLをコピーしました。`);
    } catch {
      setCopied(url); // コピーできない環境では、URLをそのまま表示する
    }
  };
  const screenPath = `/screen?token=${screenToken}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <a className="btn-sub" target="_blank" rel="noreferrer" href={screenPath}>公開端末の画面を開く</a>
        <button className="btn-sub" onClick={() => copy("公開端末", `${window.location.origin}${screenPath}`)}>公開端末のURLをコピー</button>
        {!finished && <button className="btn-sub" onClick={() => copy("解答者端末", joinUrl(joinToken))}>解答者用URLをコピー</button>}
        {!finished && isLocalDemo && (
          <a className="btn-sub" target="_blank" rel="noreferrer" href="/player">「player」で参加</a>
        )}
      </div>
      <p className="text-sm text-slate-400">解答者用URLは、別のブラウザか端末で開いてください。司会者と同じブラウザでは参加できません。</p>
      {copied && <p role="status" className="text-sm break-all text-emerald-300">{copied}</p>}
    </div>
  );
}
