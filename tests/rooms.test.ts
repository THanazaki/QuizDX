// ローカルのSupabaseに対して実行する（npm run db:start）
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { anon, call, join, q, questions, setup, user } from "./helpers";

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
    ["正解がない", [q(1, "x", { correct_answers: [] })], "invalid_question"],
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
    await expect(call(other, "create_room", { p_quiz_id: quizId, p_title: "x", p_is_public: true })).rejects.toThrow("quiz_not_found");
  });
});

describe("権限", () => {
  it("ルーム関連のテーブルは、司会者でも直接読み書きできない", async () => {
    const { host } = await setup();
    for (const t of ["rooms", "room_secrets", "room_viewers", "room_entries", "periods", "room_questions", "period_entries", "answers"]) {
      expect((await host.from(t).select("*").limit(1)).error?.code, t).toBe("42501");
    }
    expect((await host.from("questions").insert({})).error?.code).toBe("42501");
  });

  it("未ログインではRPCを実行できない", async () => {
    const { roomId } = await setup();
    const c = anon();
    for (const [fn, args] of [["list_public_rooms", {}], ["get_room_state", { p_room_id: roomId }]] as const) {
      expect((await c.rpc(fn, args)).error?.code).toBe("42501");
    }
  });

  it("参加者は司会者用の情報を取得できず、問題やトークンも受け取らない", async () => {
    const { roomId } = await setup();
    const p = await user();
    await expect(call(p, "get_room_state", { p_room_id: roomId })).rejects.toThrow("not_member");
    await join(p, roomId, "a");
    for (const fn of ["get_host_state", "get_host_links", "reissue_recovery_code", "resync_room_questions"]) {
      await expect(call(p, fn, { p_room_id: roomId })).rejects.toThrow("not_host");
    }
    const state = await call(p, "get_room_state", { p_room_id: roomId });
    expect(Object.keys(state).sort()).toEqual(
      ["alive_count", "me", "participant_count", "room_id", "server_now", "status", "title", "version"]);
  });

  it("公開端末は正しいトークンで登録した場合だけ参加用トークンを受け取る", async () => {
    const { roomId, links } = await setup();
    const s = await user();
    await expect(call(s, "register_screen", { p_room_id: roomId, p_token: links.join_token })).rejects.toThrow("invalid_token");
    await call(s, "register_screen", { p_room_id: roomId, p_token: links.screen_token });
    expect((await call(s, "get_room_state", { p_room_id: roomId })).join_token).toBe(links.join_token);
    await expect(call(s, "get_host_state", { p_room_id: roomId })).rejects.toThrow("not_host");
  });
});

describe("参加", () => {
  it("再送しても参加は1件で、最初の情報を返す", async () => {
    const { host, roomId } = await setup();
    const p = await user();
    const results = await Promise.all([join(p, roomId, "同じ人"), join(p, roomId, "同じ人"), join(p, roomId, "別名")]);
    expect(new Set(results.map((r) => r.entry_id)).size).toBe(1);
    expect((await call(host, "get_host_state", { p_room_id: roomId })).participants).toHaveLength(1);
  });

  it("名前の重複・空欄・司会者本人・無効なトークンを拒否する", async () => {
    const { host, roomId } = await setup();
    await join(await user(), roomId, "Taro");
    const p = await user();
    await expect(join(p, roomId, " taro ")).rejects.toThrow("nickname_taken");
    await expect(join(p, roomId, "  ")).rejects.toThrow("invalid_nickname");
    await expect(join(p, roomId, "x", "0".repeat(32))).rejects.toThrow("invalid_token");
    await expect(join(host, roomId, "host")).rejects.toThrow("host_cannot_join");
  });

  it("非公開ルームは一覧に出ず、トークンがある場合だけ参加できる", async () => {
    const { roomId, links } = await setup(false);
    const p = await user();
    const rooms = await call(p, "list_public_rooms");
    expect(rooms.map((r: { id: string }) => r.id)).not.toContain(roomId);
    await expect(join(p, roomId, "x")).rejects.toThrow("token_required");
    await join(p, roomId, "x", links.join_token);
  });
});

describe("問題の複製", () => {
  it("クイズを編集しても、反映するまでルームの問題は変わらない", async () => {
    const { host, roomId, quizId } = await setup();
    const bodies = async () => (await call(host, "get_host_state", { p_room_id: roomId })).questions.map((x: { body: string }) => x.body);
    await call(host, "save_quiz", { p_quiz_id: quizId, p_title: "x", p_questions: [q(1, "新")] });
    expect(await bodies()).toEqual(["1-1", "1-2", "2-1"]);
    await call(host, "resync_room_questions", { p_room_id: roomId });
    expect(await bodies()).toEqual(["新"]);
  });
});

