import { expect, test, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { becomeHost, useQuiz } from "./session";

/** 画面に表示されたQRを画像として読み取る */
async function readQr(page: Page) {
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" }); // 開発用のバッジがQRに重なる場合がある
  const { data, width, height } = PNG.sync.read(await page.getByAltText("参加用QRコード").screenshot());
  return jsQR(new Uint8ClampedArray(data), width, height)?.data;
}

test("QR参加からリロード後の復帰、公開端末、復旧コードまで", async ({ browser }) => {
  const open = async (options = {}) => (await browser.newContext(options)).newPage();
  const host = await open();
  const code = await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("通し確認");
  await host.getByLabel("問題文").fill("日本の首都は？");
  for (const [i, text] of ["東京", "大阪", "京都", "札幌"].entries()) {
    await host.getByLabel(`選択肢${i + 1}`, { exact: true }).fill(text);
  }
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "通し確認");
  await expect(host.getByAltText("参加用QRコード")).toBeVisible();

  // 公開端末: 登録後はURLからトークンが消え、リロードしても表示できる
  const screenHref = await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href");
  const screen = await open({ viewport: { width: 1280, height: 720 } });
  await screen.goto(screenHref!);
  await expect(screen.getByAltText("参加用QRコード")).toBeVisible();
  await expect(screen).toHaveURL(/\/screen$/);
  await screen.reload();
  await expect(screen.getByAltText("参加用QRコード")).toBeVisible();

  // 解答者: 未参加なら入力画面を経て /play に戻る。QRは /play 専用
  const player = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const url = (await readQr(screen))!;
  expect(new URL(url).pathname).toBe("/play");
  expect(new URL(url).search).toMatch(/^\?token=[0-9a-f]{32}$/);
  expect(await readQr(host)).toBe(url);
  await player.goto(url);
  await expect(player).toHaveURL(/\/join\?next=%2Fplay%3Ftoken%3D/);
  await player.getByLabel("ニックネーム").fill("たろう");
  await player.getByRole("button", { name: "参加する" }).click();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  await expect(player).toHaveURL(/\/play$/);
  await player.reload();
  await expect(player.getByTestId("nickname")).toHaveText("たろう");
  // 参加済みの人がQRを読み直しても、入力を求めない
  await player.goto(url);
  await expect(player.getByTestId("nickname")).toHaveText("たろう");

  // 参加人数が司会者端末と公開端末に反映される
  await expect(host.getByTestId("participant-count")).toContainText("1");
  await expect(screen.getByTestId("participant-count")).toHaveText("1");

  // 2人目は名前の重複を直して参加する
  const second = await open();
  await second.goto(url);
  await second.getByLabel("ニックネーム").fill("たろう");
  await second.getByRole("button", { name: "参加する" }).click();
  await expect(second.locator("p[role=alert]")).toContainText("使われています");
  await second.getByLabel("ニックネーム").fill("じろう");
  await second.getByRole("button", { name: "参加する" }).click();
  await expect(second.getByTestId("nickname")).toHaveText("じろう");

  // 解答者は司会者の操作画面を使えない
  await player.goto("/host");
  await expect(player.getByRole("heading", { name: "司会者の権限を引き継ぐ" })).toBeVisible();
  await expect(player.getByRole("region", { name: "進行" })).toHaveCount(0);

  // 復旧コードで別の端末に引き継ぐ
  const backup = await open();
  await backup.goto("/host");
  await backup.getByLabel("復旧コード").fill(code);
  await backup.getByRole("button", { name: "引き継ぐ" }).click();
  await backup.getByRole("checkbox").check();
  await backup.getByRole("button", { name: "次へ" }).click();
  await expect(backup.getByText("たろう")).toBeVisible();
  await host.reload();
  await expect(host.getByRole("heading", { name: "司会者の権限を引き継ぐ" })).toBeVisible();

  // 古い解答者URLの /play だけが解答者の画面。ほかのパスは復帰先にできない
  await second.goto("/join?next=%2Fhost");
  await expect(second.getByText("参加先が正しくありません")).toBeVisible();

  if (process.env.SHOT_DIR) {
    for (const [name, p] of Object.entries({ host: backup, screen, second })) {
      await p.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
    }
  }
});
