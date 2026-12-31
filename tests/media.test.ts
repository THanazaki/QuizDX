import { describe, expect, it } from "vitest";
import { q, setup, user } from "./helpers";
import { call } from "./helpers";

// 1x1 の PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";

describe("画像・映像の保管", () => {
  it("自分のフォルダにだけ保存でき、公開URLで読める。保存したパスを問題に指定できる", async () => {
    const { host } = await setup();
    const { data: me } = await host.auth.getUser();
    const path = `${me.user!.id}/${crypto.randomUUID()}.png`;
    const ok = await host.storage.from("quiz-media").upload(path, PNG, { contentType: "image/png" });
    expect(ok.error).toBeNull();
    const res = await fetch(`${url}/storage/v1/object/public/quiz-media/${path}`);
    expect(res.status).toBe(200);

    const other = `${crypto.randomUUID()}/${crypto.randomUUID()}.png`;
    expect((await host.storage.from("quiz-media").upload(other, PNG, { contentType: "image/png" })).error).not.toBeNull();
    const intruder = await user();
    expect((await intruder.storage.from("quiz-media").upload(`${me.user!.id}/${crypto.randomUUID()}.png`, PNG, { contentType: "image/png" })).error).not.toBeNull();
    expect((await host.storage.from("quiz-media").upload(`${me.user!.id}/${crypto.randomUUID()}.exe`, PNG, { contentType: "application/octet-stream" })).error).not.toBeNull();

    const id = await call(host, "save_quiz", {
      p_quiz_id: null, p_title: "メディア", p_questions: [q(1, "", { media: { kind: "image", path } })],
    });
    expect(id).toBeTruthy();
  });
});
