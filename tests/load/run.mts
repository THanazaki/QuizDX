// 100人の同時参加・同時回答の負荷試験: npm run test:load
// 実際の端末と同じく、匿名認証 → 参加 → Realtime購読 → 通知を受けて再取得 → 回答、の順に動かす。
// 人数分の匿名サインインを行うため、1時間あたりの回数制限に注意する。
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { resetSession } from "../admin.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
const PLAYERS = Number(process.env.PLAYERS ?? 100);
const JOIN_SPREAD_MS = Number(process.env.JOIN_SPREAD_MS ?? 5000);
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url) && !process.argv.includes("--allow-remote")) {
  throw new Error("ローカル以外に負荷をかける場合は --allow-remote を付けてください。");
}

type State = {
  version: number;
  status: string;
  server_now: string;
  alive_count: number;
  me: { entry_id: string; standing: string };
  question?: { id: string; deadline_at?: string; my_answer?: { selected: string[]; response_time_ms: number }; my_correct?: boolean };
  outcome?: { eliminated: { entry_id: string; reason: string }[]; champion?: { entry_id: string } | null };
};
type Sent = { choice: string; elapsed: number };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const failures: string[] = [];
const check = (ok: boolean, label: string) => {
  console.log(`  ${ok ? "OK" : "NG"}  ${label}`);
  if (!ok) failures.push(label);
};
const stats = (label: string, values: number[]) => {
  const v = [...values].sort((a, b) => a - b);
  const at = (p: number) => Math.round(v[Math.min(v.length - 1, Math.floor(v.length * p))]);
  console.log(`  ${label}: 中央値 ${at(0.5)} / 95% ${at(0.95)} / 最大 ${at(1)} ms（${v.length}件）`);
};

const errors = new Map<string, number>();
const countError = (where: string, e: unknown) => {
  const k = `${where}: ${(e as Error)?.message ?? e}`;
  errors.set(k, (errors.get(k) ?? 0) + 1);
};

async function login() {
  const c = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await c.auth.signInAnonymously();
  if (error) throw new Error(`サインイン: ${error.message}`);
  return c;
}
async function rpc<T>(c: SupabaseClient, fn: string, args: object): Promise<T> {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

class Player {
  state: State | null = null;
  entryId = "";
  seen = new Map<number, { at: number; by: string }>(); // version → 画面に反映した時刻ときっかけ
  notified = new Map<number, number>();
  private timer?: ReturnType<typeof setTimeout>;
  c: SupabaseClient;
  constructor(c: SupabaseClient) {
    this.c = c;
  }

  async refresh(by: string) {
    try {
      const s = await rpc<State>(this.c, "get_session_state", {});
      if (this.state && s.version < this.state.version) return;
      if (!this.seen.has(s.version)) this.seen.set(s.version, { at: performance.now(), by });
      this.state = s;
    } catch (e) {
      countError("状態の取得", e);
    }
  }
  async start() {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("購読が30秒以内に完了しない")), 30000);
      this.c.channel("session_state:1", { config: { private: true } })
        .on("broadcast", { event: "changed" }, ({ payload }) => {
          this.notified.set(payload.version, performance.now());
          if (payload.version > (this.state?.version ?? 0)) void this.refresh("通知");
        })
        .subscribe((status, e) => {
          if (status === "SUBSCRIBED") {
            clearTimeout(timeout);
            resolve();
          } else if (status !== "CLOSED") countError(`購読 ${status}`, e ?? "");
        });
    });
    await this.refresh("初回");
    const poll = () => {
      this.timer = setTimeout(async () => {
        await this.refresh("定期取得");
        if (this.timer) poll();
      }, 10000 * (0.85 + Math.random() * 0.3));
    };
    poll();
  }
  async stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.c.removeAllChannels();
  }
}

const until = async (cond: () => boolean, label: string, ms = 15000) => {
  const limit = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > limit) return check(false, `${label}（${ms / 1000}秒以内）`);
    await sleep(10);
  }
};

// 準備: 1問目だけ最終問題でなく、以降は全員が復活して1問ずつ答える
const rounds = [
  { body: "R1", period: 1, name: "全員が同時に回答（最終問題以外、全員に二重送信）", mode: "burst", double: true },
  { body: "R2", period: 1, name: "生存者が同時に回答（最終問題）", mode: "burst", double: false },
  { body: "R3", period: 2, name: "全員が同時に回答", mode: "burst", double: false },
  { body: "R4", period: 3, name: "3秒間に散らばって回答", mode: "spread", double: false },
  { body: "R5", period: 4, name: "締切の0〜300ミリ秒前に集中して回答", mode: "deadline", double: false },
  { body: "R6", period: 5, name: "締切の50ミリ秒前に全員が同時に回答", mode: "last", double: false },
] as const;
const LIMIT_S = 6;

