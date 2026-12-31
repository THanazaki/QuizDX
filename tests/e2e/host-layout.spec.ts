import { expect, test } from "@playwright/test";

test("100人参加中でも、司会者画面の主要な操作が最初の画面に収まる", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  const participants = Array.from({ length: 100 }, (_, i) => ({
    entry_id: `e${i}`, nickname: `ながいニックネームの人${i}`, standing: i < 30 ? "alive" : i < 95 ? "eliminated" : "spectator",
  }));
  const questions = Array.from({ length: 20 }, (_, i) => ({
    id: `q${i}`, period_number: i < 10 ? 1 : 2, order_in_period: (i % 10) + 1, body: `少し長めの問題文がここに入ります。第${i + 1}問はどれでしょうか？`,
    choices: ["a", "b", "c", "d"].map((id) => ({ id, text: `選択肢${id}` })), correct_answers: ["a"],
    time_limit_seconds: 20, is_final_of_period: i % 10 === 9, presented: i < 3,
  }));
  const state = {
    title: "大人数の確認", quiz_id: null, status: "showing_distribution", version: 1, server_now: new Date().toISOString(),
    next_period_number: null, participants, questions,
    current: {
      question_id: "q2", deadline_at: null, grace_ms: 1000, alive_count: 30, answers: [],
      distribution: ["a", "b", "c", "d"].map((choice_id, i) => ({ choice_id, count: 12 - i * 2 })),
    },
  };
  await page.route("**/rpc/get_host_status", (r) => r.fulfill({ json: { host_claimed: true, is_host: true } }));
  await page.route("**/rpc/get_host_state", (r) => r.fulfill({ json: state }));
  await page.route("**/rpc/get_host_links", (r) => r.fulfill({ json: { join_token: "0".repeat(32), screen_token: "1".repeat(32) } }));
  for (const [name, width, height] of [["pc", 1280, 800], ["tablet", 768, 1024], ["phone", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/host");
    const button = page.getByRole("button", { name: "正解発表" });
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("group-失格")).toContainText("失格 65人");
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/hostcrowd-${name}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width);
    const controls = (await page.getByRole("region", { name: "進行", exact: true }).boundingBox())!;
    const list = (await page.getByRole("region", { name: "問題リスト" }).boundingBox())!;
    // 広い画面では横に、狭い画面では進行の下に並ぶ
    if (width >= 1024) {
      expect(list.x).toBeGreaterThan(controls.x + controls.width);
      await expect(page.getByRole("region", { name: "参加者", exact: true })).toBeInViewport();
    } else expect(list.y).toBeGreaterThan(controls.y + controls.height);
  }
});
