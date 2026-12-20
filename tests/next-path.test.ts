import { describe, expect, it } from "vitest";
import { joinPath, parseNext } from "@/lib/next-path";

const id = "0b5c1c9e-1111-4222-8333-444455556666";
const token = "0123456789abcdef0123456789abcdef";

describe("parseNext", () => {
  it("解答者画面とトークンを許可する", () => {
    expect(parseNext(`/rooms/${id}/play?token=${token}`)).toEqual({ path: `/rooms/${id}/play?token=${token}`, roomId: id, token });
    expect(parseNext(`/rooms/${id}/play`)).toEqual({ path: `/rooms/${id}/play`, roomId: id, token: null });
  });

  it.each([
    null, "", "//evil.example", "https://evil.example", `//evil.example/rooms/${id}/play`,
    `https://evil.example/rooms/${id}/play`, `/rooms/${id}/host`, `/rooms/${id}/screen?token=${token}`,
    `/rooms/${id}/play/../host`, `/rooms/${id}/play?x=1`, `/rooms/${id}/play?token=bad`,
    `/rooms/${id}/play#x`, "/\\evil.example", "javascript:alert(1)", `/rooms/${id}/play\n`,
  ])("それ以外は / にする: %s", (next) => {
    expect(parseNext(next).path).toBe("/");
  });

  it("joinPath と対になる", () => {
    const next = new URL(joinPath(id, token), "http://x").searchParams.get("next");
    expect(parseNext(next)).toMatchObject({ roomId: id, token });
  });
});
