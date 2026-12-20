import { expect, test } from "@playwright/test";
import { deleteRooms } from "./cleanup";

test("同じブラウザで、司会者とデモの解答者を同時に使える", async ({ browser }) => {
  const context = await browser.newContext();
  const host = await context.newPage();
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("デモ確認");
  await host.getByLabel("問題文").fill("問題");
  for (let i = 1; i <= 4; i++) await host.getByLabel(`選択肢${i}`, { exact: true }).fill(`選択肢${i}`);
  await host.getByRole("button", { name: "保存する" }).click();
  await host.getByRole("link", { name: "ルームを作る" }).click();
  await host.getByLabel("ルーム名").fill("デモの解答者の確認");
  await host.getByRole("button", { name: "ルームを作成" }).click();
  await host.getByRole("checkbox", { name: /控えました/ }).check();
  await host.getByRole("button", { name: "次へ" }).click();
  await expect(host.getByTestId("participant-count")).toHaveText("0");
  const room = host.url().split("/")[4];

  const player = await context.newPage();
  await player.goto(`/player?room=${room}`);
  await expect(player).toHaveURL(new RegExp(`/rooms/${room}/play$`));
  await expect(player.getByTestId("nickname")).toHaveText("player");
  await player.reload();
  await expect(player.getByTestId("nickname")).toHaveText("player");

  // 司会者の権限は失われず、参加と進行が互いの画面に反映される
  await host.reload();
  await expect(host.getByTestId("participant-count")).toHaveText("1");
  await host.getByRole("button", { name: "出題: 問題" }).click();
  await expect(player.getByText("まもなく回答開始です")).toBeVisible();
  await host.getByRole("button", { name: "回答開始" }).click();
  await player.getByRole("button", { name: "選択肢1" }).click();
  await expect(player.getByText("回答を受け付けました")).toBeVisible();

  // 別のブラウザから入った場合は番号が付く
  const other = await (await browser.newContext()).newPage();
  await other.goto(`/player?room=${room}`);
  await expect(other.getByText("player2")).toBeVisible();
  await deleteRooms(host);
});
