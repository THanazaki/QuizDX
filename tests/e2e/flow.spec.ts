import { expect, test, type Page } from "@playwright/test";
import { becomeHost, playUrl, revealFinal, useQuiz } from "./session";

/** 繰り返さない演出がすべて終わるまで待つ */
const finishAnimations = (page: Page) =>
  page.evaluate(async () => {
    const finite = document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.allSettled(finite.map((a) => a.finished));
  });

test("3端末で出題から正解発表、終了まで進行する", async ({ browser }) => {
  const open = async (options = {}) => (await browser.newContext(options)).newPage();
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const shot = async (name: string, page: Page) => {
    if (!process.env.SHOT_DIR) return;
    await finishAnimations(page);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
  };
  const host = await open();
  await becomeHost(host);

  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("進行確認");
  await host.getByRole("button", { name: "ピリオド1に問題を追加" }).click();
  for (const [qi, body] of ["日本の首都は？", "日本で一番高い山は？"].entries()) {
    await host.getByLabel("問題文").nth(qi).fill(body);
    const choices = [["東京", "大阪", "京都", "札幌"], ["富士山", "北岳", "槍ヶ岳", "立山"]][qi];
    for (const [i, text] of choices.entries()) await host.getByLabel(`選択肢${i + 1}`, { exact: true }).nth(qi).fill(text);
    await host.getByLabel("制限時間（秒）").nth(qi).fill("8");
  }
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "進行確認");

  const screen = await open({ viewport: { width: 1280, height: 720 } });
  await screen.goto((await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href"))!);
  const join = async (name: string) => {
    const p = await open(phone);
    await p.goto(await playUrl());
    await p.getByLabel("ニックネーム").fill(name);
    await p.getByRole("button", { name: "参加する" }).click();
    await expect(p.getByTestId("nickname")).toHaveText(name);
    return p;
  };
  const taro = await join("たろう");
  const jiro = await join("じろう");
  const hana = await join("はなこ");
  const saburo = await join("さぶろう");
  const status = host.getByTestId("status");

  // シンキングタイム: 問題文だけが出る
  await host.getByRole("button", { name: "出題: 日本の首都は？" }).click();
  for (const p of [screen, taro, jiro]) {
    await expect(p.getByRole("heading", { name: "日本の首都は？" })).toBeVisible();
    await expect(p.getByText("東京")).toHaveCount(0);
  }
  await shot("preview", screen);

  // 回答受付
  await host.getByRole("button", { name: "回答開始" }).click();
  await taro.getByRole("button", { name: "東京" }).tap();
  await expect(taro.getByText("回答を受け付けました")).toBeVisible();
  await expect(screen.getByRole("timer")).toHaveText(/^\d$/);
  await shot("answering", screen);
  // 回答前にリロードしても回答でき、回答後にリロードしても変更できない
  await hana.getByRole("button", { name: "東京" }).tap();
  await expect(hana.getByText("回答を受け付けました")).toBeVisible();
  await jiro.reload();
  await jiro.getByRole("button", { name: "大阪" }).tap();
  await expect(jiro.getByText("回答を受け付けました")).toBeVisible();
  // 表示から最も時間をかけて正解した人が最遅になる
  await expect(screen.getByRole("timer")).toHaveText(/^[1-4]$/);
  await saburo.getByRole("button", { name: "東京" }).tap();
  await expect(host.getByTestId("answered")).toHaveText("4");
  await taro.reload();
  await expect(taro.getByRole("button", { name: "東京" })).toHaveAttribute("aria-pressed", "true");
  await expect(taro.getByRole("button", { name: "大阪" })).toBeDisabled();
  await shot("play", taro);

  // 締切後は自動で「回答締切」になり、タイマーは0。分布は司会者が表示するまで出ない
  await expect(status).toHaveText("回答締切");
  await expect(screen.getByRole("timer")).toHaveText("0");
  await expect(taro.getByRole("timer")).toHaveText("0");
  await expect(screen.getByTestId("answered")).toContainText("4");
  await expect(screen.getByTestId("choice-a")).toHaveCount(0);
  await host.getByRole("button", { name: "分布を表示" }).click();
  await expect(status).toHaveText("分布を表示中");
  await expect(screen.getByTestId("choice-a")).toContainText("3人");
  await expect(screen.getByText("✓ 正解")).toHaveCount(0);
  await shot("distribution", screen);

  await host.getByRole("button", { name: "正解発表" }).click();
  await expect(screen.getByTestId("choice-a")).toContainText("✓ 正解");
  // 正解発表では正解だけを出す。失格者と押した順は、司会者の操作まで出さない
  await expect(screen.getByTestId("eliminated")).toHaveCount(0);
  await expect(screen.getByTestId("press-ranking")).toHaveCount(0);
  await expect(jiro.getByTestId("outcome")).toContainText("不正解");
  await expect(screen.getByTestId("alive-count")).toHaveText("4");
  await host.getByRole("button", { name: "最後に押した10人を表示" }).click();
  // 最後に押した正解者3人のうち、先に2人を早い順に1人ずつ出す。最遅の人は司会者が発表するまで伏せる
  await expect(jiro.getByTestId("outcome")).toContainText("失格（不正解）");
  await expect(screen.getByTestId("eliminated")).toContainText("失格 1人");
  await expect(screen.getByTestId("press-ranking")).toContainText("たろう");
  await expect(screen.getByTestId("press-ranking")).not.toContainText("さぶろう");
  await expect(screen.getByTestId("press-pending")).toBeVisible();
  await expect(saburo.getByTestId("outcome")).toContainText("発表をお待ちください");
  await expect(taro.getByTestId("outcome")).not.toContainText("生き残りました");
  await expect(screen.getByTestId("alive-count")).toHaveText("3");
  await host.getByRole("button", { name: "最遅の人を発表" }).click();
  await expect(screen.getByTestId("press-ranking")).toContainText("さぶろう");
  await expect(screen.getByTestId("press-pending")).toHaveCount(0);
  await expect(taro.getByTestId("outcome")).toContainText("生き残りました");
  await expect(saburo.getByTestId("outcome")).toContainText("失格（正解者の中で最遅）");
  await expect(screen.getByTestId("eliminated")).toContainText("失格 2人");
  await expect(screen.getByTestId("alive-count")).toHaveText("2");
  await shot("outcome", jiro);
  await shot("hostresult", host);

  // 最終問題であることは、正解発表で初めて分かる
  await host.getByRole("button", { name: "出題: 日本で一番高い山は？" }).click();
  await expect(screen.getByTestId("short-limit")).toHaveText("8秒でお答えください");
  await expect(taro.getByTestId("short-limit")).toHaveText("8秒でお答えください");
  await host.getByRole("button", { name: "回答開始" }).click();
  await expect(screen.getByTestId("final-flag")).toHaveCount(0); // 最終問題かどうかは、回答中は伏せる
  await taro.getByRole("button", { name: "富士山" }).tap();
  await expect(jiro.getByRole("button", { name: "富士山" })).toBeDisabled();
  await expect(jiro.getByTestId("standing")).toContainText("失格");
  await expect(status).toHaveText("回答締切");
  // タイマーが0になって2秒後に、最終問題であることを表示する
  await expect(screen.getByTestId("final-flag")).toBeVisible({ timeout: 4000 });
  await expect(taro.getByTestId("final-flag")).toBeVisible();
  await host.getByRole("button", { name: "分布を表示" }).click();
  await expect(status).toHaveText("分布を表示中");
  await expect(screen.getByTestId("choice-a")).toContainText("1人");
  await host.getByRole("button", { name: "正解発表" }).click();
  await expect(screen.getByText(/最終問題でした/)).toBeVisible();
  // 最終問題は、最初に押した10人を表示してから、最速の人を司会者が発表するまで、チャンピオンも伏せる
  await expect(screen.getByTestId("press-ranking")).toHaveCount(0);
  await host.getByRole("button", { name: "最初に押した10人を表示" }).click();
  await expect(screen.getByTestId("press-pending")).toBeVisible();
  await expect(taro.getByText("あなたがピリオドチャンピオンです")).toHaveCount(0);
  await host.getByRole("button", { name: "最速の人を発表" }).click();
  await expect(screen.getByTestId("press-ranking")).toContainText("たろう");
  await expect(taro.getByText("あなたがピリオドチャンピオンです")).toBeVisible();
  await shot("result", screen);

  await host.getByRole("button", { name: "ピリオドを終了" }).click();
  await expect(screen.getByTestId("champion")).toHaveText("たろう");
  await shot("champion", screen);
  await host.getByRole("button", { name: "総合結果を発表" }).click();
  await expect(status).toHaveText("ゲーム終了");
  await expect(taro.getByTestId("my-rank")).toContainText("お待ちください");
  await revealFinal(host);
  await expect(screen.getByTestId("winners")).toHaveText("たろう");
  await expect(taro.getByTestId("my-rank")).toHaveText("1位");
  await expect(jiro.getByTestId("my-rank")).toHaveText("順位なし");
  await expect(host.getByTestId("ranking")).toContainText("さぶろう");
  await shot("final", screen);
  await shot("playfinal", taro);
});

test("100人規模の結果でも、公開端末の画面からはみ出さない", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  const people = Array.from({ length: 100 }, (_, i) => ({ entry_id: `e${i}`, nickname: `ながいニックネームの人${i}` }));
  const base = { title: "大人数の確認", participant_count: 100, alive_count: 9, server_now: new Date().toISOString() };
  const choices = ["a", "b", "c", "d"].map((id) => ({ id, text: "少し長めの選択肢の文章です" + id }));
  const result = {
    ...base, status: "result", version: 1,
    question: {
      id: "q", body: "これは会場の画面で二行以上になることを想定した、少し長めの問題文です。正しいものを一つ選んでください。",
      period_number: 1, number: 1, choices, correct_answers: ["a"], correct_count: 10, answer_count: 60, is_final_of_period: false,
      distribution: choices.map((c, i) => ({ choice_id: c.id, count: [10, 30, 15, 5][i] })),
    },
    outcome: {
      period_ended: false,
      eliminated: people.slice(0, 91).map((p, i) => ({ ...p, reason: i < 50 ? "wrong" : i < 90 ? "no_answer" : "slowest" })),
    },
  };
  const final = {
    ...base, status: "game_finished", version: 2,
    final: {
      ranking: people.map((p, i) => ({ ...p, correct_count: 5, total_ms: 10000 + i, rank: i < 3 ? 1 : i + 1 })),
      period_champions: people.slice(0, 5).map((p, i) => ({ period_number: i + 1, nickname: p.nickname })),
    },
  };
  let state: object = result;
  await page.route("**/rpc/get_session_state", (route) => route.fulfill({ json: state }));
  for (const [name, next, id] of [["crowd", result, "eliminated"], ["crowdfinal", final, "ranking"]] as const) {
    state = next;
    await page.goto("/screen");
    await expect(page.getByTestId(id)).toBeVisible();
    await finishAnimations(page);
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
    const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    expect(size[0], name).toBeLessThanOrEqual(1280);
    expect.soft(size[1], name).toBeLessThanOrEqual(720);
  }
});
