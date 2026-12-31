-- 単一セッション化: ルームを廃止し、ホスト1人・固定1行の session_state にする
-- 設計: docs/design/04-single-session.md
-- 既存のルームと参加者・結果は破棄する（クイズとユーザーは残す）。

-- 1. 旧い関数・ポリシーを削除する
drop policy room_members_receive on realtime.messages;
drop function
  public.create_room(uuid, text, boolean), public.resync_room_questions(uuid),
  public.get_host_links(uuid), public.reissue_recovery_code(uuid), public.claim_host(uuid, text),
  public.list_public_rooms(), public.list_my_rooms(), public.list_joined_rooms(),
  public.join_room(uuid, text, text), public.register_screen(uuid, text),
  public.get_room_state(uuid), public.get_host_state(uuid),
  public.show_question(uuid, int, uuid), public.start_answering(uuid, int), public.close_answering(uuid, int),
  public.reveal_result(uuid, int), public.finish_period(uuid, int), public.finish_game(uuid, int),
  public.close_room(uuid), public.archive_room(uuid, boolean), public.delete_room(uuid),
  public.submit_answer(uuid, jsonb, bigint);
drop function
  private.next_period_number(public.rooms), private.judge_question(uuid), private.outcome(uuid),
  private.distribution(uuid), private.final_result(uuid), private.copy_questions(uuid, uuid),
  private.can_receive_topic(text), private.require_host(uuid), private.lock_room(uuid, int);
-- トリガーも一緒に削除される
drop function private.notify_room_changed() cascade;
drop function private.notify_room_deleted() cascade;
drop function private.touch_room() cascade;

-- 2. テーブルの変更
delete from public.rooms where true; -- 参加者・ピリオド・問題・回答も連鎖して消える

alter type public.room_status rename to session_status;
alter table public.users
  add column role text not null default 'player' check (role in ('player', 'host'));

alter table public.room_secrets drop column room_id;
alter table public.room_secrets rename to session_secrets;
alter table public.session_secrets add column id int primary key default 1 check (id = 1);

alter table public.room_viewers drop column room_id;
alter table public.room_viewers rename to session_viewers;
alter table public.session_viewers add primary key (user_id);

alter table public.room_entries drop column room_id;
alter table public.room_entries rename to session_entries;
alter table public.session_entries add constraint session_entries_user_id_key unique (user_id);
create unique index session_entries_nickname_key on public.session_entries (lower(nickname));

alter table public.periods drop column room_id;
alter table public.periods add constraint periods_period_number_key unique (period_number);

alter table public.room_questions drop column room_id;
alter table public.room_questions rename to session_questions;
alter table public.answers rename column room_question_id to question_id;

alter table public.rooms
  drop column id, drop column is_public, drop column archived_at, drop column last_active_at;
alter table public.rooms rename to session_state;
alter table public.session_state rename column current_room_question_id to current_question_id;
alter table public.session_state
  add column id int primary key default 1 check (id = 1),
  alter column host_id drop not null, -- 最初のホストが確保するまで空
  alter column title set default 'クイズ大会';
alter table public.session_state enable row level security; -- 方針は従来どおり、直接の参照は許可しない

-- 固定の1行と、誰も知らない復旧コードの秘密行（ホストが確保したときに置き換える）
insert into public.session_state (id) values (1);
insert into public.session_secrets (id, join_token, screen_token, recovery_code_hash)
values (1, private.new_token(), private.new_token(), private.hash_recovery_code(private.new_recovery_code()));

-- 3. 権限
create function private.require_host() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := private.require_uid();
begin
  if not exists (select 1 from public.users u join public.session_state s on s.host_id = u.id
                 where u.id = v and u.role = 'host') then
    perform private.fail('not_host');
  end if;
  return v;
end $$;

-- ホストの確保状況。/host が操作画面・確保・引き継ぎのどれを出すか決める
create function public.get_host_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_uid();
begin
  return (select jsonb_build_object('host_claimed', host_id is not null, 'is_host', coalesce(host_id = v_uid, false))
          from public.session_state where id = 1);
end $$;

-- 最初のホストになる。復旧コードはここでしか表示されない
create function public.claim_session_host() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  s public.session_state;
  v_code text := private.new_recovery_code();
