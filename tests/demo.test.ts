import { describe, expect, it } from "vitest";
import { call, q, setup } from "./helpers";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("デモモード", () => {
  it("100人が参加した状態でピリオドの最後まで進行できる", async () => {
    const { host } = await setup([1, 2, 3, 4].map((i) => q(1, `Q${i}`, { time_limit_seconds: 1 })));
    await call(host, "demo_fill_session");
    await call(host, "demo_fill_session"); // 再実行しても100人のまま
    let s = await call(host, "get_host_state");
    expect(s.participants).toHaveLength(100);
    expect(s.demo_count).toBe(100);

    let ended = false;
    for (let n = 0; !ended && n < 4; n++) {
      const next = s.questions.find((x: { presented: boolean }) => !x.presented);
      const go = async (fn: string, args = {}) => (s = await call(host, fn, { p_expected_version: s.version, ...args }));
      await go("show_question", { p_question_id: next.id });
      await go("start_answering");
      const first = await call(host, "demo_answer");
      expect(await call(host, "demo_answer")).toBe(0); // 二重登録しない
      if (n === 0) expect(first).toBeGreaterThan(70);
      await sleep(2100);
      for (let i = 0; ; i++) {
        try { await go("close_answering"); break; } catch (e) { if (i > 20 || !String(e).includes("too_early")) throw e; await sleep(100); }
      }
      await go("show_distribution");
      await go("reveal_result");
      if (s.ranking_pending) {
        await go("start_ranking");
        await go("reveal_ranking");
      }
      ended = s.outcome.period_ended;
    }
    expect(ended).toBe(true);
    await go_finish(host);
  });
});

describe("デモモードで複数ピリオド", () => {
  it("1ピリオドが終わったあと、次のピリオドを選んで出題でき、全員が復活する", async () => {
    const { host } = await setup([q(1, "P1-1", { time_limit_seconds: 1 }), q(1, "P1-2", { time_limit_seconds: 1 }),
      q(2, "P2-1", { time_limit_seconds: 1 }), q(2, "P2-2", { time_limit_seconds: 1 })]);
    await call(host, "demo_fill_session");
    let s = await call(host, "get_host_state");
    const go = async (fn: string, args = {}) => (s = await call(host, fn, { p_expected_version: s.version, ...args }));
    for (const period of [1, 2]) {
      expect(s.next_period_number).toBe(period);
      for (let n = 0; n < 2; n++) {
        const next = s.questions.find((x: { presented: boolean; period_number: number }) => !x.presented && x.period_number === period);
        await go("show_question", { p_question_id: next.id });
        if (n === 0 && period === 2) {
          expect(s.participants.every((p: { standing: string }) => p.standing === "alive")).toBe(true); // 全員が復活
        }
        await go("start_answering");
        await call(host, "demo_answer");
        await sleep(2100);
        for (let i = 0; ; i++) {
          try { await go("close_answering"); break; } catch (e) { if (i > 20 || !String(e).includes("too_early")) throw e; await sleep(100); }
        }
        await go("show_distribution");
        await go("reveal_result");
        if (s.ranking_pending) { await go("start_ranking"); await go("reveal_ranking"); }
        if (s.outcome.period_ended) break;
      }
      await go("finish_period");
    }
    expect(s.status).toBe("period_finished");
    expect(s.next_period_number).toBeNull();
    await go("finish_game");
    expect(s.final.ranking.length).toBeGreaterThan(0);
  });
});

async function go_finish(host: Awaited<ReturnType<typeof setup>>["host"]) {
  let s = await call(host, "get_host_state");
  await call(host, "finish_period", { p_expected_version: s.version });
  s = await call(host, "get_host_state");
  s = await call(host, "finish_game", { p_expected_version: s.version });
  expect(s.final.ranking.length).toBeGreaterThan(0);
}
