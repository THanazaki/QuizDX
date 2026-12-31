import { describe, expect, it } from "vitest";
import { joinPath, parseNext } from "@/lib/next-path";

const token = "0123456789abcdef0123456789abcdef";

describe("parseNext", () => {
  it("解答者画面とトークンを許可する", () => {
    expect(parseNext(`/play?token=${token}`)).toEqual({ path: `/play?token=${token}`, token });
    expect(parseNext("/play")).toEqual({ path: "/play", token: null });
  });

  it.each([
    null, "", "//evil.example", "https://evil.example", "//evil.example/play",
    "https://evil.example/play", "/host", `/screen?token=${token}`, "/rooms/0b5c1c9e-1111-4222-8333-444455556666/play",
    "/play/../host", "/play?x=1", "/play?token=bad", "/play#x", "/\\evil.example",
    "javascript:alert(1)", "/play\n", "/player", "/play/",
  ])("それ以外は拒否する: %s", (next) => {
    expect(parseNext(next)).toBeNull();
  });

  it("joinPath と対になる", () => {
    const next = new URL(joinPath(token), "http://x").searchParams.get("next");
    expect(parseNext(next)).toEqual({ path: `/play?token=${token}`, token });
    expect(parseNext(new URL(joinPath(), "http://x").searchParams.get("next"))).toEqual({ path: "/play", token: null });
  });
});
