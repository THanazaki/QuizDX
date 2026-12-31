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
  const { host, links } = await setup(questions);
  const ps = players.slice(0, count);
  await Promise.all(ps.map((p, i) => join(p, `p${i}`, links.join_token)));
  const state = () => call(host, "get_host_state");
  const go = async (fn: string, args = {}) =>
    call(host, fn, { p_expected_version: (await state()).version, ...args });
  const id = async (body: string) => (await state()).questions.find((x: { body: string }) => x.body === body).id as string;
  const show = async (body: string) => {
    const p_question_id = await id(body);
    await go("show_question", { p_question_id });
    return p_question_id;
  };
  const view = (p: SupabaseClient) => call(p, "get_session_state");
  const closeAfterDeadline = async (distribute = true) => {
    const s = await state();
    await sleep(Date.parse(s.current.deadline_at) + s.current.grace_ms - Date.parse(s.server_now) + 30);
    // 開発環境（WSL2）では、DBの時計が待ち時間より遅れることがあるため、締切前なら少し待って再試行する
    for (let i = 0; ; i++) {
      try {
        const closed = await go("close_answering");
        return distribute ? await go("show_distribution") : closed;
      } catch (e) {
        if (i >= 20 || !String(e).includes("too_early")) throw e;
        await sleep(100);
      }
    }
  };
  return { host, links, ps, state, go, id, show, view, closeAfterDeadline };
}
const submit = (p: SupabaseClient, id: string, selected: unknown, ms: number | null = null) =>
  call(p, "submit_answer", { p_question_id: id, p_selected: selected, p_client_elapsed_ms: ms });

describe("進行", () => {
  it("段階ごとに、公開してよい値だけを返す", async () => {
    const g = await game([short(1, "Q1"), short(1, "Q2"), short(2, "Q3")]);
    const base = ["body", "id", "media", "number", "period_number", "time_limit_seconds", "multiple", "correct_total", "kind"].sort();
    const keys = async (p: SupabaseClient) => Object.keys((await g.view(p)).question).sort();

    const id = await g.show("Q1");
    expect(await keys(g.ps[0])).toEqual(base);

    await g.go("start_answering");
    const answering = [...base, "choices", "deadline_at", "grace_ms", "answer_count"].sort();
    expect(await keys(g.ps[0])).toEqual(answering);
    const reply = await submit(g.ps[0], id, ["a"], 0);
    expect(Object.keys(reply).sort()).toEqual(["response_time_ms", "selected"]);
    expect(await keys(g.ps[0])).toEqual([...answering, "my_answer"].sort());
    expect(await keys(g.ps[1])).toEqual(answering);
    await submit(g.ps[1], id, ["b"], 0);

    // 締切後は、分布を司会者が表示するまで人数だけを返す
    expect((await g.closeAfterDeadline(false)).status).toBe("answer_closed");
    // 最終問題かどうかは、回答の締切後から返す（回答中は返さない）
    expect(await keys(g.ps[0])).toEqual([...answering, "my_answer", "is_final_of_period"].sort());
    await expect(g.go("reveal_result")).rejects.toThrow("invalid_transition");
    await g.go("show_distribution");
    const distribution = [...answering, "my_answer", "is_final_of_period", "distribution"].sort();
    expect(await keys(g.ps[0])).toEqual(distribution);
    expect(await g.view(g.ps[0])).not.toHaveProperty("outcome");
    expect((await g.view(g.ps[0])).alive_count).toBe(2);

    await g.go("reveal_result");
    const views = await Promise.all(g.ps.map(g.view));
    expect(Object.keys(views[0].question).sort()).toEqual(
      [...distribution, "correct_answers", "correct_count", "my_correct"].sort());
    expect(views.map((v) => v.question.my_correct)).toEqual([true, false]);
    expect(views[0]).not.toHaveProperty("final");
    expect(views[0].question.distribution.map((d: { count: number }) => d.count)).toEqual([1, 1, 0, 0]);
    expect(views[0].question).toMatchObject({ is_final_of_period: false, correct_answers: ["a"], correct_count: 1 });
  });

  it("最後まで進行でき、許可していない遷移は拒否する", async () => {
    const g = await game([short(1, "Q1"), short(1, "最終"), short(2, "Q3")]);
    for (const fn of ["start_answering", "close_answering", "show_distribution", "reveal_result", "start_ranking", "reveal_ranking", "finish_period", "finish_game"]) {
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
    const { data } = await g.host.rpc("get_host_links");
    expect(data.join_token).not.toBe(g.links.join_token);
  });

  it("連打しても一度しか進まない。司会者以外は進められない", async () => {
    const g = await game([short(1, "Q1")]);
    const p_question_id = await g.id("Q1");
    const { version } = await g.state();
    const args = { p_expected_version: version, p_question_id };
    await expect(call(g.ps[0], "show_question", args)).rejects.toThrow("not_host");
    const states = await Promise.all([1, 2, 3].map(() => call(g.host, "show_question", args)));
    expect(states.map((s) => [s.status, s.version])).toEqual(Array(3).fill(["question_preview", version + 1]));
  });

  it("参加者がいないと出題できない", async () => {
    const g = await game([short(1, "Q1")], 0);
    await expect(g.show("Q1")).rejects.toThrow("no_participants");
  });
});

describe("回答", () => {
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
    await join(extra, "p3", g.links.join_token);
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
    await join(players[1], "途中参加", g.links.join_token);
    await g.go("start_answering");
    for (const bad of [[], ["z"], ["a", "a"], "a", null, [1]]) {
      await expect(submit(g.ps[0], id, bad)).rejects.toThrow("invalid_answer");
    }
    await expect(submit(players[1], id, ["a"])).rejects.toThrow("not_alive");
    expect((await g.view(players[1])).me.standing).toBe("spectator");
    await expect(submit(players[2], id, ["a"])).rejects.toThrow("not_member");
  });

  it("複数正解は、過不足なく選んだ場合だけ正解とする", async () => {
    const g = await game([short(1, "Q1", { correct_answers: ["a", "b"], multiple: true }), short(1, "Q2")], 3);
    expect((await g.state()).questions[0]).toMatchObject({ multiple: true });
    const id = await g.show("Q1");
    expect((await g.view(g.ps[0])).question).toMatchObject({ multiple: true, correct_total: 2 }); // 出題時から「正解は2つ」と知らせる
    await g.go("start_answering");
    await Promise.all([submit(g.ps[0], id, ["b", "a"], 0), submit(g.ps[1], id, ["a"], 0), submit(g.ps[2], id, ["a", "b", "c"], 0)]);
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    const views = await Promise.all(g.ps.map(g.view));
    expect(views.map((v) => v.question.my_correct)).toEqual([true, false, false]);
  });
});

