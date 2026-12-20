import { expect, type Page } from "@playwright/test";

/** このブラウザの司会者が作ったルームを削除し、公開一覧に残さない。 */
export async function deleteRooms(host: Page) {
  host.removeAllListeners("dialog");
  host.on("dialog", (d) => d.accept());
  await host.goto("/host/quizzes");
  const buttons = host.getByRole("region", { name: "作成したルーム" }).getByRole("button", { name: "削除" });
  await expect(buttons.first()).toBeVisible();
  for (let n = await buttons.count(); n > 0; n--) {
    await buttons.first().click();
    await expect(buttons).toHaveCount(n - 1);
  }
}
