"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorCode } from "./errors";
import { rpc, supabase } from "./supabase/client";

const FATAL = new Set(["not_member", "not_host", "not_authenticated"]);

/**
 * ルームの状態をDBから取得し、更新通知・再接続・画面の再表示・定期実行で取り直す。
 * `ready` が true になるまで（公開端末の登録など）は取得しない。
 */
export function useRoomState<T extends { version: number }>(
  fn: "get_room_state" | "get_host_state",
  roomId: string,
  ready: boolean,
  pollMs: (state: T | null) => number,
) {
  const [state, setState] = useState<T | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [fetchOk, setFetchOk] = useState(true);
  const [channelOk, setChannelOk] = useState(true);
  const version = useRef(0);
  const requested = useRef(0);
  const applied = useRef(0);
  const interval = pollMs(state);

  const refresh = useCallback(async () => {
    const seq = ++requested.current;
    try {
      const next = await rpc<T>(fn, { p_room_id: roomId });
      setFetchOk(true);
      // 応答の順序が入れ替わった場合に、古い状態へ戻さない
      if (next.version < version.current || seq < applied.current) return;
      version.current = next.version;
      applied.current = seq;
      setState(next);
    } catch (e) {
      const code = errorCode(e);
      if (FATAL.has(code)) setFatal(code);
      else setFetchOk(false);
    }
  }, [fn, roomId]);

  useEffect(() => {
    if (!ready) return;
    const client = supabase();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onOffline = () => setFetchOk(false);
    const first = setTimeout(refresh, 0);
    const channel = client
      .channel(`room:${roomId}`, { config: { private: true } })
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
  }, [ready, roomId, refresh]);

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

  return { state, fatal, online: fetchOk && channelOk, refresh };
}
