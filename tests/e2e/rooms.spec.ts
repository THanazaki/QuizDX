import { expect, test } from "@playwright/test";

test("ルームに戻る、接続先を開く、終了・アーカイブ・削除ができる", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  host.on("dialog", (d) => d.accept());
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("整理の確認");
  await host.getByLabel("問題文").fill("問題");
  for (let i = 1; i <= 4; i++) await host.getByLabel(`選択肢${i}`, { exact: true }).fill(`答え${i}`);
  await host.getByRole("button", { name: "保存する" }).click();
  await host.getByRole("link", { name: "ルームを作る" }).click();
  const title = `整理の確認 ${Date.now()}`;
  await host.getByLabel("ルーム名").fill(title);
  await host.getByRole("button", { name: "ルームを作成" }).click();
  await host.getByRole("checkbox", { name: /控えました/ }).check();
  await host.getByRole("button", { name: "次へ" }).click();
  await expect(host.getByRole("button", { name: "解答者用URLをコピー" })).toBeVisible();

  // 「player」で参加すると、同じルームに入る
  const [player] = await Promise.all([host.waitForEvent("popup"), host.getByRole("link", { name: "このルームに「player」で参加" }).click()]);
  await expect(player.getByTestId("nickname")).toHaveText("player");

  await host.goto("/");
  await host.getByRole("link", { name: `司会者として「${title}」に戻る` }).click();
  await expect(host.getByTestId("participant-count")).toHaveText("1");

  await host.goto("/host/quizzes");
  const rooms = host.getByRole("region", { name: "作成したルーム" });
  await rooms.getByRole("button", { name: "終了" }).click();
  // 解答者の画面も、通知を受けて終了に変わる
  await expect(player.getByText("総合結果")).toBeVisible({ timeout: 3000 });
  await rooms.getByRole("button", { name: "アーカイブ" }).click();
  await expect(rooms.getByRole("link", { name: title })).toHaveCount(0);
  await rooms.getByLabel(/アーカイブしたルーム/).check();
  await rooms.getByRole("button", { name: "削除" }).click();
  await expect(rooms).toHaveCount(0);
});

test("ルームを削除すると、開いている解答者の画面にすぐ伝わる", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  host.on("dialog", (d) => d.accept());
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("削除の確認");
  await host.getByLabel("問題文").fill("問題");
  for (let i = 1; i <= 4; i++) await host.getByLabel(`選択肢${i}`, { exact: true }).fill(`答え${i}`);
  await host.getByRole("button", { name: "保存する" }).click();
  await host.getByRole("link", { name: "ルームを作る" }).click();
  const title = `削除の確認 ${Date.now()}`;
  await host.getByLabel("ルーム名").fill(title);
  await host.getByRole("button", { name: "ルームを作成" }).click();
  await host.getByRole("checkbox", { name: /控えました/ }).check();
  await host.getByRole("button", { name: "次へ" }).click();

  const player = await (await browser.newContext()).newPage();
  await player.goto("/");
  await player.getByRole("link", { name: title }).click();
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  await host.goto("/host/quizzes");
  await host.getByRole("region", { name: "作成したルーム" }).getByRole("button", { name: "削除" }).click();
  await expect(player).toHaveURL(/\/join/, { timeout: 3000 });
});
