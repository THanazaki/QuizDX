// ローカルのSupabaseに対して実行する（npm run db:start）
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { anon, call, join, q, questions, setup, user } from "./helpers";
import { resetSession } from "./admin";

describe("クイズ", () => {
  it("出題順と最終問題を自動で設定し、保存し直せる", async () => {
    const { host, quizId } = await setup();
    await call(host, "save_quiz", { p_quiz_id: quizId, p_title: "変更", p_questions: [...questions, q(2, "2-2")] });
    const { data } = await host.from("questions").select("body,order_in_period,is_final_of_period")
      .eq("quiz_id", quizId).order("body");
    expect(data?.map((x) => [x.body, x.order_in_period, x.is_final_of_period])).toEqual([
      ["1-1", 1, false], ["1-2", 2, true], ["2-1", 1, false], ["2-2", 2, true]]);
  });

  it.each([
    ["正解が選択肢にない", [q(1, "x", { correct_answers: ["z"] })], "invalid_question"],
    ["並べ替えの正解がない", [q(1, "x", { kind: "order", correct_answers: [] })], "invalid_question"],
    ["選択肢が7つ", [q(1, "x", { choices: "abcdefg".split("").map((id) => ({ id, text: id })) })], "invalid_question"],
    ["選択肢が1つ", [q(1, "x", { choices: [{ id: "a", text: "1" }] })], "invalid_question"],
    ["文字も画像もない選択肢", [q(1, "x", { choices: [{ id: "a", text: "" }, { id: "b", text: "2" }] })], "invalid_question"],
    ["不正なメディア", [q(1, "x", { media: { kind: "image", path: "../etc/passwd" } })], "invalid_question"],
    ["選択肢のIDが重複", [q(1, "x", { choices: [{ id: "a", text: "1" }, { id: "a", text: "2" }] })], "invalid_question"],
    ["選択肢が配列でない", [q(1, "x", { choices: "a" })], "invalid_question"],
    ["制限時間が範囲外", [q(1, "x", { time_limit_seconds: 301 })], "invalid_question"],
    ["ピリオドが連続しない", [q(1, "x"), q(3, "y")], "invalid_periods"],
    ["問題がない", [], "no_questions"],
  ])("不正な形式を拒否する: %s", async (_, p_questions, message) => {
    const host = await user();
    await expect(call(host, "save_quiz", { p_quiz_id: null, p_title: "x", p_questions })).rejects.toThrow(message);
  });

  it("他人のクイズは見えず、変更も使用もできない", async () => {
    const { quizId } = await setup();
    const other = await user();
    expect((await other.from("quizzes").select("id").eq("id", quizId)).data).toEqual([]);
    expect((await other.from("questions").select("id").eq("quiz_id", quizId)).data).toEqual([]);
    await expect(call(other, "save_quiz", { p_quiz_id: quizId, p_title: "x", p_questions: questions })).rejects.toThrow("quiz_not_found");
    await expect(call(other, "set_session_quiz", { p_quiz_id: quizId })).rejects.toThrow("not_host");
  });
});

describe("ホスト", () => {
  it("最初に確保した1人だけがホストになり、他の人は操作できない", async () => {
    await resetSession();
    const [a, b] = [await user(), await user()];
    expect(await call(a, "get_host_status")).toEqual({ host_claimed: false, is_host: false });
    await expect(call(a, "get_host_state")).rejects.toThrow("not_host");
    const [r1, r2] = await Promise.allSettled([call(a, "claim_session_host"), call(b, "claim_session_host")]);
    expect([r1.status, r2.status].sort()).toEqual(["fulfilled", "rejected"]);
    const [host, other] = r1.status === "fulfilled" ? [a, b] : [b, a];
    expect(await call(host, "get_host_status")).toEqual({ host_claimed: true, is_host: true });
    expect(await call(other, "get_host_status")).toEqual({ host_claimed: true, is_host: false });
    await expect(call(host, "claim_session_host")).rejects.toThrow("already_host");
    await expect(call(other, "claim_session_host")).rejects.toThrow("host_taken");
    expect((await host.from("users").select("role").single()).data).toEqual({ role: "host" });
    expect((await other.from("users").select("role").single()).data).toEqual({ role: "player" });
  });

});

