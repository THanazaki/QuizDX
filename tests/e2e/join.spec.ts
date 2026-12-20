import { expect, test, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { deleteRooms } from "./cleanup";

async function createRoom(host: Page, title: string) {
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("通し確認");
  await host.getByLabel("問題文").fill("日本の首都は？");
  for (const [i, text] of ["東京", "大阪", "京都", "札幌"].entries()) {
    await host.getByLabel(`選択肢${i + 1}`, { exact: true }).fill(text);
  }
  await host.getByRole("button", { name: "保存する" }).click();
  await host.getByRole("link", { name: "ルームを作る" }).click();
  await host.getByLabel("ルーム名").fill(title);
  await expect(host.getByLabel("使用するクイズ")).not.toHaveValue("");
  await host.getByRole("button", { name: "ルームを作成" }).click();
  const code = await host.getByTestId("recovery-code").innerText();
  await expect(host.getByRole("button", { name: "次へ" })).toBeDisabled();
  await host.getByRole("checkbox").check();
  await host.getByRole("button", { name: "次へ" }).click();
  await expect(host).toHaveURL(/\/rooms\/[0-9a-f-]+\/host$/);
  return { code, roomId: host.url().split("/")[4] };
}

/** 画面に表示されたQRを画像として読み取る */
async function readQr(page: Page) {
  const { data, width, height } = PNG.sync.read(await page.getByAltText("参加用QRコード").screenshot());
  return jsQR(new Uint8ClampedArray(data), width, height)?.data;
}

test("QR参加からリロード後の復帰、公開端末、復旧コードまで", async ({ browser }) => {
  const open = async (options = {}) => (await browser.newContext(options)).newPage();
  const host = await open();
  const title = `通し確認 ${Date.now()}`;
  const { code, roomId } = await createRoom(host, title);
  await expect(host.getByAltText("参加用QRコード")).toBeVisible();

  // 公開端末: 登録後はURLからトークンが消え、リロードしても表示できる
  const screenHref = await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href");
  const screen = await open({ viewport: { width: 1280, height: 720 } });
  await screen.goto(screenHref!);
  await expect(screen.getByAltText("参加用QRコード")).toBeVisible();
  await expect(screen).toHaveURL(new RegExp(`/rooms/${roomId}/screen$`));
  await screen.reload();
  await expect(screen.getByAltText("参加用QRコード")).toBeVisible();

  // 解答者: 未参加なら入力画面を経て元のルームに戻る
  const player = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const url = (await readQr(screen))!;
  expect(new URL(url).pathname).toBe(`/rooms/${roomId}/play`);
  expect(await readQr(host)).toBe(url);
  await player.goto(url);
  await expect(player).toHaveURL(/\/join\?next=/);
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  await expect(player).toHaveURL(new RegExp(`/rooms/${roomId}/play$`));
  await player.reload();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  // 参加済みの人がQRを読み直しても、入力を求めない
  await player.goto(url);
  await expect(player.getByTestId("nickname")).toHaveText("たろう");

  // 参加人数が司会者端末と公開端末に反映される
  await expect(host.getByTestId("participant-count")).toContainText("1");
  await expect(screen.getByTestId("participant-count")).toHaveText("1");

  // 2人目は公開ルーム一覧から参加し、名前の重複を直す
  const second = await open();
  await second.goto("/");
  await second.getByRole("link", { name: title }).click();
  await second.getByLabel("ニックネーム").fill("たろう");
  await second.getByRole("button", { name: "参加する" }).click();
  await expect(second.locator("p[role=alert]")).toContainText("使われています");
  await second.getByLabel("ニックネーム").fill("じろう");
  await second.getByRole("button", { name: "参加する" }).click();
  await expect(second.getByTestId("nickname")).toHaveText("じろう");

  // 解答者は司会者の画面と公開端末の画面を使えない
  await player.goto(`/rooms/${roomId}/host`);
  await expect(player.locator("p[role=alert]")).toContainText("権限がありません");

  // 復旧コードで別の端末に引き継ぐ
  const backup = await open();
  await backup.goto("/host");
  await expect(backup).toHaveURL(/\/host\/quizzes$/);
  await backup.getByRole("link", { name: /復旧コードで引き継ぐ/ }).click();
  await backup.getByLabel("ルームID").fill(roomId);
  await backup.getByLabel("復旧コード").fill(code);
  await backup.getByRole("button", { name: "引き継ぐ" }).click();
  await backup.getByRole("checkbox").check();
  await backup.getByRole("button", { name: "次へ" }).click();
  await expect(backup.getByText("たろう")).toBeVisible();
  await expect(host.locator("p[role=alert]")).toContainText("権限がありません");

  if (process.env.SHOT_DIR) {
    for (const [name, p] of Object.entries({ host: backup, screen, second })) {
      await p.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
    }
  }
  await deleteRooms(backup);
});
