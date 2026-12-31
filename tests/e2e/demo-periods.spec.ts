import { expect, test, type Page } from "@playwright/test";
import { becomeHost, revealFinal, useQuiz } from "./session";

/** 1ピリオドを、最終問題まで進める。デモモードの回答が自動で入る。 */
async function playPeriod(host: Page, bodies: string[]) {
  const status = host.getByTestId("status");
  for (const body of bodies) {
    await host.getByRole("button", { name: `出題: ${body}` }).click();
    await host.getByRole("button", { name: "回答開始" }).click();
    await expect(status).toHaveText("回答締切", { timeout: 20_000 });
    await host.getByRole("button", { name: "分布を表示" }).click();
    await host.getByRole("button", { name: "正解発表" }).click();
    await expect(status).toHaveText("正解発表");
    const start = host.getByRole("button", { name: /^早押し(ワースト|ベスト)10を表示$/ });
    if (await start.isVisible()) {
      await start.click();
      await host.getByRole("button", { name: /^最(遅|速)の人を発表$/ }).click();
      await expect(host.getByRole("button", { name: /^最(遅|速)の人を発表$/ })).toHaveCount(0);
    }
    const finish = host.getByRole("button", { name: "ピリオドを終了" });
    if (await finish.isVisible()) {
      await finish.click();
      return;
    }
  }
  throw new Error("ピリオドが終わりませんでした");
}

test("デモモードで、複数のピリオドを通して進行し、新しいピリオドでは全員が復活する", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("複数ピリオド");
  const bodies = [["P1-1", "P1-2"], ["P2-1", "P2-2"]];
  await host.getByLabel("問題文").first().fill(bodies[0][0]);
  await host.getByRole("button", { name: "ピリオド1に問題を追加" }).click();
  await host.getByRole("button", { name: "ピリオドを追加" }).click();
  await host.getByRole("button", { name: "ピリオド2に問題を追加" }).click();
  for (const [i, body] of bodies.flat().entries()) {
    await host.getByLabel("問題文").nth(i).fill(body);
    for (let c = 1; c <= 4; c++) await host.getByLabel(`選択肢${c}`, { exact: true }).nth(i).fill(`答え${c}`);
    await host.getByLabel("制限時間（秒）").nth(i).fill("3");
  }
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "複数ピリオド");
  await host.getByRole("button", { name: /デモモード開始/ }).click();
  await expect(host.getByTestId("participant-count")).toHaveText("100");

  await playPeriod(host, bodies[0]);
  const status = host.getByTestId("status");
  await expect(status).toHaveText("ピリオド終了");
  // 次のピリオドの問題を選べる
  await expect(host.getByRole("button", { name: "出題: P2-1" })).toBeEnabled();
  await expect(host.getByRole("button", { name: "出題: P1-2" })).toHaveCount(0);

  await host.getByRole("button", { name: "出題: P2-1" }).click();
  // 新しいピリオドでは、前のピリオドで失格した人も全員が復活する
  await expect(host.getByTestId("group-生存")).toContainText("生存 100人");
  await host.getByRole("button", { name: "回答開始" }).click();
  await expect(status).toHaveText("回答締切", { timeout: 20_000 });
  await host.getByRole("button", { name: "分布を表示" }).click();
  await host.getByRole("button", { name: "正解発表" }).click();
  await expect(status).toHaveText("正解発表");
  const start = host.getByRole("button", { name: /^早押し(ワースト|ベスト)10を表示$/ });
  if (await start.isVisible()) {
    await start.click();
    await host.getByRole("button", { name: /^最(遅|速)の人を発表$/ }).click();
  }
  if (await host.getByRole("button", { name: "出題: P2-2" }).isVisible()) await playPeriod(host, ["P2-2"]);
  else await host.getByRole("button", { name: "ピリオドを終了" }).click();

  await host.getByRole("button", { name: "総合結果を発表" }).click();
  await expect(status).toHaveText("ゲーム終了");
  await revealFinal(host);
  await expect(host.getByTestId("ranking")).toBeVisible();
});
