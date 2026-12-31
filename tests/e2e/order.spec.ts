import { expect, test } from "@playwright/test";
import { becomeHost, playUrl, useQuiz } from "./session";

test("複数正解の最終問題のあと、並べ替え（ボーナス）を全員で回答し、正解を段階的に公開する", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  await becomeHost(host);
  await host.goto("/host/quizzes/new");
  await host.getByLabel("クイズのタイトル").fill("ボーナス確認");
  // 1問目（最終問題）: 正解が2つの問題
  await host.getByLabel("問題文").fill("日本の都道府県はどれ？（2つ）");
  for (const [i, text] of ["東京", "ソウル", "大阪", "北京"].entries()) await host.getByLabel(`選択肢${i + 1}`, { exact: true }).fill(text);
  await host.getByRole("checkbox", { name: /正解を複数にする/ }).check();
  await host.getByLabel("選択肢3を正解にする").check();
  await host.getByLabel("制限時間（秒）").fill("6");
  // 2問目: 並べ替え（ボーナス）
  await host.getByRole("button", { name: "ピリオド1に問題を追加" }).click();
  await host.getByLabel("問題文").last().fill("北から順に並べてください");
  await host.getByRole("checkbox", { name: /並べ替えクイズ（ボーナス）/ }).check();
  await expect(host.getByLabel("制限時間（秒）").last()).toHaveValue("15");
  for (const [i, text] of ["大阪", "札幌", "那覇", "仙台"].entries()) {
    await host.getByLabel(`選択肢${"ABCD"[i]}`, { exact: true }).fill(text);
  }
  for (const [i, label] of ["B", "D", "A", "C"].entries()) await host.getByLabel(`${i + 1}番目`).selectOption({ label });
  await host.getByLabel("選択肢Bの補足情報").fill("札幌は北海道");
  await host.getByLabel("選択肢Dの補足情報").fill("仙台は東北");
  await expect(host.getByText("正しい順番: B → D → A → C")).toBeVisible();
  await expect(host.locator("span", { hasText: /^最終問題$/ })).toHaveCount(1); // 最終問題は並べ替えの手前の問題
  await host.getByRole("button", { name: "保存する" }).click();
  await useQuiz(host, "ボーナス確認");

  const screen = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await screen.goto((await host.getByRole("link", { name: "公開端末の画面を開く" }).getAttribute("href"))!);
  const phone = { viewport: { width: 390, height: 844 }, hasTouch: true };
  const join = async (name: string) => {
    const p = await (await browser.newContext(phone)).newPage();
    await p.goto(await playUrl());
    await p.getByLabel("ニックネーム").fill(name);
    await p.getByRole("button", { name: "参加する" }).click();
    await expect(p.getByTestId("nickname")).toHaveText(name);
    return p;
  };
  const taro = await join("たろう");
  const jiro = await join("じろう");
  const status = host.getByTestId("status");

  // 複数正解: 出題時から「正解は2つ」と表示。分布は通常どおり、正解発表のあとに「正解：○人」
  await host.getByRole("button", { name: "出題: 日本の都道府県はどれ？（2つ）" }).click();
  await expect(screen.getByTestId("multi-notice")).toHaveText("正解は2つ");
  await expect(taro.getByTestId("multi-notice")).toContainText("正解は2つ");
  await host.getByRole("button", { name: "回答開始" }).click();
  await taro.getByRole("button", { name: "東京" }).click();
  await taro.getByRole("button", { name: "大阪" }).click();
  await taro.getByRole("button", { name: "回答する" }).click(); // 最後のボタンを押した時刻が回答時間
  await jiro.getByRole("button", { name: "東京" }).click(); // 1つだけでは失格
  await jiro.getByRole("button", { name: "回答する" }).click();
  await expect(status).toHaveText("回答締切", { timeout: 20_000 });
  await host.getByRole("button", { name: "分布を表示" }).click();
  await expect(screen.getByTestId("choice-a")).toContainText("2人");
  await expect(screen.getByTestId("correct-people")).toHaveCount(0);
  await host.getByRole("button", { name: "正解発表" }).click();
  await expect(screen.getByTestId("correct-people")).toHaveText("正解：1人");
  await host.getByRole("button", { name: "早押しベスト10を表示" }).click();
  await host.getByRole("button", { name: "最速の人を発表" }).click();
  await expect(taro.getByText("あなたがピリオドチャンピオンです")).toBeVisible();

  // ボーナス: 失格した人も回答できる
  await host.getByRole("button", { name: "出題: 北から順に並べてください" }).click();
  await expect(screen.getByTestId("bonus-flag")).toBeVisible();
  await host.getByRole("button", { name: "回答開始" }).click();
  const send = jiro.getByRole("button", { name: "この順番で回答する" });
  await jiro.getByRole("button", { name: "大阪" }).click();
  await jiro.getByRole("button", { name: "大阪" }).click(); // 取り消して選び直せる
  for (const name of ["札幌", "仙台", "大阪", "那覇"]) await jiro.getByRole("button", { name }).click();
  await send.click();
  await expect(jiro.getByText("回答を受け付けました")).toBeVisible();
  await taro.getByRole("button", { name: "大阪" }).click();
  for (const name of ["札幌", "仙台", "那覇"]) await taro.getByRole("button", { name }).click();
  await taro.getByRole("button", { name: "この順番で回答する" }).click(); // チャンピオンは不正解

  await expect(status).toHaveText("回答締切", { timeout: 25_000 });
  await host.getByRole("button", { name: "ピリオドチャンピオンの答えを表示" }).click();
  await expect(screen.getByTestId("champion-answer")).toContainText("たろう");
  const rows = screen.getByTestId("order-row");
  await expect(screen.getByTestId("champion-cell")).toHaveText(["A. 大阪", "B. 札幌", "D. 仙台", "C. 那覇"]);
  await expect(screen.getByTestId("correct-cell")).toHaveCount(0);
  await host.getByRole("button", { name: "正解発表" }).click();
  await expect(screen.getByTestId("correct-cell")).toHaveText(["？", "？", "？", "？"]);
  await expect(screen.getByTestId("champion-cell")).toHaveText(["A", "B", "D", "C"]);
  await host.getByRole("button", { name: "1番目の正解を表示" }).click();
  await expect(rows.nth(0).getByTestId("correct-cell")).toContainText("B. 札幌");
  await expect(rows.nth(0).getByTestId("champion-cell")).toHaveText("A✗"); // 公開した位置ごとに、チャンピオンの答えの正誤を示す
  await expect(screen.getByTestId("choice-note")).toHaveText("札幌は北海道"); // 公開した位置の補足だけ
  await expect(screen.getByText("仙台は東北")).toHaveCount(0);
  await expect(rows.nth(1).getByTestId("correct-cell")).toHaveText("？");
  await host.getByRole("button", { name: "2番目の正解を表示" }).click();
  await expect(rows.nth(1).getByTestId("correct-cell")).toContainText("D. 仙台");
  await expect(rows.nth(2).getByTestId("correct-cell")).toHaveText("？");
  await expect(jiro.getByTestId("bonus-result")).toHaveCount(0);
  await host.getByRole("button", { name: /^3番目以降の正解を表示$/ }).click();
  await expect(rows.nth(3).getByTestId("correct-cell")).toContainText("C. 那覇");
  await expect(screen.getByTestId("champion-verdict")).toContainText("不正解");
  await expect(host.getByTestId("host-champion-verdict")).toContainText("不正解");
  await expect(jiro.getByTestId("bonus-champion")).toContainText("不正解");
  await expect(screen.getByTestId("choice-note")).toHaveText(["札幌は北海道", "仙台は東北"]);
  await expect(jiro.getByTestId("choice-note")).toHaveCount(2);
  await expect(jiro.getByTestId("bonus-result")).toContainText("正解");
  // チャンピオンが不正解なので、ほかの正解者を表示できる
  await expect(screen.getByTestId("order-winners")).toHaveCount(0);
  await host.getByRole("button", { name: "ほかの正解者全員を表示" }).click();
  await expect(screen.getByTestId("order-winners")).toContainText("じろう");

  // ボーナスは成績に含まれない。ピリオドの結果はそのまま
  await host.getByRole("button", { name: "ピリオドを終了" }).click();
  await expect(screen.getByTestId("champion")).toHaveText("たろう");
  await host.getByRole("button", { name: "総合結果を発表" }).click();
  await expect(status).toHaveText("ゲーム終了");
});
