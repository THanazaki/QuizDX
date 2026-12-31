import { expect, test } from "@playwright/test";
import { becomeHost, playUrl, useQuiz } from "./session";

test("ピリオドの最後に並べ替えクイズを出題して回答できる", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("並べ替え確認");
  await host.getByLabel("問題文").fill("北から順に並べてください");
  await host.getByLabel("並べ替えクイズにする").check();
  await expect(host.getByLabel("制限時間（秒）")).toHaveValue("15");
  for (const [i, text] of ["大阪", "札幌", "那覇", "仙台"].entries()) {
    await host.getByLabel(`選択肢${"ABCD"[i]}`, { exact: true }).fill(text);
  }
  for (const [i, label] of ["B", "D", "A", "C"].entries()) await host.getByLabel(`${i + 1}番目`).selectOption({ label });
  await expect(host.getByText("正しい順番: B → D → A → C")).toBeVisible();
  // 問題を追加しても、並べ替えは最後のまま
  await host.getByRole("button", { name: "ピリオド1に問題を追加" }).click();
  await expect(host.getByLabel("問題文").last()).toHaveValue("北から順に並べてください");
  await expect(host.getByLabel("制限時間（秒）").first()).toHaveValue("10");
  await host.getByRole("button", { name: "削除" }).first().click();
  await host.getByRole("button", { name: "保存する" }).click();
  // 保存した内容が読み直せる
  await host.getByRole("link", { name: "編集" }).first().click();
  await expect(host.getByText("正しい順番: B → D → A → C")).toBeVisible();
  await useQuiz(host, "並べ替え確認");

  const screen = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await screen.goto((await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href"))!);
  const player = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  await player.goto(await playUrl());
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  const shot = async (name: string) => {
    if (!process.env.SHOT_DIR) return;
    await screen.waitForTimeout(2500); // 発表の演出を待つ
    await screen.screenshot({ path: `${process.env.SHOT_DIR}/${name}-screen.png` });
    await player.screenshot({ path: `${process.env.SHOT_DIR}/${name}-player.png` });
  };

  await host.getByRole("button", { name: "出題: 北から順に並べてください" }).click();
  await host.getByRole("button", { name: "回答開始" }).click();
  const send = player.getByRole("button", { name: "この順番で回答する" });
  // 取り消して選び直せる
  await player.getByRole("button", { name: "大阪" }).click();
  await player.getByRole("button", { name: "大阪" }).click();
  for (const name of ["札幌", "仙台", "大阪"]) await player.getByRole("button", { name }).click();
  await expect(send).toBeDisabled();
  await player.getByRole("button", { name: "那覇" }).click();
  await shot("order-answering");
  await send.click();
  await expect(player.getByText("回答を受け付けました")).toBeVisible();

  await expect(host.getByTestId("status")).toHaveText("回答締切", { timeout: 25_000 });
  await host.getByRole("button", { name: "分布を表示" }).click();
  await expect(host.getByTestId("status")).toHaveText("分布を表示中");
  await expect(screen.getByText("B → D → A → C")).toBeVisible();
  await expect(screen.getByTestId("correct-order")).toHaveCount(0);
  await host.getByRole("button", { name: "正解発表" }).click();
  await expect(screen.getByTestId("correct-order")).toContainText("B → D → A → C（1人）");
  // 押した順は、問題とは別の画面に出る
  await host.getByRole("button", { name: "最初に押した10人を表示" }).click();
  await expect(screen.getByTestId("press-ranking")).toBeVisible();
  await expect(screen.getByTestId("correct-order")).toHaveCount(0);
  await host.getByRole("button", { name: "最速の人を発表" }).click();
  await expect(player.getByTestId("outcome")).toContainText("正解");
  await expect(player.getByText("B. 札幌 → D. 仙台 → A. 大阪 → C. 那覇").first()).toBeVisible();
  await shot("order-result");
});
