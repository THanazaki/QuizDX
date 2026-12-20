// ローカルのSupabaseに対して実行する（npm run db:start）
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { call, join, q, setup, user } from "./helpers";

const short = (p: number, body: string, extra = {}) => q(p, body, { time_limit_seconds: 1, ...extra });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 匿名サインインの回数制限を避けるため、解答者は使い回す
let players: SupabaseClient[];
beforeAll(async () => {
  players = await Promise.all([user(), user(), user()]);
});

async function game(questions: unknown[], count = 2) {
  const { host, roomId, links } = await setup(true, questions);
  const ps = players.slice(0, count);
  await Promise.all(ps.map((p, i) => join(p, roomId, `p${i}`)));
  const state = () => call(host, "get_host_state", { p_room_id: roomId });
  const go = async (fn: string, args = {}) =>
    call(host, fn, { p_room_id: roomId, p_expected_version: (await state()).version, ...args });
  const id = async (body: string) => (await state()).questions.find((x: { body: string }) => x.body === body).id as string;
  const show = async (body: string) => {
    const p_room_question_id = await id(body);
    await go("show_question", { p_room_question_id });
    return p_room_question_id;
  };
  const view = (p: SupabaseClient) => call(p, "get_room_state", { p_room_id: roomId });
  const closeAfterDeadline = async () => {
    const s = await state();
    await sleep(Date.parse(s.current.deadline_at) + s.current.grace_ms - Date.parse(s.server_now) + 30);
    return go("close_answering");
  };
  return { host, roomId, links, ps, state, go, id, show, view, closeAfterDeadline };
}
const submit = (p: SupabaseClient, id: string, selected: unknown, ms: number | null = null) =>
  call(p, "submit_answer", { p_room_question_id: id, p_selected: selected, p_client_elapsed_ms: ms });

describe.concurrent("進行", () => {
  it("段階ごとに、公開してよい値だけを返す", async () => {
    const g = await game([short(1, "Q1"), short(1, "Q2"), short(2, "Q3")]);
    const base = ["body", "id", "number", "period_number"];
    const keys = async (p: SupabaseClient) => Object.keys((await g.view(p)).question).sort();

    const id = await g.show("Q1");
    expect(await keys(g.ps[0])).toEqual(base);

    await g.go("start_answering");
    const answering = [...base, "choices", "deadline_at", "grace_ms", "time_limit_seconds"].sort();
    expect(await keys(g.ps[0])).toEqual(answering);
    const reply = await submit(g.ps[0], id, ["a"], 0);
    expect(Object.keys(reply).sort()).toEqual(["response_time_ms", "selected"]);
    expect(await keys(g.ps[0])).toEqual([...answering, "my_answer"].sort());
    expect(await keys(g.ps[1])).toEqual(answering);
    await submit(g.ps[1], id, ["b"], 0);

    await g.closeAfterDeadline();
    const distribution = [...answering, "my_answer", "answer_count", "distribution"].sort();
    expect(await keys(g.ps[0])).toEqual(distribution);

    await g.go("reveal_result");
    const views = await Promise.all(g.ps.map(g.view));
    expect(Object.keys(views[0].question).sort()).toEqual(
      [...distribution, "correct_answers", "correct_count", "is_final_of_period", "my_correct"].sort());
    expect(views.map((v) => v.question.my_correct)).toEqual([true, false]);
    expect(views[0].question.distribution.map((d: { count: number }) => d.count)).toEqual([1, 1, 0, 0]);
    expect(views[0].question).toMatchObject({ is_final_of_period: false, correct_answers: ["a"], correct_count: 1 });
  });

  it("最後まで進行でき、許可していない遷移は拒否する", async () => {
    const g = await game([short(1, "Q1"), short(1, "最終"), short(2, "Q3")]);
    for (const fn of ["start_answering", "close_answering", "reveal_result", "finish_period", "finish_game"]) {
      await expect(g.go(fn)).rejects.toThrow("invalid_transition");
    }
    await expect(g.show("Q3")).rejects.toThrow("question_unavailable");
    await g.show("最終");
    await expect(g.show("Q1")).rejects.toThrow("invalid_transition");
    await g.go("start_answering");
    await expect(g.go("close_answering")).rejects.toThrow("too_early");
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    // 最終問題の後は、残りの問題を出せない
    await expect(g.show("Q1")).rejects.toThrow("question_unavailable");
    await g.go("finish_period");
    await expect(g.go("finish_game")).rejects.toThrow("invalid_transition");

    await g.show("Q3");
    await g.go("start_answering");
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    await g.go("finish_period");
    expect((await g.go("finish_game")).status).toBe("game_finished");
    const { data } = await g.host.rpc("get_host_links", { p_room_id: g.roomId });
    expect(data.join_token).not.toBe(g.links.join_token);
  });

  it("連打しても一度しか進まない。司会者以外は進められない", async () => {
    const g = await game([short(1, "Q1")]);
    const p_room_question_id = await g.id("Q1");
    const { version } = await g.state();
    const args = { p_room_id: g.roomId, p_expected_version: version, p_room_question_id };
    await expect(call(g.ps[0], "show_question", args)).rejects.toThrow("not_host");
    const states = await Promise.all([1, 2, 3].map(() => call(g.host, "show_question", args)));
    expect(states.map((s) => [s.status, s.version])).toEqual(Array(3).fill(["question_preview", version + 1]));
  });

  it("参加者がいないと出題できない", async () => {
    const g = await game([short(1, "Q1")], 0);
    await expect(g.show("Q1")).rejects.toThrow("no_participants");
  });
});