begin
  select * into s from public.session_state where id = 1 for update;
  if s.host_id is not null then
    perform private.fail(case when s.host_id = v_uid then 'already_host' else 'host_taken' end);
  end if;
  if exists (select 1 from public.session_entries where user_id = v_uid) then
    perform private.fail('host_cannot_join');
  end if;
  update public.users set role = 'host' where id = v_uid;
  update public.session_state set host_id = v_uid, version = version + 1 where id = 1;
  update public.session_secrets
  set recovery_code_hash = private.hash_recovery_code(v_code),
      recovery_failed_count = 0, recovery_window_started_at = null
  where id = 1;
  return jsonb_build_object('recovery_code', v_code);
end $$;

-- 失敗回数を残すため、失敗は例外ではなく戻り値で返す
create function public.claim_host(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  v_old uuid;
  s public.session_secrets;
  v_new_code text;
begin
  select host_id into v_old from public.session_state where id = 1 for update;
  select * into s from public.session_secrets where id = 1 for update;

  if s.recovery_window_started_at is null
     or s.recovery_window_started_at < now() - interval '1 hour' then
    s.recovery_failed_count := 0;
    s.recovery_window_started_at := now();
  end if;
  if s.recovery_failed_count >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  if private.hash_recovery_code(coalesce(p_code, '')) <> s.recovery_code_hash then
    update public.session_secrets
    set recovery_failed_count = s.recovery_failed_count + 1,
        recovery_window_started_at = s.recovery_window_started_at
    where id = 1;
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;
  if v_old = v_uid then
    return jsonb_build_object('ok', false, 'error', 'already_host');
  end if;
  if exists (select 1 from public.session_entries where user_id = v_uid) then
    return jsonb_build_object('ok', false, 'error', 'host_cannot_join');
  end if;

  update public.users set role = 'player' where id = v_old;
  update public.users set role = 'host' where id = v_uid;
  update public.quizzes set owner_id = v_uid where owner_id = v_old;
  update public.session_state set host_id = v_uid, version = version + 1 where id = 1;
  v_new_code := private.new_recovery_code();
  update public.session_secrets
  set recovery_code_hash = private.hash_recovery_code(v_new_code),
      recovery_failed_count = 0, recovery_window_started_at = null
  where id = 1;
  return jsonb_build_object('ok', true, 'recovery_code', v_new_code);
end $$;

create function public.reissue_recovery_code() returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text := private.new_recovery_code();
begin
  perform private.require_host();
  update public.session_secrets
  set recovery_code_hash = private.hash_recovery_code(v_code),
      recovery_failed_count = 0, recovery_window_started_at = null
  where id = 1;
  return v_code;
end $$;

create function public.get_host_links() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_host();
  return (select jsonb_build_object('join_token', join_token, 'screen_token', screen_token)
          from public.session_secrets where id = 1);
end $$;

-- 4. クイズの選択とセッションのリセット
create function private.copy_questions(p_quiz_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.questions where quiz_id = p_quiz_id) then
    perform private.fail('no_questions');
  end if;
  insert into public.periods (period_number)
  select distinct period_number from public.questions where quiz_id = p_quiz_id;

  insert into public.session_questions (period_id, order_in_period, body, choices,
                                        correct_answers, time_limit_seconds, is_final_of_period, kind)
  select p.id, q.order_in_period, q.body, q.choices,
         q.correct_answers, q.time_limit_seconds, q.is_final_of_period, q.kind
  from public.questions q
  join public.periods p on p.period_number = q.period_number
  where q.quiz_id = p_quiz_id;
end $$;

-- 開始前だけ、使用するクイズを選び直せる
create function public.set_session_quiz(p_quiz_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_host(); s public.session_state; v_title text;
begin
  select * into s from public.session_state where id = 1 for update;
  if s.status <> 'waiting' then perform private.fail('session_started'); end if;
  select title into v_title from public.quizzes where id = p_quiz_id and owner_id = v_uid;
  if not found then perform private.fail('quiz_not_found'); end if;
  delete from public.periods where true;
  perform private.copy_questions(p_quiz_id);
  update public.session_state set quiz_id = p_quiz_id, title = v_title, version = version + 1 where id = 1;
end $$;

-- エントリー・回答・進行状態を初期化する。ホスト・クイズ・公開端末の登録は維持し、
-- 古いQRコードを使えないよう参加用トークンを再発行する
create function public.reset_session() returns void
language plpgsql security definer set search_path = '' as $$
declare s public.session_state;
begin
  perform private.require_host();
  select * into s from public.session_state where id = 1 for update;
  delete from public.session_entries where true; -- 回答とピリオドごとの生存状態も連鎖して消える
  delete from public.periods where true;         -- 出題も連鎖して消える
  if s.quiz_id is not null then perform private.copy_questions(s.quiz_id); end if;
  update public.session_secrets set join_token = private.new_token() where id = 1;
  update public.session_state
  set status = 'waiting', current_period_id = null, current_question_id = null,
      finished_at = null, version = version + 1
  where id = 1;
end $$;

-- 5. 参加と公開端末
create function public.join_session(p_nickname text, p_token text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  v_name text := btrim(coalesce(p_nickname, ''));
  s public.session_state;
  e public.session_entries;
  v_constraint text;
begin
  -- 定員の判定を直列にするため、行をロックする
  select * into s from public.session_state where id = 1 for update;

  select * into e from public.session_entries where user_id = v_uid;
  if found then
    return jsonb_build_object('entry_id', e.id, 'nickname', e.nickname);
  end if;

  if s.status = 'game_finished' then perform private.fail('session_finished'); end if;
  if s.host_id = v_uid then perform private.fail('host_cannot_join'); end if;
  if not exists (select 1 from public.session_secrets where id = 1 and join_token = p_token) then
    perform private.fail('invalid_token');
  end if;
  if char_length(v_name) not between 1 and 20 then perform private.fail('invalid_nickname'); end if;
  if (select count(*) from public.session_entries) >= 100 then
    perform private.fail('session_full');
  end if;

  begin
    insert into public.session_entries (user_id, nickname) values (v_uid, v_name) returning * into e;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'session_entries_nickname_key' then perform private.fail('nickname_taken'); end if;
    raise;
  end;
  update public.users set nickname = v_name where id = v_uid;
  return jsonb_build_object('entry_id', e.id, 'nickname', e.nickname);
end $$;

create function public.register_screen(p_token text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_uid();
begin
  if not exists (select 1 from public.session_secrets where id = 1 and screen_token = p_token) then
    perform private.fail('invalid_token');
  end if;
  insert into public.session_viewers (user_id) values (v_uid) on conflict do nothing;
end $$;

-- 6. 出題・回答・正解発表
-- ホストを確認してロックし、版番号を確認する。版番号が違えば null を返す（連打・再送）
create function private.lock_session(p_expected_version int) returns public.session_state
language plpgsql security definer set search_path = '' as $$
declare r public.session_state;
begin
  perform private.require_host();
  select * into r from public.session_state where id = 1 for update;
  if r.version is distinct from p_expected_version then return null; end if;
  return r;
end $$;

-- 次に出題できるピリオド番号。なければ null
create function private.next_period_number(r public.session_state) returns int
language sql stable security definer set search_path = '' as $$
  select case
    when r.status in ('waiting', 'period_finished') then
      (select min(period_number) from public.periods where started_at is null)
    when r.status = 'result' then
      (select period_number from public.periods where id = r.current_period_id and ended_at is null)
  end
$$;

create function public.show_question(p_expected_version int, p_question_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions; p public.periods;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status not in ('waiting', 'result', 'period_finished') then perform private.fail('invalid_transition'); end if;
  select * into q from public.session_questions where id = p_question_id;
  if not found or q.presented_at is not null then perform private.fail('question_unavailable'); end if;
  select * into p from public.periods where id = q.period_id;
  if p.period_number is distinct from private.next_period_number(r) then
    perform private.fail('question_unavailable');
  end if;
  if not exists (select 1 from public.session_entries) then
    perform private.fail('no_participants');
  end if;

  if p.started_at is null then
    update public.periods set started_at = clock_timestamp() where id = p.id;
    insert into public.period_entries (period_id, entry_id)
    select p.id, id from public.session_entries;
  end if;
  update public.session_questions set presented_at = clock_timestamp() where id = q.id;
  update public.session_state
  set status = 'question_preview', current_period_id = p.id, current_question_id = q.id, version = version + 1
  where id = 1;
  return public.get_host_state();
end $$;

create function public.start_answering(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; v_now timestamptz;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'question_preview' then perform private.fail('invalid_transition'); end if;
  v_now := clock_timestamp();
  update public.session_questions
  set answering_started_at = v_now, deadline_at = v_now + make_interval(secs => time_limit_seconds)
  where id = r.current_question_id;
  update public.session_state set status = 'answering', version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create function public.close_answering(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; v_deadline timestamptz;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'answering' then perform private.fail('invalid_transition'); end if;
  select deadline_at into v_deadline from public.session_questions where id = r.current_question_id;
  if clock_timestamp() < v_deadline + make_interval(secs => r.grace_ms / 1000.0) then
    perform private.fail('too_early');
  end if;
  update public.session_state set status = 'showing_distribution', version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create function private.judge_question(p_question_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  q public.session_questions;
  v_correct uuid[]; -- 正解者の先着順
  v_champion uuid;
  v_ended boolean;
begin
  update public.session_questions set judged_at = clock_timestamp()
  where id = p_question_id and judged_at is null returning * into q;
  if not found then perform private.fail('invalid_transition'); end if;

  -- 4択は選択と正解の集合が、並べ替えは順番まで完全に一致した場合だけ正解とする
  update public.answers
  set is_correct = case when q.kind = 'order' then selected = q.correct_answers
    else selected @> q.correct_answers and selected <@ q.correct_answers end
  where question_id = q.id;

  select coalesce(array_agg(entry_id order by response_time_ms, received_at, id), '{}') into v_correct
  from public.answers where question_id = q.id and is_correct;

  update public.period_entries pe
  set eliminated_question_id = q.id,
      eliminated_reason = case when exists (
        select 1 from public.answers a where a.question_id = q.id and a.entry_id = pe.entry_id)
        then 'wrong'::public.elimination_reason else 'no_answer'::public.elimination_reason end
  where period_id = q.period_id and eliminated_reason is null and entry_id <> all (v_correct);

  if q.is_final_of_period then
    v_champion := v_correct[1];
    v_ended := true;
  else
    if cardinality(v_correct) >= 2 then
      update public.period_entries
      set eliminated_question_id = q.id, eliminated_reason = 'slowest'
      where period_id = q.period_id and entry_id = v_correct[cardinality(v_correct)];
    end if;
    -- 0名: チャンピオンなし。1名: その人。2名: 最遅の失格で1名になる。3名以上: 継続
    v_ended := cardinality(v_correct) <= 2;
    if v_ended then v_champion := v_correct[1]; end if;
  end if;

  if v_ended then
    update public.periods set ended_at = clock_timestamp(), champion_entry_id = v_champion
    where id = q.period_id;
  end if;
end $$;

create function public.reveal_result(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'showing_distribution' then perform private.fail('invalid_transition'); end if;
  perform private.judge_question(r.current_question_id);
  update public.session_state set status = 'result', version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create function public.finish_period(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'result' or not exists (
    select 1 from public.periods where id = r.current_period_id and ended_at is not null) then
    perform private.fail('invalid_transition');
  end if;
  update public.session_state set status = 'period_finished', version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create function public.finish_game(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'period_finished' or exists (select 1 from public.periods where ended_at is null) then
    perform private.fail('invalid_transition');
  end if;
  update public.session_secrets set join_token = private.new_token() where id = 1;
  update public.session_state set status = 'game_finished', finished_at = clock_timestamp(), version = version + 1
  where id = 1;
  return public.get_host_state();
end $$;

-- 進行の途中でも打ち切る。判定していない回答は、総合結果に含まれない
create function public.close_session() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_host();
  update public.session_state set status = 'game_finished', finished_at = clock_timestamp(), version = version + 1
  where id = 1 and status <> 'game_finished';
  if found then
    update public.session_secrets set join_token = private.new_token() where id = 1;
  end if;
end $$;

create function public.submit_answer(p_question_id uuid, p_selected jsonb, p_client_elapsed_ms bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_received timestamptz := clock_timestamp(); -- ロック待ちを含めないため最初に取る
  v_uid uuid := private.require_uid();
  r public.session_state;
  q public.session_questions;
  a public.answers;
  v_entry uuid;
  v_server_ms int;
  v_ms int;
  v_source public.timing_source;
begin
  -- 回答どうしは並行でき、締切処理とは順番に実行される
  select * into r from public.session_state where id = 1 for share;
  select id into v_entry from public.session_entries where user_id = v_uid;
  if not found then perform private.fail('not_member'); end if;

  -- 再送には、最初に登録した回答を返す
  select * into a from public.answers where question_id = p_question_id and entry_id = v_entry;
  if found then
    return jsonb_build_object('selected', a.selected, 'response_time_ms', a.response_time_ms);
  end if;

  select * into q from public.session_questions where id = p_question_id;
  if not found then perform private.fail('answer_closed'); end if;
  if r.status <> 'answering' or r.current_question_id <> q.id
     or v_received < q.answering_started_at
     or v_received > q.deadline_at + make_interval(secs => r.grace_ms / 1000.0) then
    perform private.fail('answer_closed');
  end if;
  if not exists (select 1 from public.period_entries
                 where period_id = q.period_id and entry_id = v_entry and eliminated_reason is null) then
    perform private.fail('not_alive');
  end if;
  if jsonb_typeof(p_selected) is distinct from 'array' then perform private.fail('invalid_answer'); end if;
  if jsonb_array_length(p_selected) not between 1 and jsonb_array_length(q.choices)
     or (q.kind = 'order' and jsonb_array_length(p_selected) <> jsonb_array_length(q.choices))
     or (select count(distinct s) <> count(*) from jsonb_array_elements(p_selected) s)
     or exists (select 1 from jsonb_array_elements(p_selected) s
                where not exists (select 1 from jsonb_array_elements(q.choices) c where c->'id' = s)) then
    perform private.fail('invalid_answer');
  end if;

  v_server_ms := floor(extract(epoch from v_received - q.answering_started_at) * 1000);
  if p_client_elapsed_ms between 0 and least(v_server_ms, q.time_limit_seconds * 1000) then
    v_ms := p_client_elapsed_ms; v_source := 'client';
  else
    v_ms := v_server_ms; v_source := 'server';
  end if;
  if v_ms > q.time_limit_seconds * 1000 then perform private.fail('answer_closed'); end if;

  insert into public.answers (question_id, entry_id, selected, client_elapsed_ms, server_elapsed_ms,
                              response_time_ms, timing_source, received_at)
  values (q.id, v_entry, p_selected,
          -- least / greatest はNULLを無視するため、欠落は別に扱う
          case when p_client_elapsed_ms is not null then
            greatest(least(p_client_elapsed_ms, 2147483647), -2147483648) end,
          v_server_ms, v_ms, v_source, v_received)
  on conflict (question_id, entry_id) do nothing returning * into a;
  if a.id is null then
    select * into a from public.answers where question_id = q.id and entry_id = v_entry;
  end if;
  return jsonb_build_object('selected', a.selected, 'response_time_ms', a.response_time_ms);
end $$;

-- 4択は選択肢ごとの人数、並べ替えは回答された順番ごとの人数（多い順）
create function private.distribution(p_question_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when q.kind = 'order' then coalesce((
    select jsonb_agg(jsonb_build_object('order', t.selected, 'count', t.n) order by t.n desc, t.selected::text)
    from (select a.selected, count(*) as n from public.answers a
          where a.question_id = q.id group by a.selected) t), '[]')
  else (
    select jsonb_agg(jsonb_build_object('choice_id', c.value->>'id', 'count',
      (select count(*) from public.answers a
       where a.question_id = q.id and a.selected @> jsonb_build_array(c.value->'id'))) order by c.ordinality)
    from jsonb_array_elements(q.choices) with ordinality c)
  end
  from public.session_questions q where q.id = p_question_id
$$;

-- 正解発表で公開する結果。champion のキーはピリオドが終了した場合だけ入る（null ならチャンピオンなし）
create function private.outcome(p_question_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'period_ended', p.ended_at is not null,
    'eliminated', coalesce((
      select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname, 'reason', pe.eliminated_reason)
                       order by pe.eliminated_reason, e.joined_at, e.id)
      from public.period_entries pe join public.session_entries e on e.id = pe.entry_id
      where pe.period_id = p.id and pe.eliminated_question_id = q.id), '[]'))
    || case when p.ended_at is null then '{}' else jsonb_build_object('champion', (
      select jsonb_build_object('entry_id', e.id, 'nickname', e.nickname)
      from public.session_entries e where e.id = p.champion_entry_id)) end
  from public.session_questions q join public.periods p on p.id = q.period_id
  where q.id = p_question_id
$$;

-- 正解が1問もない人は順位に含めない。rank = 1 の全員が総合優勝。
-- 打ち切った場合は、終わっていないピリオドをチャンピオン一覧に含めない
create function private.final_result() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'ranking', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.rank, t.nickname) from (
        select e.id as entry_id, e.nickname, count(*) as correct_count,
               sum(a.response_time_ms) as total_ms,
               rank() over (order by count(*) desc, sum(a.response_time_ms)) as rank
        from public.session_entries e join public.answers a on a.entry_id = e.id and a.is_correct
        group by e.id, e.nickname) t), '[]'),
    'period_champions', coalesce((
      select jsonb_agg(jsonb_build_object('period_number', p.period_number, 'nickname', e.nickname) order by p.period_number)
      from public.periods p left join public.session_entries e on e.id = p.champion_entry_id
      where p.ended_at is not null), '[]'))
$$;

-- 7. 状態の取得（参加者と公開端末には、公開してよい値だけを返す）
create function public.get_session_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  r public.session_state;
  e public.session_entries;
  q public.session_questions;
  a public.answers;
  v_viewer boolean;
  v_total int;
  v_question jsonb;
  v_result jsonb;
begin
  select * into e from public.session_entries where user_id = v_uid;
  v_viewer := exists (select 1 from public.session_viewers where user_id = v_uid);
  if e.id is null and not v_viewer then perform private.fail('not_member'); end if;
  select * into r from public.session_state where id = 1;
  select count(*) into v_total from public.session_entries;

  v_result := jsonb_build_object(
    'title', r.title, 'status', r.status, 'version', r.version,
    'server_now', clock_timestamp(), 'participant_count', v_total,
    'alive_count', case when r.current_period_id is null then v_total else
      (select count(*) from public.period_entries
       where period_id = r.current_period_id and eliminated_reason is null) end);
  if e.id is not null then
    v_result := v_result || jsonb_build_object('me', jsonb_build_object(
      'entry_id', e.id, 'nickname', e.nickname,
      'standing', case when r.current_period_id is null then 'alive' else coalesce(
        (select case when eliminated_reason is null then 'alive' else 'eliminated' end
         from public.period_entries where period_id = r.current_period_id and entry_id = e.id), 'spectator') end));
  end if;
  if v_viewer and r.status <> 'game_finished' then
    v_result := v_result || jsonb_build_object('join_token',
      (select join_token from public.session_secrets where id = 1));
  end if;
  if r.status = 'waiting' then return v_result; end if;
  if r.status = 'game_finished' then
    return v_result || jsonb_build_object('final', private.final_result());
  end if;

  select * into q from public.session_questions where id = r.current_question_id;
  v_question := jsonb_build_object(
    'id', q.id, 'body', q.body,
    'period_number', (select period_number from public.periods where id = q.period_id),
    'number', (select count(*) from public.session_questions
               where period_id = q.period_id and presented_at <= q.presented_at));
  if r.status <> 'question_preview' then
    v_question := v_question || jsonb_build_object(
      'kind', q.kind, 'choices', q.choices, 'time_limit_seconds', q.time_limit_seconds,
      'deadline_at', q.deadline_at, 'grace_ms', r.grace_ms);
    select * into a from public.answers where question_id = q.id and entry_id = e.id;
    if a.id is not null then
      v_question := v_question || jsonb_build_object('my_answer',
        jsonb_build_object('selected', a.selected, 'response_time_ms', a.response_time_ms));
    end if;
  end if;
  if r.status not in ('question_preview', 'answering') then
    v_question := v_question || jsonb_build_object(
      'distribution', private.distribution(q.id),
      'answer_count', (select count(*) from public.answers where question_id = q.id));
  end if;
  if r.status in ('result', 'period_finished') then
    v_question := v_question || jsonb_build_object(
      'correct_answers', q.correct_answers, 'is_final_of_period', q.is_final_of_period,
      'correct_count', (select count(*) from public.answers where question_id = q.id and is_correct));
    if e.id is not null then
      v_question := v_question || jsonb_build_object('my_correct', coalesce(a.is_correct, false));
    end if;
    v_result := v_result || jsonb_build_object('outcome', private.outcome(q.id));
  end if;
  return v_result || jsonb_build_object('question', v_question);
end $$;

create function public.get_host_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions; v_result jsonb;
begin
  perform private.require_host();
  select * into r from public.session_state where id = 1;
  v_result := jsonb_build_object(
    'title', r.title, 'quiz_id', r.quiz_id, 'status', r.status, 'version', r.version,
    'server_now', clock_timestamp(),
    'next_period_number', private.next_period_number(r),
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname,
        'standing', case when r.current_period_id is null or pe.entry_id is not null and pe.eliminated_reason is null then 'alive'
                         when pe.entry_id is null then 'spectator' else 'eliminated' end) order by e.joined_at, e.id)
      from public.session_entries e
      left join public.period_entries pe on pe.period_id = r.current_period_id and pe.entry_id = e.id), '[]'),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sq.id, 'period_number', p.period_number, 'order_in_period', sq.order_in_period,
        'body', sq.body, 'kind', sq.kind, 'choices', sq.choices, 'correct_answers', sq.correct_answers,
        'time_limit_seconds', sq.time_limit_seconds, 'is_final_of_period', sq.is_final_of_period,
        'presented', sq.presented_at is not null) order by p.period_number, sq.order_in_period)
      from public.session_questions sq join public.periods p on p.id = sq.period_id), '[]'));
  if r.status = 'game_finished' then
    v_result := v_result || jsonb_build_object('final', private.final_result());
  elsif r.status in ('result', 'period_finished') then
    v_result := v_result || jsonb_build_object('outcome', private.outcome(r.current_question_id));
  end if;
  if r.current_question_id is null then return v_result; end if;

  select * into q from public.session_questions where id = r.current_question_id;
  return v_result || jsonb_build_object('current', jsonb_build_object(
    'question_id', q.id, 'deadline_at', q.deadline_at, 'grace_ms', r.grace_ms,
    'alive_count', (select count(*) from public.period_entries
                    where period_id = q.period_id and eliminated_reason is null),
    'distribution', private.distribution(q.id),
    'answers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'entry_id', a.entry_id, 'nickname', e.nickname, 'selected', a.selected,
        'response_time_ms', a.response_time_ms, 'client_elapsed_ms', a.client_elapsed_ms,
        'server_elapsed_ms', a.server_elapsed_ms,
        'timing_source', a.timing_source, 'is_correct', a.is_correct,
        'timing_gap', a.timing_source = 'client' and a.server_elapsed_ms - a.client_elapsed_ms > 1500)
        order by a.response_time_ms, a.received_at, a.id)
      from public.answers a join public.session_entries e on e.id = a.entry_id
      where a.question_id = q.id), '[]')));
end $$;

-- 8. Realtime: 更新されたことだけを、固定の話題 session_state:1 に通知する
create function private.notify_session_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('version', new.version), 'changed', 'session_state:1', true);
  return null;
end $$;
create trigger session_changed after update of version on public.session_state
for each row execute function private.notify_session_changed();

create function private.can_receive_topic(p_topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or p_topic is distinct from 'session_state:1' then
    return false;
  end if;
  return exists (select 1 from public.session_state where id = 1 and host_id = v_uid)
      or exists (select 1 from public.session_entries where user_id = v_uid)
      or exists (select 1 from public.session_viewers where user_id = v_uid);
end $$;

create policy session_members_receive on realtime.messages for select to authenticated
  using (extension = 'broadcast' and private.can_receive_topic((select realtime.topic())));

-- 9. 実行権限
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
