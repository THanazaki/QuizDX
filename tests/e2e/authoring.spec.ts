import { expect, test } from "@playwright/test";
import { becomeHost, playUrl, revealFinal, useQuiz } from "./session";

// 1x1 の PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("3択・画像付きの選択肢・正解の後決めの問題を作り、出題から総合成績まで進める", async ({ browser }) => {
  const open = async (options = {}) => (await browser.newContext(options)).newPage();
  const host = await open();
  await becomeHost(host);

  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("作成ルール");
  await host.getByLabel("問題文").fill("次のうち、画像はどれ？");
  await host.getByLabel("問題の画像・映像").setInputFiles({ name: "q.png", mimeType: "image/png", buffer: PNG });
  await expect(host.locator("img").first()).toBeVisible();
  // 4択から1つ削除して3択にし、2つ目の選択肢は画像だけにする
  await host.getByRole("button", { name: "選択肢4を削除" }).click();
  await expect(host.getByLabel("選択肢4", { exact: true })).toHaveCount(0);
  await host.getByLabel("選択肢1", { exact: true }).fill("文字だけ");
  await host.getByLabel("選択肢2の画像・映像").setInputFiles({ name: "c.png", mimeType: "image/png", buffer: PNG });
  await host.getByLabel("選択肢3", { exact: true }).fill("これも文字");
  await host.getByRole("checkbox", { name: /正解は出題中に司会者が決める/ }).check();
  await host.getByLabel("制限時間（秒）").fill("5");
  await expect(host.getByText("5秒でお答えください")).toBeVisible();
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "作成ルール");

  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const screen = await open({ viewport: { width: 1280, height: 720 } });
  await screen.goto((await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href"))!);
  const play = await open(phone);
  await play.goto(await playUrl());
  await play.getByLabel("ニックネーム").fill("たろう");
  await play.getByRole("button", { name: "参加する" }).click();
  await expect(play.getByTestId("nickname")).toHaveText("たろう");

  await host.getByRole("button", { name: /^出題:/ }).click();
  await expect(screen.locator("img")).toBeVisible(); // 問題の画像
  await expect(screen.getByTestId("short-limit")).toHaveText("5秒でお答えください");
  await expect(play.locator("img")).toHaveCount(1);
  await host.getByRole("button", { name: "回答開始" }).click();
  await expect(play.locator("button[aria-pressed]")).toHaveCount(3);
  await expect(play.locator("button img")).toHaveCount(1);
  await play.getByRole("button", { name: /文字だけ/ }).tap();
  await expect(play.getByText("回答を受け付けました")).toBeVisible();

  await expect(host.getByTestId("status")).toHaveText("回答締切", { timeout: 15_000 });
  await host.getByRole("button", { name: "分布を表示" }).click();
  // 正解が決まるまで、正解発表はできない
  await expect(host.getByRole("button", { name: "正解発表" })).toBeDisabled();
  await host.getByTestId("correct-picker").getByRole("button", { name: /文字だけ/ }).click();
  await expect(host.getByRole("button", { name: "正解発表" })).toBeEnabled();
  await host.getByRole("button", { name: "正解発表" }).click();
  await expect(play.getByTestId("outcome")).toContainText("正解");
  await expect(screen.getByTestId("choice-a")).toContainText("✓ 正解");

  await host.getByRole("button", { name: "最初に押した10人を表示" }).click();
  await host.getByRole("button", { name: "最速の人を発表" }).click();
  await host.getByRole("button", { name: "ピリオドを終了" }).click();
  await host.getByRole("button", { name: "総合結果を発表" }).click();
  await expect(play.getByTestId("my-rank")).toContainText("お待ちください");
  await revealFinal(host);
  await expect(screen.getByTestId("winners")).toHaveText("たろう");
  await expect(play.getByTestId("my-rank")).toHaveText("1位");
});
