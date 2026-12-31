"use client";

import { useEffect, useState } from "react";

/** 締切（performance.now() 基準）までの残りミリ秒。過ぎると負になる。計測前は null。 */
export function useRemaining(deadline: number | null): number | null {
  const [remaining, setRemaining] = useState<number | null>(null);
  useEffect(() => {
    if (deadline === null) return;
    const tick = () => setRemaining(deadline - performance.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 100);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [deadline]);
  return deadline === null ? null : remaining;
}

export function deadlineOf(state: { clock_offset: number }, deadlineAt: string | null | undefined): number | null {
  return deadlineAt ? Date.parse(deadlineAt) + state.clock_offset : null;
}

export const toSeconds = (ms: number) => Math.max(0, Math.ceil(ms / 1000));

/** 基準時刻（performance.now() 基準）から delay ミリ秒が過ぎたか。基準がなければ false。 */
export function useReached(at: number | null, delay: number): boolean {
  const [reached, setReached] = useState(false);
  useEffect(() => {
    if (at === null) return;
    const timer = setTimeout(() => setReached(true), Math.max(0, at + delay - performance.now()) + 20);
    return () => clearTimeout(timer);
  }, [at, delay]);
  return at !== null && reached;
}
