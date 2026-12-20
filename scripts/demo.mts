// 解答者役のボットを参加させ、司会者が進行するのに合わせて自動で回答させる（ローカル専用）
//   npm run demo               デモ用のクイズとルームを作り、司会者用の復旧コードを表示する
//   npm run demo -- <ルームID>  既存の公開ルームに参加する
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error("ローカルのSupabaseでだけ実行できます。");

const NAMES = ["たろう", "はなこ", "じろう", "さくら", "けんた", "みゆき", "だいすけ", "あかり", "ゆうと", "ひなた", "りく", "こころ"];
// [ピリオド, 問題文, 選択肢, 正解の位置]
const QUIZ: [number, string, string[], number][] = [
  [1, "日本で一番高い山は？", ["北岳", "富士山", "槍ヶ岳", "立山"], 1],
  [1, "日本で一番大きい湖は？", ["琵琶湖", "霞ヶ浦", "サロマ湖", "猪苗代湖"], 0],
  [1, "都道府県の数は？", ["45", "46", "47", "48"], 2],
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
async function rpc<T>(c: SupabaseClient, fn: string, args: object): Promise<T> {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

async function createRoom() {
  const c = await login();
  const quizId = await rpc<string>(c, "save_quiz", {
    p_quiz_id: null, p_title: "デモクイズ",
    p_questions: QUIZ.map(([period_number, body, texts, correct]) => ({
      period_number, body, time_limit_seconds: 20, correct_answers: ["abcd"[correct]],
      choices: texts.map((text, i) => ({ id: "abcd"[i], text })),
    })),
  });
  const r = await rpc<{ room_id: string; recovery_code: string }>(c, "create_room", { p_quiz_id: quizId, p_title: "デモルーム", p_is_public: true });
  console.log(`ルームID:   ${r.room_id}\n復旧コード: ${r.recovery_code.match(/.{4}/g)!.join("-")}`);
  console.log("http://localhost:3000/host/recover で入力すると、司会者になれます。");
  console.log(`http://localhost:3000/player?room=${r.room_id} を開くと、「player」として参加できます。`);
  return r.room_id;
}

type State = {
  status: string;
  me: { standing: string };
  question?: { id: string; body: string; choices?: { id: string }[]; my_answer?: object };
};

async function play(name: string, roomId: string) {
  const c = await login();
  await rpc(c, "join_room", { p_room_id: roomId, p_nickname: name });
  console.log(`参加: ${name}`);
  let done = "";
  for (;;) {
    await sleep(500 + Math.random() * 300);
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
    await sleep(1000 + Math.random() * 10000);
    const known = QUIZ.find(([, body]) => body === q.body);
    const pick = known && Math.random() < 0.8 ? "abcd"[known[3]] : q.choices[Math.floor(Math.random() * q.choices.length)].id;
    await rpc(c, "submit_answer", { p_room_question_id: q.id, p_selected: [pick], p_client_elapsed_ms: Math.round(performance.now() - shown) })
      .then(() => console.log(`${name}: 回答しました`), (e) => console.log(`${name}: ${e.message}`));
  }
}

const roomId = process.argv[2] ?? (await createRoom());
await Promise.all(NAMES.map((n) => play(n, roomId).catch((e) => console.log(`${n}: ${e.message}`))));
console.log("ゲームが終了しました。");
process.exit(0);
