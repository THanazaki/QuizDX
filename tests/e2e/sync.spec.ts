import { expect, test, type Page } from "@playwright/test";
import { becomeHost, playUrl, revealFinal, useQuiz } from "./session";

// 定期的な再取得（10秒ごと）より短い時間で反映されることを確かめ、Realtimeの通知が届いていることを保証する
const soon = { timeout: 3000 };

test("同じセッションの3画面が、全状態とリロード後で一致する", async ({ browser }) => {
  const open = async () => (await browser.newContext()).newPage();
  const host = await open();
  await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("同期確認");
  await host.getByRole("button", { name: "ピリオドを追加" }).click();
  for (const [qi, body] of ["同期の1問目", "同期の2問目"].entries()) {
    await host.getByLabel("問題文").nth(qi).fill(body);
    for (let i = 0; i < 4; i++) await host.getByLabel(`選択肢${i + 1}`, { exact: true }).nth(qi).fill(`答え${i + 1}`);
  }
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "同期確認");

  const screen = await open();
  await screen.goto((await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href"))!);
  const play = await open();
  await play.goto(await playUrl());
  await play.getByLabel("ニックネーム").fill("どうき");
  await play.getByRole("button", { name: "参加する" }).click();
  const status = host.getByTestId("status");

  /** 切り替え直後と、3画面すべてのリロード後の両方で確かめる */
  const both = async (check: () => Promise<void>) => {
    await check();
    await Promise.all([host, screen, play].map((p: Page) => p.reload()));
    await check();
  };

  await both(async () => {
    await expect(status).toHaveText("開始前", soon);
    await expect(screen.getByTestId("participant-count")).toHaveText("1", soon);
    await expect(play.getByTestId("nickname")).toHaveText("どうき", soon);
  });

  for (const [round, body] of ["同期の1問目", "同期の2問目"].entries()) {
    await host.getByRole("button", { name: `出題: ${body}` }).click();
    await both(async () => {
      await expect(status).toHaveText("シンキングタイム", soon);
      for (const p of [screen, play]) await expect(p.getByRole("heading", { name: body })).toBeVisible(soon);
    });
    await host.getByRole("button", { name: "回答開始" }).click();
    await expect(play.getByRole("button", { name: "答え1" })).toBeVisible(soon);
    await expect(screen.getByRole("timer")).toBeVisible(soon);
    await play.getByRole("button", { name: "答え1" }).click();
    await expect(play.getByText("回答を受け付けました")).toBeVisible(soon);
    await expect(host.getByTestId("answered")).toHaveText("1", soon);

    await expect(status).toHaveText("回答締切", { timeout: 15_000 });
    await host.getByRole("button", { name: "分布を表示" }).click();
    await both(async () => {
      await expect(status).toHaveText("分布を表示中", soon);
      await expect(screen.getByTestId("choice-a")).toContainText("1人", soon);
      await expect(host.getByTestId("choice-a")).toContainText("1人", soon);
      await expect(play.getByText("正解発表をお待ちください")).toBeVisible(soon);
    });
    await host.getByRole("button", { name: "正解発表" }).click();
    await both(async () => {
      await expect(status).toHaveText("正解発表", soon);
      await expect(screen.getByTestId("choice-a")).toContainText("✓ 正解", soon);
      await expect(play.getByTestId("outcome")).toContainText("正解", soon);
    });
    await host.getByRole("button", { name: "最初に押した10人を表示" }).click();
    await host.getByRole("button", { name: "最速の人を発表" }).click();
    await host.getByRole("button", { name: "ピリオドを終了" }).click();
    await both(async () => {
      await expect(status).toHaveText("ピリオド終了", soon);
      await expect(screen.getByTestId("champion")).toHaveText("どうき", soon);
      await expect(play.getByText(`ピリオド ${round + 1} 終了`)).toBeVisible(soon);
    });
  }

  await host.getByRole("button", { name: "総合結果を発表" }).click();
  await both(async () => {
    await expect(status).toHaveText("ゲーム終了", soon);
  });
  await revealFinal(host);
  await both(async () => {
    await expect(screen.getByTestId("winners")).toHaveText("どうき", soon);
    await expect(play.getByTestId("my-rank")).toHaveText("1位", soon);
  });
});