describe("権限", () => {
  it("セッション関連のテーブルは、ホストでも直接読み書きできない", async () => {
    const { host } = await setup();
    for (const t of ["session_state", "session_secrets", "session_viewers", "session_entries", "periods", "session_questions", "period_entries", "answers"]) {
      expect((await host.from(t).select("*").limit(1)).error?.code, t).toBe("42501");
    }
    expect((await host.from("questions").insert({})).error?.code).toBe("42501");
    expect((await host.from("users").update({ role: "host" }).eq("id", "00000000-0000-0000-0000-000000000000")).error?.code).toBe("42501");
  });

  it("未ログインではRPCを実行できない", async () => {
    await setup();
    const c = anon();
    for (const fn of ["get_session_state", "get_host_status", "reset_session"]) {
      expect((await c.rpc(fn)).error?.code, fn).toBe("42501");
    }
  });

  it("参加者は司会者用の情報を取得できず、問題やトークンも受け取らない", async () => {
    const { links } = await setup();
    const p = await user();
    await expect(call(p, "get_session_state")).rejects.toThrow("not_member");
    await join(p, "a", links.join_token);
    for (const fn of ["get_host_state", "get_host_links", "reissue_recovery_code", "reset_session", "close_session"]) {
      await expect(call(p, fn)).rejects.toThrow("not_host");
    }
    const state = await call(p, "get_session_state");
    expect(Object.keys(state).sort()).toEqual(
      ["alive_count", "me", "participant_count", "server_now", "status", "title", "version"]);
  });

  it("公開端末は正しいトークンで登録した場合だけ参加用トークンを受け取る", async () => {
    const { links } = await setup();
    const s = await user();
    await expect(call(s, "register_screen", { p_token: links.join_token })).rejects.toThrow("invalid_token");
    await call(s, "register_screen", { p_token: links.screen_token });
    expect((await call(s, "get_session_state")).join_token).toBe(links.join_token);
    await expect(call(s, "get_host_state")).rejects.toThrow("not_host");
  });
});

describe("参加", () => {
  it("再送しても参加は1件で、最初の情報を返す", async () => {
    const { host, links } = await setup();
    const p = await user();
    const results = await Promise.all(["同じ人", "同じ人", "別名"].map((n) => join(p, n, links.join_token)));
    expect(new Set(results.map((r) => r.entry_id)).size).toBe(1);
    expect((await call(host, "get_host_state")).participants).toHaveLength(1);
  });

  it("名前の重複・空欄・ホスト本人・無効なトークン・トークンなしを拒否する", async () => {
    const { host, links } = await setup();
    await join(await user(), "Taro", links.join_token);
    const p = await user();
    await expect(join(p, " taro ", links.join_token)).rejects.toThrow("nickname_taken");
    await expect(join(p, "  ", links.join_token)).rejects.toThrow("invalid_nickname");
    await expect(join(p, "x", "0".repeat(32))).rejects.toThrow("invalid_token");
    await expect(join(p, "x")).rejects.toThrow("invalid_token");
    await expect(join(host, "host", links.join_token)).rejects.toThrow("host_cannot_join");
  });
});

describe("問題の複製", () => {
  it("クイズを編集しても、選び直すまでセッションの問題は変わらない。開始後は選び直せない", async () => {
    const { host, quizId, links } = await setup();
    const bodies = async () => (await call(host, "get_host_state")).questions.map((x: { body: string }) => x.body);
    await call(host, "save_quiz", { p_quiz_id: quizId, p_title: "x", p_questions: [q(1, "新")] });
    expect(await bodies()).toEqual(["1-1", "1-2", "2-1"]);
    await call(host, "set_session_quiz", { p_quiz_id: quizId });
    expect(await bodies()).toEqual(["新"]);

    const p = await user();
    await join(p, "p", links.join_token);
    const state = await call(host, "get_host_state");
    await call(host, "show_question", { p_expected_version: state.version, p_question_id: state.questions[0].id });
    await expect(call(host, "set_session_quiz", { p_quiz_id: quizId })).rejects.toThrow("session_started");
  });
});

