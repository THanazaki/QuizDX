// 解答者役のボットを参加させ、司会者が進行するのに合わせて自動で回答させる（ローカル専用）
//   npm run demo               デモ用のクイズとルームを作り、司会者用の復旧コードを表示する
//   npm run demo -- <ルームID>  既存の公開ルームに参加する
//   npm run demo -- --auto     ルームを作り、司会も自動で進める
//   PLAYERS=100 npm run demo   ボットの人数を変える（初期値12、最大100）
//   npm run demo -- --host <ルームID> <復旧コード>  ボットは増やさず、既存のルームの司会だけを自動で進める
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { readFile, writeFile } from "node:fs/promises";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error("ローカルのSupabaseでだけ実行できます。");

const BASE_NAMES = (
  "たろう はなこ じろう さくら けんた みゆき だいすけ あかり ゆうと ひなた りく こころ そうた めい はると ゆい みなと りん あおい つむぎ " +
  "かいと さな ゆうき ももか しょうた えま たくみ かほ りょう なつき まさと ちひろ こうた みお しんじ まゆ ひろし のぞみ てつや かおり " +
  "ごろう すみれ あきら しおり まこと ゆかり つばさ みさき いつき れな"
).split(" ");
const PLAYERS = Math.min(100, Math.max(1, Number(process.env.PLAYERS) || 12));
const NAMES = Array.from({ length: PLAYERS }, (_, i) => BASE_NAMES[i % BASE_NAMES.length] + (i < BASE_NAMES.length ? "" : "2"));
// [ピリオド, 問題文, 選択肢, 正解の位置（並べ替えは正しい順番の位置の配列）]
const QUIZ: [number, string, string[], number | number[]][] = [
  [1, "日本で一番高い山は？", ["北岳", "富士山", "槍ヶ岳", "立山"], 1],
  [1, "日本で一番大きい湖は？", ["琵琶湖", "霞ヶ浦", "サロマ湖", "猪苗代湖"], 0],
  [1, "都道府県の数は？", ["45", "46", "47", "48"], 2],
  [1, "北から順に並べてください", ["大阪", "札幌", "那覇", "仙台"], [1, 3, 0, 2]],
  [2, "太陽系で一番大きい惑星は？", ["土星", "地球", "海王星", "木星"], 3],
  [2, "水の化学式は？", ["CO2", "H2O", "O2", "NaCl"], 1],
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function login() {
  const c = createClient(url, key, { auth: { persistSession: false } });
  const { error } = await c.auth.signInAnonymously();
  if (error) throw error;
  return c;
}
/** 前回と同じ司会者でログインし、前回のデモルームを終了する（公開一覧に残さないため）。 */
async function demoHost() {
  const file = ".demo-session.json";
  const c = createClient(url, key, { auth: { persistSession: false } });
  const saved = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
  const restored = saved ? await c.auth.refreshSession(saved) : null;
  if (!restored || restored.error) {
    const { error } = await c.auth.signInAnonymously();
    if (error) throw error;
  }
  const { data } = await c.auth.getSession();
  await writeFile(file, JSON.stringify({ refresh_token: data.session!.refresh_token }), { mode: 0o600 });
  for (const r of await rpc<{ id: string; title: string; status: string }[]>(c, "list_my_rooms", {})) {
    if (r.title === "デモルーム" && r.status !== "game_finished") await rpc(c, "close_room", { p_room_id: r.id });
  }
  return c;
}
async function rpc<T>(c: SupabaseClient, fn: string, args: object): Promise<T> {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

async function printScreen(c: SupabaseClient, roomId: string) {
  const { screen_token } = await rpc<{ screen_token: string }>(c, "get_host_links", { p_room_id: roomId });
  console.log(`公開端末: http://localhost:3000/rooms/${roomId}/screen?token=${screen_token}`);
}

async function createRoom(c: SupabaseClient) {
  const quizId = await rpc<string>(c, "save_quiz", {
    p_quiz_id: null, p_title: "デモクイズ",
    p_questions: QUIZ.map(([period_number, body, texts, correct]) => ({
      period_number, body,
      ...(Array.isArray(correct)
        ? { kind: "order", time_limit_seconds: 15, correct_answers: correct.map((i) => "abcd"[i]) }
        : { time_limit_seconds: 10, correct_answers: ["abcd"[correct]] }),
      choices: texts.map((text, i) => ({ id: "abcd"[i], text })),
    })),
  });
  const r = await rpc<{ room_id: string; recovery_code: string }>(c, "create_room", { p_quiz_id: quizId, p_title: "デモルーム", p_is_public: true });
  console.log(`ルームID:   ${r.room_id}\n復旧コード: ${r.recovery_code.match(/.{4}/g)!.join("-")}`);
  console.log("http://localhost:3000/host/recover で入力すると、司会者になれます。");
  console.log(`http://localhost:3000/player?room=${r.room_id} を開くと、「player」として参加できます。`);
  await printScreen(c, r.room_id);
  return r.room_id;
}

type State = {
  status: string;
  me: { standing: string };
  question?: { id: string; body: string; kind: string; choices?: { id: string }[]; my_answer?: object };
};

async function play(name: string, roomId: string) {
  await sleep(Math.random() * PLAYERS * 50); // サインインと参加の集中を避ける
  const c = await login();
  await rpc(c, "join_room", { p_room_id: roomId, p_nickname: name });
  console.log(`参加: ${name}`);
  let done = "";
  for (;;) {
    await sleep(500 + Math.random() * (300 + PLAYERS * 7));
    const s = await rpc<State>(c, "get_room_state", { p_room_id: roomId }).catch(() => null);
    if (s?.status === "game_finished") return;
    const q = s?.question;
    if (s?.status !== "answering" || !q?.choices || q.id === done || q.my_answer || s.me.standing !== "alive") continue;
    done = q.id;
    const shown = performance.now();
    if (Math.random() < 0.05) {
      console.log(`${name}: 回答しない`);
      continue;
    }
    await sleep(1000 + Math.random() * 8000);
    const known = QUIZ.find(([, body]) => body === q.body);
    const right = known && Math.random() < 0.8 ? [known[3]].flat().map((i) => "abcd"[i]) : null;
    const shuffled = q.choices.map((x) => x.id).sort(() => Math.random() - 0.5);
    const pick = right ?? (q.kind === "order" ? shuffled : shuffled.slice(0, 1));
    await rpc(c, "submit_answer", { p_room_question_id: q.id, p_selected: pick, p_client_elapsed_ms: Math.round(performance.now() - shown) })
      .then(() => console.log(`${name}: 回答しました`), (e) => console.log(`${name}: ${e.message}`));
  }
}

type HostState = {
  status: string;
  version: number;
  server_now: string;
  next_period_number: number | null;
  questions: { id: string; body: string; period_number: number; presented: boolean }[];
  current?: { deadline_at: string; grace_ms: number };
  outcome?: { eliminated: { nickname: string }[]; champion?: { nickname: string } | null };
  final?: { ranking: { nickname: string; rank: number }[] };
};

/** 司会を自動で進める。途中で別のブラウザが復旧コードで引き継いだら、そこで止まる。 */
async function autoHost(c: SupabaseClient, roomId: string) {
  console.log("30秒後に開始します。");
  await sleep(30000);
  for (;;) {
    const s = await rpc<HostState>(c, "get_host_state", { p_room_id: roomId });
    const go = (fn: string, args = {}) => rpc(c, fn, { p_room_id: roomId, p_expected_version: s.version, ...args });
    if (s.status === "game_finished") {
      console.log(`総合優勝: ${s.final?.ranking.filter((r) => r.rank === 1).map((r) => r.nickname).join("、") || "なし"}`);
      return;
    }
    if (s.status === "question_preview") {
      await sleep(6000);
      await go("start_answering");
    } else if (s.status === "answering") {
      await sleep(Math.max(0, Date.parse(s.current!.deadline_at) + s.current!.grace_ms - Date.parse(s.server_now)) + 100);
      await go("close_answering");
    } else if (s.status === "showing_distribution") {
      await sleep(6000);
      await go("reveal_result");
    } else {
      if (s.status === "result") console.log(`失格: ${s.outcome!.eliminated.map((e) => e.nickname).join("、") || "なし"}`);
      if (s.status === "result" && s.outcome!.champion) console.log(`チャンピオン: ${s.outcome!.champion.nickname}`);
      if (s.status !== "waiting") await sleep(10000);
      const q = s.questions.find((x) => x.period_number === s.next_period_number && !x.presented);
      if (q) {
        console.log(`出題: ${q.body}`);
        await go("show_question", { p_room_question_id: q.id });
      } else await go(s.status === "result" ? "finish_period" : "finish_game");
    }
  }
}

const args = process.argv.slice(2);
const host = (c: SupabaseClient, id: string) =>
  autoHost(c, id).catch((e) => console.log(e.message === "not_host" ? "司会が別のブラウザに引き継がれたため、自動進行を終了します。" : `自動進行が止まりました: ${e.message}`));
if (args[0] === "--host") {
  const [, id, code] = args;
  const c = await login();
  const r = await rpc<{ ok: boolean; error?: string; recovery_code?: string }>(c, "claim_host", { p_room_id: id, p_code: code });
  if (!r.ok) throw new Error(`引き継げませんでした: ${r.error}`);
  console.log(`ルームID:   ${id}\n新しい復旧コード: ${r.recovery_code!.match(/.{4}/g)!.join("-")}`);
  await printScreen(c, id);
  await host(c, id);
} else {
  let roomId = args[0];
  let hosting: Promise<void> | undefined;
  if (!roomId || roomId === "--auto") {
    const c = await demoHost();
    const auto = roomId === "--auto";
    roomId = await createRoom(c);
    if (auto) hosting = host(c, roomId);
  }
  await Promise.all([hosting, ...NAMES.map((n) => play(n, roomId).catch((e) => console.log(`${n}: ${e.message}`)))]);
}
console.log("終了しました。");
process.exit(0);