await resetSession();
const host = await login();
await rpc(host, "claim_session_host", {});
const quizId = await rpc<string>(host, "save_quiz", {
  p_quiz_id: null, p_title: "負荷試験",
  p_questions: rounds.map((r) => ({
    period_number: r.period, body: r.body, time_limit_seconds: LIMIT_S, correct_answers: ["a"],
    choices: ["a", "b", "c", "d"].map((id) => ({ id, text: id })),
  })),
});
await rpc(host, "set_session_quiz", { p_quiz_id: quizId });
const links = await rpc<{ join_token: string }>(host, "get_host_links", {});

type HostState = {
  version: number; status: string; server_now: string; ranking_pending?: boolean;
  participants: unknown[]; questions: { id: string; body: string }[];
  current: {
    deadline_at: string; grace_ms: number; distribution: { choice_id: string; count: number }[];
    answers: { entry_id: string; selected: string[]; response_time_ms: number; server_elapsed_ms: number; timing_source: string; timing_gap: boolean }[];
  };
  outcome: State["outcome"];
};
const hostState = () => rpc<HostState>(host, "get_host_state", {});
const go = async (fn: string, args = {}) => {
  const { version } = await hostState();
  const at = performance.now();
  const s = await rpc<HostState>(host, fn, { p_expected_version: version, ...args });
  return { s, at };
};

console.log(`\n■ 参加: ${PLAYERS}人が${JOIN_SPREAD_MS / 1000}秒間に参加`);
const joinMs: number[] = [];
const joined = await Promise.allSettled(Array.from({ length: PLAYERS }, async (_, i) => {
  await sleep((i / PLAYERS) * JOIN_SPREAD_MS);
  const t = performance.now();
  const p = new Player(await login());
  p.entryId = (await rpc<{ entry_id: string }>(p.c, "join_session", { p_nickname: `負荷${i}`, p_token: links.join_token })).entry_id;
  await p.start();
  joinMs.push(performance.now() - t);
  return p;
}));
for (const j of joined) if (j.status === "rejected") countError("参加", j.reason);
const players = joined.flatMap((j) => (j.status === "fulfilled" ? [j.value] : []));
if (joinMs.length) stats("サインインから購読完了まで", joinMs);
check(players.length === PLAYERS, `参加できた人数 ${players.length} / ${PLAYERS}`);
check((await hostState()).participants.length === players.length, "DBの参加者数が一致");

const delivered: number[] = [];
const versions: number[] = [];
async function waitAll(version: number, at: number, label: string) {
  versions.push(version);
  await until(() => players.every((p) => (p.state?.version ?? 0) >= version), `全端末に反映: ${label}`);
  for (const p of players) {
    const seen = p.seen.get(version);
    if (seen) delivered.push(seen.at - at);
  }
}

