import { expect, test } from "@playwright/test";
import { becomeHost, useQuiz } from "./session";

test("デモモード開始ボタンで100人が参加し、回答が自動で入る", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("デモモード確認");
  await host.getByLabel("問題文").fill("問題");
  for (let i = 1; i <= 4; i++) await host.getByLabel(`選択肢${i}`, { exact: true }).fill(`答え${i}`);
  await host.getByLabel("制限時間（秒）").fill("5");
  await host.getByRole("button", { name: "保存する" }).click();
  await host.goto("/host");
  const start = host.getByRole("button", { name: /デモモード開始/ });
  await expect(start).toBeDisabled();
  await useQuiz(host, "デモモード確認");
  await start.click();
  await expect(host.getByTestId("participant-count")).toHaveText("100");
  await host.getByRole("button", { name: "出題: 問題" }).click();
  await host.getByRole("button", { name: "回答開始" }).click();
  await expect(host.getByTestId("answered")).not.toHaveText("0", { timeout: 10_000 });
  await expect(host.getByText(/デモモード中/)).toBeVisible();
});