type Game = Awaited<ReturnType<typeof game>>;
type Answer = [choice: string, ms: number] | null;

/** 1問を出題から正解発表まで進める。回答は並び順にサーバーへ届く。 */
async function round(g: Game, body: string, answers: Answer[]) {
  const id = await g.show(body);
  await g.go("start_answering");
  await sleep(100);
  for (const [i, a] of answers.entries()) if (a) await submit(g.ps[i], id, [a[0]], a[1]);
  await g.closeAfterDeadline();
  const s = await g.go("reveal_result");
  if (!s.ranking_pending) return s;
  await g.go("start_ranking"); // 最後の1人を除いて押した順を表示
  return g.go("reveal_ranking"); // 最遅（最終問題は最速）の発表
}
const summary = (s: { outcome: { eliminated: { nickname: string; reason: string }[]; champion?: { nickname: string } | null } }) => ({
  eliminated: Object.fromEntries(s.outcome.eliminated.map((e) => [e.nickname, e.reason])),
  champion: s.outcome.champion === undefined ? "継続" : (s.outcome.champion?.nickname ?? "なし"),
});

describe("判定", () => {
  const wrong2 = { p0: "wrong", p1: "wrong" };
  const none2 = { p0: "no_answer", p1: "no_answer" };
  it.each<[string, boolean, Answer[], string, Record<string, string>]>([
    ["2名とも正解", false, [["a", 10], ["a", 20]], "p0", { p1: "slowest" }],
    ["3名とも正解", false, [["a", 10], ["a", 30], ["a", 20]], "継続", { p1: "slowest" }],
    ["1名だけ正解", false, [["b", 10], ["a", 20], null], "p1", { p0: "wrong", p2: "no_answer" }],
    ["全員不正解", false, [["b", 10], ["c", 20]], "なし", wrong2],
    ["全員未回答", false, [null, null], "なし", none2],
    ["同タイムは受信が遅い方が最遅", false, [["a", 50], ["a", 50], ["a", 50]], "継続", { p2: "slowest" }],
    ["受信順より計測時間を優先", false, [["a", 50], ["a", 10]], "p1", { p0: "slowest" }],
    ["2名とも正解", true, [["a", 20], ["a", 10]], "p1", {}],
    ["3名とも正解", true, [["a", 30], ["a", 10], ["a", 20]], "p1", {}],
    ["1名だけ正解", true, [["b", 10], ["a", 20], null], "p1", { p0: "wrong", p2: "no_answer" }],
    ["全員不正解", true, [["b", 10], ["c", 20]], "なし", wrong2],
    ["全員未回答", true, [null, null], "なし", none2],
    ["同タイムは受信が早い方が先着", true, [["a", 50], ["a", 50]], "p0", {}],
  ])("%s（最終問題: %s）", async (_, final, answers, champion, eliminated) => {
    const g = await game(final ? [short(1, "Q1")] : [short(1, "Q1"), short(1, "Q2")], answers.length);
    const s = await round(g, "Q1", answers);
    expect(summary(s)).toEqual({ champion, eliminated });
    expect(s.outcome.period_ended).toBe(champion !== "継続");
    expect(s.next_period_number).toBe(champion === "継続" ? 1 : null);
    expect((await g.view(g.ps[0])).outcome).toEqual(s.outcome);
  });

  it("失格者は次のピリオドで復活し、最遅で失格した問題も正解数に含める", async () => {
    const g = await game([short(1, "Q1"), short(1, "Q2"), short(2, "Q3")], 3);
    await round(g, "Q1", [["a", 10], ["a", 20], ["a", 30]]);
    const id = await g.show("Q2");
    await g.go("start_answering");
    await expect(submit(g.ps[2], id, ["a"], 0)).rejects.toThrow("not_alive");
    expect((await g.view(g.ps[2])).me.standing).toBe("eliminated");
    const late = await user();
    await join(late, "途中参加", g.links.join_token);
    const standings = async () => Object.fromEntries((await g.state()).participants
      .map((p: { nickname: string; standing: string }) => [p.nickname, p.standing]));
    expect(await standings()).toEqual({ p0: "alive", p1: "alive", p2: "eliminated", 途中参加: "spectator" });
    await sleep(100);
    await submit(g.ps[0], id, ["b"], 10);
    await submit(g.ps[1], id, ["a"], 40);
    await g.closeAfterDeadline();
    // 再送しても、判定は一度しか行わない
    const { version } = await g.state();
    const args = { p_expected_version: version };
    const twice = await Promise.all([1, 2].map(() => call(g.host, "reveal_result", args)));
    expect(twice.map(summary)).toEqual(Array(2).fill({ champion: "p1", eliminated: { p0: "wrong" } }));
    await expect(g.go("finish_period")).rejects.toThrow("invalid_transition"); // 最速の発表が先
    await g.go("start_ranking");
    await g.go("reveal_ranking");
    await g.go("finish_period");

    const s = await round(g, "Q3", [["a", 50], null, ["a", 10]]);
    expect(summary(s)).toEqual({ champion: "p2", eliminated: { p1: "no_answer", 途中参加: "no_answer" } });
    expect(await standings()).toEqual({ p0: "alive", p1: "eliminated", p2: "alive", 途中参加: "eliminated" });
    await g.go("finish_period");
    await g.go("finish_game");
    for (let i = 0; i < 3; i++) await g.go("reveal_final_next"); // 総合成績を、最下位から1人ずつ表示
    const { final, outcome } = await g.view(g.ps[0]);
    expect(outcome).toBeUndefined();
    expect(final.ranking.map((r: Record<string, unknown>) => [r.rank, r.nickname, r.correct_count, r.total_ms])).toEqual([
      [1, "p2", 2, 40], [2, "p0", 2, 60], [2, "p1", 2, 60]]);
    expect(final.period_champions).toEqual([{ period_number: 1, nickname: "p1" }, { period_number: 2, nickname: "p2" }]);
  });

  it("最遅の人は、司会者が発表するまで公開端末・解答者に返さない", async () => {
    const g = await game([short(1, "Q1"), short(1, "Q2")], 3);
    const id = await g.show("Q1");
    await g.go("start_answering");
    await sleep(100);
    await submit(g.ps[0], id, ["a"], 10);
    await submit(g.ps[1], id, ["a"], 20);
    await submit(g.ps[2], id, ["a"], 30);
    expect((await g.view(g.ps[0])).question.answer_count).toBe(3);
    await g.closeAfterDeadline();
    const s = await g.go("reveal_result");
    expect(s.ranking_pending).toBe(true);
    expect(s.outcome.eliminated.map((e: { nickname: string }) => e.nickname)).toEqual(["p2"]); // 司会者には見える
    // 正解発表では正解だけを出す。押した順は、司会者が表示するまで返さない
    const first = await g.view(g.ps[2]);
    expect(first).not.toHaveProperty("ranking");
    expect(first.outcome).toMatchObject({ pending: true, eliminated: [] });
    await expect(g.go("reveal_ranking")).rejects.toThrow("invalid_transition");
    await g.go("start_ranking");
    await expect(g.go("start_ranking")).rejects.toThrow("invalid_transition");
    const v = await g.view(g.ps[2]);
    expect(v.outcome).toMatchObject({ pending: true, eliminated: [] });
    expect(v.outcome).not.toHaveProperty("champion");
    expect(v.ranking).toMatchObject({ kind: "slowest", pending: true, correct_count: 3 });
    expect(v.ranking.entries.map((e: { nickname: string }) => e.nickname)).toEqual(["p0", "p1"]);
    expect([v.alive_count, v.me.standing]).toEqual([3, "alive"]);
    await expect(g.show("Q2")).rejects.toThrow("invalid_transition");

    await g.go("reveal_ranking");
    const after = await g.view(g.ps[2]);
    expect(after.ranking.entries.map((e: { nickname: string }) => e.nickname)).toEqual(["p0", "p1", "p2"]);
    expect(after.outcome.eliminated).toMatchObject([{ nickname: "p2", reason: "slowest" }]);
    expect([after.alive_count, after.me.standing]).toEqual([2, "eliminated"]);
    await g.show("Q2");
  });

  it("最終問題では最速の人を、司会者が発表するまで伏せ、遅い順に最大10人を返す", async () => {
    const g = await game([short(1, "Q1")], 3);
    const id = await g.show("Q1");
    await g.go("start_answering");
    await sleep(100);
    await submit(g.ps[0], id, ["a"], 10);
    await submit(g.ps[1], id, ["a"], 20);
    await submit(g.ps[2], id, ["b"], 5);
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    const first = await g.view(g.ps[0]);
    expect(first).not.toHaveProperty("ranking");
    expect(first.outcome.eliminated).toEqual([]); // 不正解の人も、押した順の表示まで伏せる
    expect((await g.view(g.ps[2])).me.standing).toBe("alive");
    await g.go("start_ranking");
    const v = await g.view(g.ps[0]);
    expect(v.outcome.eliminated).toMatchObject([{ nickname: "p2", reason: "wrong" }]);
    expect(v.ranking).toMatchObject({ kind: "fastest", pending: true });
    expect(v.ranking.entries.map((e: { nickname: string }) => e.nickname)).toEqual(["p1"]);
    expect(v.outcome).not.toHaveProperty("champion");
    await g.go("reveal_ranking");
    const after = await g.view(g.ps[0]);
    expect(after.ranking.entries.map((e: { nickname: string }) => e.nickname)).toEqual(["p1", "p0"]);
    expect(after.outcome.champion.nickname).toBe("p0");
  });

  it("正解数と合計時間が同じなら同時優勝。正解がない人は含めない", async () => {
    const g = await game([short(1, "Q1")], 3);
    await round(g, "Q1", [["a", 50], ["a", 50], ["b", 10]]);
    await g.go("finish_period");
    const { final } = await g.go("finish_game");
    expect(final.ranking.map((r: Record<string, unknown>) => [r.rank, r.nickname])).toEqual([[1, "p0"], [1, "p1"]]);
  });

  it("正解が1問もなくても全員を順位に載せ、総合優勝はなし", async () => {
    const g = await game([short(1, "Q1")]);
    await round(g, "Q1", [["b", 10], null]);
    await g.go("finish_period");
    expect((await g.go("finish_game")).final).toMatchObject({
      ranking: [{ nickname: "p0", correct_count: 0, total_ms: 0, rank: 1 }, { nickname: "p1", correct_count: 0, total_ms: 0, rank: 1 }],
      total: 2, period_champions: [{ period_number: 1, nickname: null }],
    });
  });
});