for (const [ri, r] of rounds.entries()) {
  console.log(`\n■ ${r.name}`);
  const q = (await hostState()).questions.find((x) => x.body === r.body)!;
  const shown = await go("show_question", { p_question_id: q.id });
  await waitAll(shown.s.version, shown.at, "問題文");
  const alive = players.filter((p) => p.state?.me.standing === "alive");
  const started = await go("start_answering");
  const deadline = started.at + LIMIT_S * 1000; // 実際の締切より、開始の処理時間の分だけ早い
  // 司会者端末は回答受付中、1秒ごとに状況を取得する
  let polling = true;
  const hostPoll = (async () => {
    while (polling) {
      await hostState().catch((e) => countError("司会者の取得", e));
      await sleep(1000);
    }
  })();

  const submitMs: number[] = [];
  const sent = new Map<string, Sent>();
  const burstAt = started.at + 2000;
  await Promise.all(alive.map(async (p, i) => {
    await until(() => p.state?.status === "answering", "選択肢の表示", LIMIT_S * 1000);
    const shownAt = p.seen.get(started.s.version)?.at ?? performance.now();
    const tapAt = r.mode === "burst" ? burstAt : r.mode === "spread" ? shownAt + Math.random() * 3000
      : r.mode === "last" ? deadline - 50 : deadline - Math.random() * 300;
    await sleep(tapAt - performance.now());
    const now = performance.now();
    const mine: Sent = { choice: i % 2 === 0 ? "a" : "bcd"[i % 3], elapsed: Math.round(now - shownAt) };
    const submit = async (choice: string) => {
      const reply = await rpc<{ selected: string[] }>(p.c, "submit_answer", { p_question_id: q.id, p_selected: [choice], p_client_elapsed_ms: mine.elapsed });
      submitMs.push(performance.now() - now);
      return reply.selected[0];
    };
    try {
      const replies = await Promise.all(r.double ? [submit(mine.choice), submit("d")] : [submit(mine.choice)]);
      if (new Set(replies).size !== 1) countError("二重送信の応答が食い違う", replies.join());
      sent.set(p.entryId, { ...mine, choice: replies[0] }); // サーバーが採用したと答えた選択
      await p.refresh("回答後");
    } catch (e) {
      countError("回答", e);
    }
  }));
  polling = false;
  await hostPoll;

  const before = await hostState();
  await sleep(Date.parse(before.current.deadline_at) + before.current.grace_ms - Date.parse(before.server_now) + 30);
  // 開発環境（WSL2）では、DBの時計が待ち時間より遅れることがあるため、締切前なら少し待って再試行する
  const closed = await (async () => {
    for (let i = 0; ; i++) {
      try {
        return await go("close_answering");
      } catch (e) {
        if (i >= 20 || !String(e).includes("too_early")) throw e;
        await sleep(100);
      }
    }
  })();
  await waitAll(closed.s.version, closed.at, "回答締切");
  const shownDistribution = await go("show_distribution");
  await waitAll(shownDistribution.s.version, shownDistribution.at, "分布");
  const { answers, distribution } = closed.s.current;
  if (submitMs.length) stats("回答の応答時間", submitMs);
  stats("計測差（サーバー経過 − 端末計測）", answers.map((a) => a.server_elapsed_ms - sent.get(a.entry_id)!.elapsed));
  check(sent.size === alive.length && answers.length === alive.length, `回答の欠落なし: 対象 ${alive.length} / 受付の応答 ${sent.size} / DB ${answers.length}`);
  check(new Set(answers.map((a) => a.entry_id)).size === answers.length, "二重登録なし");
  check(answers.every((a) => a.selected[0] === sent.get(a.entry_id)?.choice), "保存された選択が応答と一致");
  check(answers.every((a) => a.timing_source === "client" && a.response_time_ms === sent.get(a.entry_id)?.elapsed), "端末の計測値を採用");
  check(distribution.every((d) => d.count === [...sent.values()].filter((s) => s.choice === d.choice_id).length), "分布が送信内容と一致");
  console.log(`  計測差の印が付いた回答: ${answers.filter((a) => a.timing_gap).length}件`);

  const result = await go("reveal_result");
  await waitAll(result.s.version, result.at, "正解");
  // 最遅（最終問題は最速）の発表。発表前は、端末に失格者もチャンピオンも届かない
  let revealed = result;
  if (result.s.ranking_pending) {
    const started = await go("start_ranking");
    await waitAll(started.s.version, started.at, "押した順の表示");
    revealed = await go("reveal_ranking");
    await waitAll(revealed.s.version, revealed.at, "最遅・最速の発表");
  }
  const right = answers.filter((a) => a.selected[0] === "a"); // 先着順
  const final = ri > 0;
  const out = new Set(alive.map((p) => p.entryId).filter((id) => !right.some((a) => a.entry_id === id)));
  if (!final && right.length >= 2) out.add(right.at(-1)!.entry_id);
  const eliminated = new Set(revealed.s.outcome!.eliminated.map((e) => e.entry_id));
  check(out.size === eliminated.size && [...out].every((id) => eliminated.has(id)), `失格者が期待どおり（${eliminated.size}人）`);
  if (final) check(revealed.s.outcome!.champion?.entry_id === right[0]?.entry_id, "チャンピオンが期待どおり");
  check(alive.every((p) => p.state?.question?.my_correct === (sent.get(p.entryId)?.choice === "a")
    && p.state?.me.standing === (out.has(p.entryId) ? "eliminated" : "alive")), "全端末の正誤と生存状態が正しい");
  if (final) {
    const finished = await go("finish_period");
    await waitAll(finished.s.version, finished.at, "ピリオド終了");
  }
}
const finished = await go("finish_game");
await waitAll(finished.s.version, finished.at, "総合結果");

console.log("\n■ 全体");
stats("操作から端末への反映まで", delivered);
// 定期取得が通知より先に届くこともあるため、反映のきっかけではなく通知そのものの到着を数える
const missed = () => players.flatMap((p) => versions.filter((v) => !p.notified.has(v))).length;
const limit = performance.now() + 5000;
while (missed() > 0 && performance.now() < limit) await sleep(20);
check(missed() === 0, `通知の欠落 ${missed()} / ${players.length * versions.length}件`);
for (const [k, n] of errors) console.log(`  エラー ${n}件  ${k}`);
check(errors.size === 0, "エラーなし");
await Promise.all(players.map((p) => p.stop()));
console.log(failures.length ? `\n失敗: ${failures.length}件` : "\nすべて成功");
process.exit(failures.length ? 1 : 0);
