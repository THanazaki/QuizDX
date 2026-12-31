"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorCode } from "./errors";
import { rpc, supabase } from "./supabase/client";

/** `サーバー時刻(ms) + clock_offset` で、この端末の performance.now() に換算できる。 */
export type Clocked<T> = T & { clock_offset: number };

/** セッション（session_state の id = 1）の変更通知。DBトリガーが版番号だけを送る。 */
export const SESSION_TOPIC = "session_state:1";

const FATAL = new Set(["not_member", "not_host", "not_authenticated"]);

/**
 * セッションの状態をDBから取得し、更新通知・再接続・画面の再表示・定期実行で取り直す。
 * `initial` は、このページを開いてから最初に取得した状態。
 * `ready` が true になるまで（公開端末の登録など）は取得しない。
 */
export function useSessionState<T extends { version: number; server_now: string }>(
  fn: "get_session_state" | "get_host_state",
  ready: boolean,
  pollMs: (state: T | null) => number,
) {
  const [state, setState] = useState<Clocked<T> | null>(null);
  const [initial, setInitial] = useState<T | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [fetchOk, setFetchOk] = useState(true);
  const [channelOk, setChannelOk] = useState(true);
  const version = useRef(0);
  const requested = useRef(0);
  const applied = useRef(0);
  const interval = pollMs(state);

  const refresh = useCallback(async () => {
    const seq = ++requested.current;
    const sent = performance.now();
    try {
      const next = await rpc<T>(fn);
      setFetchOk(true);
      // 応答の順序が入れ替わった場合に、古い状態へ戻さない
      if (next.version < version.current || seq < applied.current) return;
      version.current = next.version;
      applied.current = seq;
      setInitial((s) => s ?? next);
      // サーバー時刻は往復の中間で取られたとみなす
      setState({ ...next, clock_offset: (sent + performance.now()) / 2 - Date.parse(next.server_now) });
    } catch (e) {
      const code = errorCode(e);
      if (FATAL.has(code)) setFatal(code);
      else setFetchOk(false);
    }
  }, [fn]);

  useEffect(() => {
    if (!ready) return;
    const client = supabase();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onOffline = () => setFetchOk(false);
    const first = setTimeout(refresh, 0);
    const channel = client
      .channel(SESSION_TOPIC, { config: { private: true } })
      .on("broadcast", { event: "changed" }, ({ payload }) => {
        if (!(payload?.version <= version.current)) void refresh();
      })
      .subscribe((status) => {
        setChannelOk(status === "SUBSCRIBED");
        if (status === "SUBSCRIBED") void refresh();
      });
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", onOffline);
    return () => {
      clearTimeout(first);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", onOffline);
      void client.removeChannel(channel);
    };
  }, [ready, refresh]);

  // 通知が欠落した場合の保険。端末ごとに時間をずらして集中を避ける
  useEffect(() => {
    if (!ready || fatal) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        async () => {
          await refresh();
          if (!stopped) schedule();
        },
        interval * (0.85 + Math.random() * 0.3),
      );
    };
    let stopped = false;
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [ready, fatal, interval, refresh]);

  return { state, initial, fatal, online: fetchOk && channelOk, refresh };
}