describe("並べ替えクイズ", () => {
  const order = (body: string) =>
    short(1, body, { kind: "order", correct_answers: ["c", "a", "d", "b"] });

  /** 最終問題（1問）を終え、チャンピオンを p0 にする。そのあとのボーナスの出題に進める状態にする。 */
  async function bonusGame(count = 3, finalAnswers: Answer[] = [["a", 10], ["b", 20], ["b", 30]]) {
    const g = await game([short(1, "最終"), order("並べ替え")], count);
    await round(g, "最終", finalAnswers.slice(0, count));
    return g;
  }

  it("チャンピオンの答え→正解を1番目・2番目・3・4番目の順に公開。成績や生存・失格には影響しない", async () => {
    const g = await bonusGame();
    expect((await g.state()).bonus_question_id).toBeTruthy();
    const id = await g.show("並べ替え");
    await g.go("start_answering");
    // 失格した人も含めて、全員が回答できる
    await expect(submit(g.ps[1], id, ["c"], 0)).rejects.toThrow("invalid_answer");
    await submit(g.ps[0], id, ["a", "b", "c", "d"], 5); // チャンピオン: 不正解
    await submit(g.ps[1], id, ["c", "a", "d", "b"], 20); // 失格者: 正解
    await submit(g.ps[2], id, ["c", "a", "d", "b"], 10); // 失格者: 正解
    await g.closeAfterDeadline(false);
    await g.go("show_distribution");
    const shown = (await g.view(g.ps[1])).question;
    expect(shown.champion_answer).toMatchObject({ nickname: "p0", selected: ["a", "b", "c", "d"] });
    expect(shown).not.toHaveProperty("distribution");
    expect(shown).not.toHaveProperty("correct_answers");
    await g.go("reveal_result");
    const stage = async () => (await g.view(g.ps[1])).question;
    expect((await stage()).correct_answers).toEqual([]);
    await expect(g.go("finish_period")).rejects.toThrow("invalid_transition"); // 正解の公開が先
    await expect(g.go("reveal_order_winners")).rejects.toThrow("invalid_transition");
    await g.go("reveal_order_step");
    expect((await stage()).correct_answers).toEqual(["c"]);
    await g.go("reveal_order_step");
    expect((await stage()).correct_answers).toEqual(["c", "a"]);
    expect(await stage()).not.toHaveProperty("my_correct");
    await g.go("reveal_order_step");
    expect(await stage()).toMatchObject({ correct_answers: ["c", "a", "d", "b"], my_correct: true, champion_correct: false });
    await expect(g.go("reveal_order_step")).rejects.toThrow("invalid_transition");
    // チャンピオンが不正解なので、ほかの正解者を回答した順に公開できる
    expect(await stage()).not.toHaveProperty("order_winners");
    await g.go("reveal_order_winners");
    expect((await stage()).order_winners.map((w: { nickname: string }) => w.nickname)).toEqual(["p1", "p2"]);
    await expect(g.go("reveal_order_winners")).rejects.toThrow("invalid_transition");
    await g.go("finish_period");
    await g.go("finish_game");
    // 総合成績には含めない（正解は最終問題の分だけ）
    const { final } = await g.state();
    expect(final.ranking.map((r: { nickname: string; correct_count: number }) => [r.nickname, r.correct_count])).toEqual([["p0", 1], ["p1", 0], ["p2", 0]]);
  });

  it("チャンピオンが正解なら、ほかの正解者の公開はできない。チャンピオンがいないピリオドでは出せない", async () => {
    const g = await bonusGame(2);
    const id = await g.show("並べ替え");
    await g.go("start_answering");
    await submit(g.ps[0], id, ["c", "a", "d", "b"], 5);
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    for (let i = 0; i < 3; i++) await g.go("reveal_order_step");
    expect((await g.view(g.ps[0])).question).toMatchObject({ my_correct: true, champion_correct: true });
    await expect(g.go("reveal_order_winners")).rejects.toThrow("invalid_transition");

    const none = await bonusGame(2, [["b", 10], ["b", 20]]); // 全員不正解: チャンピオンなし
    expect((await none.state()).bonus_question_id).toBeNull();
    await expect(none.show("並べ替え")).rejects.toThrow("question_unavailable");
  });

  it("選択肢の補足情報は、出題中は返さず、正解の位置を公開したときにその選択肢の分だけ返す", async () => {
    const choices = ["a", "b", "c", "d"].map((id) => ({ id, text: `選択肢${id}`, note: `補足${id}` }));
    const note = short(1, "並べ替え", { kind: "order", correct_answers: ["c", "a", "d", "b"], choices });
    const g = await game([short(1, "最終"), note], 2);
    await round(g, "最終", [["a", 10], ["b", 20]]);
    await g.show("並べ替え");
    await g.go("start_answering");
    expect(JSON.stringify((await g.view(g.ps[1])).question)).not.toContain("補足");
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    expect(JSON.stringify((await g.view(g.ps[1])).question)).not.toContain("補足");
    await g.go("reveal_order_step");
    expect((await g.view(g.ps[1])).question.choice_notes).toEqual({ c: "補足c" });
    await g.go("reveal_order_step");
    expect((await g.view(g.ps[1])).question.choice_notes).toEqual({ c: "補足c", a: "補足a" });
    await g.go("reveal_order_step");
    expect(Object.keys((await g.view(g.ps[1])).question.choice_notes).sort()).toEqual(["a", "b", "c", "d"]);
    const long = choices.map((c, i) => (i ? c : { ...c, note: "あ".repeat(201) }));
    await expect(call(players[0], "save_quiz", { p_quiz_id: null, p_title: "t", p_questions: [short(1, "x", { kind: "order", correct_answers: ["a", "b", "c", "d"], choices: long })] })).rejects.toThrow();
  });

  it("ピリオドを終了したあとでも、ボーナスを出題できる。終了後はもう一度ピリオドを終了する", async () => {
    const g = await bonusGame(2);
    await g.go("finish_period");
    expect((await g.state()).bonus_question_id).toBeTruthy();
    const id = await g.show("並べ替え");
    await g.go("start_answering");
    await submit(g.ps[1], id, ["c", "a", "d", "b"], 5);
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    for (let i = 0; i < 3; i++) await g.go("reveal_order_step");
    expect((await g.view(g.ps[1])).question.my_correct).toBe(true);
    await g.go("finish_period");
    expect((await g.state()).bonus_question_id).toBeNull(); // 出題済み
    await g.go("finish_game");
  });

  it("選択肢が2つの並べ替えは2回で公開する", async () => {
    const two = short(1, "二つ", { kind: "order", correct_answers: ["b", "a"], choices: [{ id: "a", text: "A" }, { id: "b", text: "B" }] });
    const g = await game([short(1, "最終"), two], 2);
    await round(g, "最終", [["a", 10], ["b", 20]]);
    await g.show("二つ");
    await g.go("start_answering");
    await g.closeAfterDeadline();
    await g.go("reveal_result");
    await g.go("reveal_order_step");
    expect((await g.view(g.ps[0])).question.correct_answers).toEqual(["b"]);
    await g.go("reveal_order_step");
    expect((await g.view(g.ps[0])).question.correct_answers).toEqual(["b", "a"]);
    await expect(g.go("reveal_order_step")).rejects.toThrow("invalid_transition");
  });

  it.each([
    ["ピリオドの最後でない", [short(1, "z"), order("x"), short(1, "y")], "order_not_last"],
    ["最終問題がない", [order("x")], "order_not_last"],
    ["複数正解の指定がない", [short(1, "x", { correct_answers: ["a", "b"] })], "invalid_question"],
    ["正解に順番の抜けがある", [short(1, "x", { kind: "order", correct_answers: ["a"] })], "invalid_question"],
    ["種類が不明", [short(1, "x", { kind: "other" })], "invalid_question"],
  ])("保存を拒否する: %s", async (_, questions, code) => {
    await expect(call(players[0], "save_quiz", { p_quiz_id: null, p_title: "t", p_questions: questions })).rejects.toThrow(code);
  });
});

