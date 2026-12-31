import { expect, test } from "@playwright/test";
import { becomeHost, playUrl, useQuiz } from "./session";

test("リセットで参加者と進行が初期化され、公開端末にすぐ伝わる。解答者は新しいQRから入り直せる", async ({ browser }) => {
  const open = async (options = {}) => (await browser.newContext(options)).newPage();
  const host = await open();
  await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("リセット確認");
  await host.getByLabel("問題文").fill("問題");
  for (let i = 1; i <= 4; i++) await host.getByLabel(`選択肢${i}`, { exact: true }).fill(`答え${i}`);
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "リセット確認");

  const screen = await open({ viewport: { width: 1280, height: 720 } });
  await screen.goto((await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href"))!);
  const oldUrl = await playUrl();
  const player = await open();
  await player.goto(oldUrl);
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  await expect(screen.getByTestId("participant-count")).toHaveText("1");
  await host.getByRole("button", { name: "出題: 問題" }).click();
  await expect(host.getByTestId("status")).toHaveText("シンキングタイム");

  // 開始後はクイズを選び直せない
  await expect(host.getByRole("combobox", { name: "使用するクイズ" })).toBeDisabled();

  await host.getByRole("button", { name: "セッションをリセット" }).click();
  await expect(host.getByTestId("status")).toHaveText("開始前");
  await expect(host.getByTestId("participant-count")).toHaveText("0");
  await expect(host.getByRole("button", { name: "出題: 問題" })).toBeVisible();
  // 公開端末は通知を受けて、すぐ開始前の画面に戻る
  await expect(screen.getByTestId("participant-count")).toHaveText("0", { timeout: 3000 });
  await expect(screen.getByAltText("参加用QRコード")).toBeVisible();
  // 参加者はエントリーが消えるため、定期取得のあとに参加画面へ戻る
  await expect(player).toHaveURL(/\/join/, { timeout: 20_000 });

  // 古いQRでは入れず、新しいQRから同じ名前で入り直せる
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.locator("p[role=alert]")).toContainText("URLが正しくないか");
  await player.goto(await playUrl());
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  await expect(host.getByTestId("participant-count")).toHaveText("1");
});

test("クイズを終了すると、解答者の画面にすぐ伝わる", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("終了確認");
  await host.getByLabel("問題文").fill("問題");
  for (let i = 1; i <= 4; i++) await host.getByLabel(`選択肢${i}`, { exact: true }).fill(`答え${i}`);
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "終了確認");
  const player = await (await browser.newContext()).newPage();
  await player.goto(await playUrl());
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");

  await host.getByRole("button", { name: "クイズを終了" }).click();
  await expect(player.getByText("総合結果")).toBeVisible({ timeout: 3000 });
});