describe.concurrent("回答", () => {
  it("同時に送っても1件だけ登録し、最初の回答を返す", async () => {
    const g = await game([q(1, "Q1")]);
    const id = await g.show("Q1");
    await expect(submit(g.ps[0], id, ["a"])).rejects.toThrow("answer_closed");
    await g.go("start_answering");
    const r = await Promise.all(["a", "b", "c", "d"].map((c) => submit(g.ps[0], id, [c], 0)));
    expect(new Set(r.map((x) => x.selected[0])).size).toBe(1);
    expect((await g.state()).current.answers).toHaveLength(1);
  });

  it("採用する時間を決める", async () => {
    const g = await game([q(1, "Q1")], 3);
    const extra = await user();
    await join(extra, g.roomId, "p3");
    const id = await g.show("Q1");
    await g.go("start_answering");
    await sleep(100);
    await submit(g.ps[0], id, ["a"], 50);
    await submit(g.ps[1], id, ["a"], 10000); // サーバー側の経過時間より長い
    await submit(g.ps[2], id, ["a"], -1);
    await submit(extra, id, ["a"], null); // リロードで計測値を失った
    const { answers } = (await g.state()).current;
    const of = (n: string) => answers.find((a: { nickname: string }) => a.nickname === n);
    expect(of("p0")).toMatchObject({ response_time_ms: 50, timing_source: "client", timing_gap: false });
    expect(["p1", "p2", "p3"].map((n) => of(n).client_elapsed_ms)).toEqual([10000, -1, null]);
    for (const n of ["p1", "p2", "p3"]) {
      expect(of(n).timing_source).toBe("server");
      expect(of(n).response_time_ms).toBe(of(n).server_elapsed_ms);
    }
  });

  it("猶予中は端末の計測値が制限時間内なら受け付け、計測値がなければ拒否する", async () => {
    const g = await game([short(1, "Q1")], 3);
    const id = await g.show("Q1");
    await g.go("start_answering");
    await sleep(1300);
    await submit(g.ps[0], id, ["a"], 900);
    await expect(submit(g.ps[1], id, ["a"])).rejects.toThrow("answer_closed");
    await sleep(900);
    // 司会者端末が締め切っていなくても、猶予の後は受け付けない
    await expect(submit(g.ps[2], id, ["a"], 900)).rejects.toThrow("answer_closed");
    expect((await g.state()).status).toBe("answering");
  });

  it("不正な選択、途中参加者、部外者の回答を拒否する", async () => {
    const g = await game([q(1, "Q1")], 1);
    const id = await g.show("Q1");
    await join(players[1], g.roomId, "途中参加");
    await g.go("start_answering");
    for (const bad of [[], ["z"], ["a", "a"], "a", null, [1]]) {
      await expect(submit(g.ps[0], id, bad)).rejects.toThrow("invalid_answer");
    }
    await expect(submit(players[1], id, ["a"])).rejects.toThrow("not_alive");
    expect((await g.view(players[1])).me.standing).toBe("spectator");
    await expect(submit(players[2], id, ["a"])).rejects.toThrow("not_member");
  });

  it("複数正解は、過不足なく選んだ場合だけ正解とする", async () => {
    const g = await game([short(1, "Q1", { correct_answers: ["a", "b"] })], 3);
    const id = await g.show("Q1");
    await g.go("start_answering");
    await Promise.all([submit(g.ps[0], id, ["b", "a"], 0), submit(g.ps[1], id, ["a"], 0), submit(g.ps[2], id, ["a", "b", "c"], 0)]);
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    const views = await Promise.all(g.ps.map(g.view));
    expect(views.map((v) => v.question.my_correct)).toEqual([true, false, false]);
  });
});
