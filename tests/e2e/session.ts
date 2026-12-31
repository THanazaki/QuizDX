import { expect, type Page } from "@playwright/test";
import { currentJoinToken, resetSession } from "../admin";

/** セッションを初期化し、このブラウザを司会者にする。復旧コードを返す。 */
export async function becomeHost(host: Page) {
  await resetSession();
  host.on("dialog", (d) => d.accept());
  await host.goto("/host");
  await host.getByRole("button", { name: "このブラウザを司会者にする" }).click();
  const code = await host.getByTestId("recovery-code").innerText();
  await expect(host.getByRole("button", { name: "次へ" })).toBeDisabled();
  await host.getByRole("checkbox", { name: /控えました/ }).check();
  await host.getByRole("button", { name: "次へ" }).click();
  await expect(host.getByRole("region", { name: "進行" })).toBeVisible();
  return code;
}

/** 保存済みのクイズを、このセッションで使う。 */
export async function useQuiz(host: Page, title: string) {
  await host.goto("/host");
  await host.getByRole("combobox", { name: "使用するクイズ" }).selectOption({ label: title });
  await expect(host.getByRole("region", { name: "問題リスト" }).getByRole("button", { name: /^出題:/ }).first()).toBeVisible();
}

/** QRコードと同じ、解答者端末の参加URL。 */
export async function playUrl() {
  return `/play?token=${await currentJoinToken()}`;
}

/** 総合成績を、司会者のボタンでトップ10の最後（1位）まで1人ずつ表示する。 */
export async function revealFinal(host: Page) {
  const next = host.getByRole("button", { name: /^\d+位を表示$/ });
  for (let i = 0; i < 10 && (await next.isVisible()); i++) {
    await next.click();
    await host.waitForTimeout(300);
  }
}
