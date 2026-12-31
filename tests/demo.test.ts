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

async function go_finish(host: Awaited<ReturnType<typeof setup>>["host"]) {
  let s = await call(host, "get_host_state");
  await call(host, "finish_period", { p_expected_version: s.version });
  s = await call(host, "get_host_state");
  s = await call(host, "finish_game", { p_expected_version: s.version });
  expect(s.final.ranking.length).toBeGreaterThan(0);
}