describe("問題作成ルール", () => {
  const img = (n: string) => ({ kind: "image", path: `00000000-0000-4000-8000-00000000000${n}/00000000-0000-4000-8000-00000000000${n}.png` });
  it("2〜6択の問題を出題でき、選択肢の画像は回答開始まで、問題文の画像は出題から返す", async () => {
    const six = "abcdef".split("").map((id, i) => ({ id, text: i === 1 ? "" : `選択肢${id}`, ...(i === 1 ? { media: img("2") } : {}) }));
    const g = await game([
      short(1, "六択", { choices: six, correct_answers: ["b"], media: img("1") }),
      short(1, "二択", { choices: six.slice(0, 2).map((c) => ({ ...c, text: c.text || "x" })), correct_answers: ["a"] }),
    ]);
    const id = await g.show("六択");
    const pre = (await g.view(g.ps[0])).question;
    expect(pre.media).toEqual(img("1"));
    expect(pre).not.toHaveProperty("choices"); // 選択肢の画像は、回答開始まで返さない
    await g.go("start_answering");
    const q = (await g.view(g.ps[0])).question;
    expect(q.choices).toHaveLength(6);
    expect(q.choices[1].media).toEqual(img("2"));
    await submit(g.ps[0], id, ["b"], 5);
  });

  it("正解を後で決める問題は、司会者が選ぶまで正解発表できない", async () => {
    const g = await game([short(1, "後決め", { correct_answers: [] }), short(1, "最終")]);
    const id = await g.show("後決め");
    await g.go("start_answering");
    await submit(g.ps[0], id, ["c"], 10);
    await submit(g.ps[1], id, ["a"], 20);
    await expect(g.go("set_correct_answers", { p_ids: ["c"] })).rejects.toThrow("invalid_transition"); // 締切前
    await g.closeAfterDeadline();
    await expect(g.go("reveal_result")).rejects.toThrow("correct_not_set");
    await expect(g.go("set_correct_answers", { p_ids: ["z"] })).rejects.toThrow("invalid_question");
    expect((await g.state()).questions.find((x: { body: string }) => x.body === "後決め")).toMatchObject({ correct_unset: true });
    await g.go("set_correct_answers", { p_ids: ["c"] });
    const s = await g.go("reveal_result");
    expect((await g.view(g.ps[0])).question).toMatchObject({ correct_answers: ["c"], my_correct: true });
    expect(s.status).toBe("result");
  });

  it("正解を設定済みの問題は、司会者が正解を変えられない", async () => {
    const g = await game([short(1, "Q1"), short(1, "最終")]);
    await g.show("Q1");
    await g.go("start_answering");
    await g.closeAfterDeadline();
    await expect(g.go("set_correct_answers", { p_ids: ["b"] })).rejects.toThrow("invalid_transition");
  });

  it("総合成績は、司会者の操作で10位から1人ずつ公開する。11位以下は先に返す", async () => {
    const g = await game([short(1, "Q1")], 3);
    await round(g, "Q1", [["a", 10], ["a", 20], ["a", 30]]);
    await g.go("finish_period");
    await g.go("finish_game");
    const names = async () => (await g.view(g.ps[2])).final.ranking.map((r: { nickname: string }) => r.nickname);
    expect(await names()).toEqual([]);
    await g.go("reveal_final_next");
    expect(await names()).toEqual(["p2"]);
    expect((await g.view(g.ps[2])).final).toMatchObject({ total: 3, top_count: 3, revealed: 1 });
    await g.go("reveal_final_next");
    await g.go("reveal_final_next");
    expect(await names()).toEqual(["p0", "p1", "p2"]);
    await expect(g.go("reveal_final_next")).rejects.toThrow("invalid_transition");
    // 司会者には、公開前から全順位を返す
    expect((await g.state()).final.ranking).toHaveLength(3);
  });
});