describe("復旧コード", () => {
  it("全クイズと全ルームを引き継ぎ、元の司会者は権限を失う。コードは再利用できない", async () => {
    const { host, roomId, quizId, code } = await setup();
    const next = await user();
    const typed = code.toLowerCase().match(/.{4}/g)!.join("-");
    const r = await call(next, "claim_host", { p_room_id: roomId, p_code: typed });
    expect(r.ok).toBe(true);
    expect((await call(next, "get_host_state", { p_room_id: roomId })).room_id).toBe(roomId);
    expect((await next.from("quizzes").select("id")).data).toEqual([{ id: quizId }]);
    await expect(call(host, "get_host_state", { p_room_id: roomId })).rejects.toThrow("not_host");
    expect(await call(host, "claim_host", { p_room_id: roomId, p_code: code })).toEqual({ ok: false, error: "invalid_code" });
  });

  it("10回失敗すると、正しいコードも拒否する", async () => {
    const { roomId, code } = await setup();
    const other = await user();
    for (let i = 0; i < 10; i++) {
      expect((await call(other, "claim_host", { p_room_id: roomId, p_code: "x" })).error).toBe("invalid_code");
    }
    expect((await call(other, "claim_host", { p_room_id: roomId, p_code: code })).error).toBe("too_many_attempts");
  });

  it("解答者として参加中の人は引き継げない", async () => {
    const { roomId, code } = await setup();
    const p = await user();
    await join(p, roomId, "p");
    expect((await call(p, "claim_host", { p_room_id: roomId, p_code: code })).error).toBe("host_cannot_join");
  });

  it("再発行すると古いコードは使えない", async () => {
    const { host, roomId, code } = await setup();
    const fresh = await call(host, "reissue_recovery_code", { p_room_id: roomId });
    const other = await user();
    expect((await call(other, "claim_host", { p_room_id: roomId, p_code: code })).ok).toBe(false);
    expect((await call(other, "claim_host", { p_room_id: roomId, p_code: fresh })).ok).toBe(true);
  });
});

describe("Realtime", () => {
  const subscribe = (c: SupabaseClient, roomId: string, onChange: (p: unknown) => void) =>
    new Promise<string>((resolve) => {
      c.channel(`room:${roomId}`, { config: { private: true } })
        .on("broadcast", { event: "changed" }, (m) => onChange(m.payload))
        .subscribe((s) => s !== "CLOSED" && resolve(s));
    });

  it("関係者だけが購読でき、通知には version だけが入る", async () => {
    const { host, roomId } = await setup();
    const p = await user();
    await join(p, roomId, "p");
    const received: Record<string, unknown>[] = [];
    expect(await subscribe(p, roomId, (x) => received.push(x as Record<string, unknown>))).toBe("SUBSCRIBED");
    const outsider = await user();
    expect(await subscribe(outsider, roomId, () => {})).toBe("CHANNEL_ERROR");

    await call(host, "resync_room_questions", { p_room_id: roomId });
    await expect.poll(() => received.length, { timeout: 10000 }).toBe(1);
    expect(received[0].version).toBe(2);
    expect(Object.keys(received[0]).filter((k) => k !== "id")).toEqual(["version"]);
    await Promise.all([p.removeAllChannels(), outsider.removeAllChannels()]);
  });
});

describe("ルームの整理", () => {
  const list = async (c: Awaited<ReturnType<typeof user>>) => (await call(c, "list_my_rooms")) as { id: string; status: string; archived: boolean }[];
  const publicIds = async (c: Awaited<ReturnType<typeof user>>) => ((await call(c, "list_public_rooms")) as { id: string }[]).map((r) => r.id);

  it("終了すると公開一覧から外れて参加できなくなり、アーカイブと削除ができる", async () => {
    const { host, roomId, links } = await setup();
    const [player, other] = [await user(), await user()];
    await join(player, roomId, "p");
    expect(await call(player, "list_joined_rooms")).toEqual([{ id: roomId, title: "ルーム" }]);
    const p_room_id = roomId;
    for (const [fn, args] of [["close_room", {}], ["delete_room", {}], ["archive_room", { p_archived: true }]] as const) {
      await expect(call(other, fn, { p_room_id, ...args })).rejects.toThrow("not_host");
    }
    await expect(call(host, "archive_room", { p_room_id, p_archived: true })).rejects.toThrow("room_not_finished");

    await call(host, "close_room", { p_room_id });
    await call(host, "close_room", { p_room_id }); // 再送しても同じ
    expect(await publicIds(other)).not.toContain(roomId);
    expect(await call(player, "list_joined_rooms")).toEqual([]);
    await expect(join(other, roomId, "q", links.join_token)).rejects.toThrow("room_finished");
    expect(await call(player, "get_room_state", { p_room_id })).toMatchObject({ status: "game_finished", final: { ranking: [], period_champions: [] } });

    await call(host, "archive_room", { p_room_id, p_archived: true });
    expect(await list(host)).toMatchObject([{ id: roomId, status: "game_finished", archived: true }]);
    await call(host, "delete_room", { p_room_id });
    expect(await list(host)).toEqual([]);
    await expect(call(player, "get_room_state", { p_room_id })).rejects.toThrow("not_member");
  });
});