describe("リセット", () => {
  it("エントリー・出題・進行を初期化し、ホストとクイズは維持して参加用トークンを再発行する", async () => {
    const { host, links } = await setup();
    const [p, screen] = [await user(), await user()];
    await join(p, "p", links.join_token);
    await call(screen, "register_screen", { p_token: links.screen_token });
    const state = await call(host, "get_host_state");
    await call(host, "show_question", { p_expected_version: state.version, p_question_id: state.questions[0].id });
    await call(host, "reset_session");
    await call(host, "reset_session"); // 再送しても同じ

    const after = await call(host, "get_host_state");
    expect(after).toMatchObject({ status: "waiting", participants: [], title: "テスト" });
    expect(after.questions.map((x: { presented: boolean }) => x.presented)).toEqual([false, false, false]);
    expect(after.version).toBeGreaterThan(state.version);
    expect(after.current).toBeUndefined();
    await expect(call(p, "get_session_state")).rejects.toThrow("not_member");
    const fresh = await call(host, "get_host_links");
    expect(fresh.join_token).not.toBe(links.join_token);
    expect(fresh.screen_token).toBe(links.screen_token);
    expect((await call(screen, "get_session_state")).join_token).toBe(fresh.join_token);
    // 古いトークンでは参加できず、新しいトークンなら同じ名前で入り直せる
    await expect(join(p, "p", links.join_token)).rejects.toThrow("invalid_token");
    await join(p, "p", fresh.join_token);
  });

  it("終了したセッションも、リセットして次の回を始められる", async () => {
    const { host, links } = await setup();
    const p = await user();
    await join(p, "p", links.join_token);
    await call(host, "close_session");
    await call(host, "close_session"); // 再送しても同じ
    await expect(join(await user(), "q", (await call(host, "get_host_links")).join_token)).rejects.toThrow("session_finished");
    expect(await call(p, "get_session_state")).toMatchObject({ status: "game_finished", final: { ranking: [], total: 0, period_champions: [] } });
    await call(host, "reset_session");
    expect((await call(host, "get_host_state")).status).toBe("waiting");
  });
});

describe("復旧コード", () => {
  it("クイズとホスト権限を引き継ぎ、元のホストは権限を失う。コードは再利用できない", async () => {
    const { host, quizId, code } = await setup();
    const next = await user();
    const typed = code.toLowerCase().match(/.{4}/g)!.join("-");
    const r = await call(next, "claim_host", { p_code: typed });
    expect(r.ok).toBe(true);
    expect((await call(next, "get_host_state")).title).toBe("テスト");
    expect((await next.from("quizzes").select("id")).data).toEqual([{ id: quizId }]);
    await expect(call(host, "get_host_state")).rejects.toThrow("not_host");
    expect((await host.from("users").select("role").single()).data).toEqual({ role: "player" });
    expect(await call(host, "claim_host", { p_code: code })).toEqual({ ok: false, error: "invalid_code" });
  });

  it("10回失敗すると、正しいコードも拒否する", async () => {
    const { code } = await setup();
    const other = await user();
    for (let i = 0; i < 10; i++) {
      expect((await call(other, "claim_host", { p_code: "x" })).error).toBe("invalid_code");
    }
    expect((await call(other, "claim_host", { p_code: code })).error).toBe("too_many_attempts");
  });

  it("解答者として参加中の人は引き継げない", async () => {
    const { code, links } = await setup();
    const p = await user();
    await join(p, "p", links.join_token);
    expect((await call(p, "claim_host", { p_code: code })).error).toBe("host_cannot_join");
  });

  it("再発行すると古いコードは使えない", async () => {
    const { host, code } = await setup();
    const fresh = await call(host, "reissue_recovery_code");
    const other = await user();
    expect((await call(other, "claim_host", { p_code: code })).ok).toBe(false);
    expect((await call(other, "claim_host", { p_code: fresh })).ok).toBe(true);
  });
});

describe("Realtime", () => {
  const subscribe = (c: SupabaseClient, onChange: (p: unknown) => void) =>
    new Promise<string>((resolve) => {
      c.channel("session_state:1", { config: { private: true } })
        .on("broadcast", { event: "changed" }, (m) => onChange(m.payload))
        .subscribe((s) => s !== "CLOSED" && resolve(s));
    });

  it("関係者だけが購読でき、通知には version だけが入る", async () => {
    const { host, links } = await setup();
    const p = await user();
    await join(p, "p", links.join_token);
    const received: Record<string, unknown>[] = [];
    expect(await subscribe(p, (x) => received.push(x as Record<string, unknown>))).toBe("SUBSCRIBED");
    const outsider = await user();
    expect(await subscribe(outsider, () => {})).toBe("CHANNEL_ERROR");

    const before = (await call(host, "get_host_state")).version;
    await call(host, "set_session_quiz", { p_quiz_id: (await call(host, "get_host_state")).quiz_id });
    await expect.poll(() => received.length, { timeout: 10000 }).toBe(1);
    expect(received[0].version).toBe(before + 1);
    expect(Object.keys(received[0]).filter((k) => k !== "id")).toEqual(["version"]);
    await Promise.all([p.removeAllChannels(), outsider.removeAllChannels()]);
  });
});
