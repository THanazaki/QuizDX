-- 出題・回答・正解発表のRPC（設計: docs/design/02-game-flow.md）

-- ルームをロックし、司会者と版番号を確認する。版番号が違えば null を返す（連打・再送）
create function private.lock_room(p_room_id uuid, p_expected_version int) returns public.rooms
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_uid(); r public.rooms;
begin
  select * into r from public.rooms where id = p_room_id for update;
  if not found or r.host_id <> v_uid then perform private.fail('not_host'); end if;
  if r.version is distinct from p_expected_version then return null; end if;
  return r;
end $$;

-- 次に出題できるピリオド番号。なければ null
create function private.next_period_number(r public.rooms) returns int
language sql stable security definer set search_path = '' as $$
  select case
    when r.status in ('waiting', 'period_finished') then
      (select min(period_number) from public.periods where room_id = r.id and started_at is null)
    when r.status = 'result' then
      (select period_number from public.periods where id = r.current_period_id and ended_at is null)
  end
$$;

create function public.show_question(p_room_id uuid, p_expected_version int, p_room_question_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rooms; q public.room_questions; p public.periods;
begin
  r := private.lock_room(p_room_id, p_expected_version);
  if r.id is null then return public.get_host_state(p_room_id); end if;
  if r.status not in ('waiting', 'result', 'period_finished') then perform private.fail('invalid_transition'); end if;
  select * into q from public.room_questions where id = p_room_question_id and room_id = p_room_id;
  if not found or q.presented_at is not null then perform private.fail('question_unavailable'); end if;
  select * into p from public.periods where id = q.period_id;
  if p.period_number is distinct from private.next_period_number(r) then
    perform private.fail('question_unavailable');
  end if;
  if not exists (select 1 from public.room_entries where room_id = p_room_id) then
    perform private.fail('no_participants');
  end if;

  if p.started_at is null then
    update public.periods set started_at = clock_timestamp() where id = p.id;
    insert into public.period_entries (period_id, entry_id)
    select p.id, id from public.room_entries where room_id = p_room_id;
  end if;
  update public.room_questions set presented_at = clock_timestamp() where id = q.id;
  update public.rooms
  set status = 'question_preview', current_period_id = p.id, current_room_question_id = q.id, version = version + 1
  where id = p_room_id;
  return public.get_host_state(p_room_id);
end $$;

create function public.start_answering(p_room_id uuid, p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rooms; v_now timestamptz;
begin
  r := private.lock_room(p_room_id, p_expected_version);
  if r.id is null then return public.get_host_state(p_room_id); end if;
  if r.status <> 'question_preview' then perform private.fail('invalid_transition'); end if;
  v_now := clock_timestamp();
  update public.room_questions
  set answering_started_at = v_now, deadline_at = v_now + make_interval(secs => time_limit_seconds)
  where id = r.current_room_question_id;
  update public.rooms set status = 'answering', version = version + 1 where id = p_room_id;
  return public.get_host_state(p_room_id);
end $$;

create function public.close_answering(p_room_id uuid, p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rooms; v_deadline timestamptz;
begin
  r := private.lock_room(p_room_id, p_expected_version);
  if r.id is null then return public.get_host_state(p_room_id); end if;
  if r.status <> 'answering' then perform private.fail('invalid_transition'); end if;
  select deadline_at into v_deadline from public.room_questions where id = r.current_room_question_id;
  if clock_timestamp() < v_deadline + make_interval(secs => r.grace_ms / 1000.0) then
    perform private.fail('too_early');
  end if;
  update public.rooms set status = 'showing_distribution', version = version + 1 where id = p_room_id;
  return public.get_host_state(p_room_id);
end $$;

-- 判定。段階3で失格とチャンピオンの処理を加える
create function private.judge_question(p_room_question_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare q public.room_questions;
begin
  update public.room_questions set judged_at = clock_timestamp()
  where id = p_room_question_id and judged_at is null returning * into q;
  if not found then perform private.fail('invalid_transition'); end if;
  -- 選択の集合と正解の集合が完全に一致した場合だけ正解とする
  update public.answers
  set is_correct = selected @> q.correct_answers and selected <@ q.correct_answers
  where room_question_id = q.id;
  if q.is_final_of_period then
    update public.periods set ended_at = clock_timestamp() where id = q.period_id;
  end if;
end $$;

create function public.reveal_result(p_room_id uuid, p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  r := private.lock_room(p_room_id, p_expected_version);
  if r.id is null then return public.get_host_state(p_room_id); end if;
  if r.status <> 'showing_distribution' then perform private.fail('invalid_transition'); end if;
  perform private.judge_question(r.current_room_question_id);
  update public.rooms set status = 'result', version = version + 1 where id = p_room_id;
  return public.get_host_state(p_room_id);
end $$;

create function public.finish_period(p_room_id uuid, p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  r := private.lock_room(p_room_id, p_expected_version);
  if r.id is null then return public.get_host_state(p_room_id); end if;
  if r.status <> 'result' or not exists (
    select 1 from public.periods where id = r.current_period_id and ended_at is not null) then
    perform private.fail('invalid_transition');
  end if;
  update public.rooms set status = 'period_finished', version = version + 1 where id = p_room_id;
  return public.get_host_state(p_room_id);
end $$;

create function public.finish_game(p_room_id uuid, p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  r := private.lock_room(p_room_id, p_expected_version);
  if r.id is null then return public.get_host_state(p_room_id); end if;
  if r.status <> 'period_finished' or exists (
    select 1 from public.periods where room_id = p_room_id and ended_at is null) then
    perform private.fail('invalid_transition');
  end if;
  update public.room_secrets set join_token = private.new_token() where room_id = p_room_id;
  update public.rooms set status = 'game_finished', finished_at = clock_timestamp(), version = version + 1
  where id = p_room_id;
  return public.get_host_state(p_room_id);
end $$;

create function public.submit_answer(p_room_question_id uuid, p_selected jsonb, p_client_elapsed_ms bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_received timestamptz := clock_timestamp(); -- ロック待ちを含めないため最初に取る
  v_uid uuid := private.require_uid();
  r public.rooms;
  q public.room_questions;
  a public.answers;
  v_entry uuid;
  v_server_ms int;
  v_ms int;
  v_source public.timing_source;
begin
  -- 回答どうしは並行でき、締切処理とは順番に実行される
  select rm.* into r from public.rooms rm
  where rm.id = (select room_id from public.room_questions where id = p_room_question_id) for share;
  if not found then perform private.fail('not_member'); end if;
  select id into v_entry from public.room_entries where room_id = r.id and user_id = v_uid;
  if not found then perform private.fail('not_member'); end if;

  -- 再送には、最初に登録した回答を返す
  select * into a from public.answers where room_question_id = p_room_question_id and entry_id = v_entry;
  if found then
    return jsonb_build_object('selected', a.selected, 'response_time_ms', a.response_time_ms);
  end if;

  select * into q from public.room_questions where id = p_room_question_id;
  if r.status <> 'answering' or r.current_room_question_id <> q.id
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

  insert into public.answers (room_question_id, entry_id, selected, client_elapsed_ms, server_elapsed_ms,
                              response_time_ms, timing_source, received_at)
  values (q.id, v_entry, p_selected,
          -- least / greatest はNULLを無視するため、欠落は別に扱う
          case when p_client_elapsed_ms is not null then
            greatest(least(p_client_elapsed_ms, 2147483647), -2147483648) end,
          v_server_ms, v_ms, v_source, v_received)
  on conflict (room_question_id, entry_id) do nothing returning * into a;
  if a.id is null then
    select * into a from public.answers where room_question_id = q.id and entry_id = v_entry;
  end if;
  return jsonb_build_object('selected', a.selected, 'response_time_ms', a.response_time_ms);
end $$;

create function private.distribution(p_room_question_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_agg(jsonb_build_object('choice_id', c.value->>'id', 'count',
    (select count(*) from public.answers a
     where a.room_question_id = q.id and a.selected @> jsonb_build_array(c.value->'id'))) order by c.ordinality)
  from public.room_questions q, jsonb_array_elements(q.choices) with ordinality c
  where q.id = p_room_question_id
$$;

-- 段階ごとに公開してよい値だけを加える。公開前の値はキー自体を返さない
create or replace function public.get_room_state(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  r public.rooms;
  e public.room_entries;
  q public.room_questions;
  a public.answers;
  v_viewer boolean;
  v_total int;
  v_question jsonb;
  v_result jsonb;
begin
  select * into e from public.room_entries where room_id = p_room_id and user_id = v_uid;
  v_viewer := exists (select 1 from public.room_viewers where room_id = p_room_id and user_id = v_uid);
  if e.id is null and not v_viewer then perform private.fail('not_member'); end if;
  select * into r from public.rooms where id = p_room_id;
  select count(*) into v_total from public.room_entries where room_id = p_room_id;

  v_result := jsonb_build_object(
    'room_id', r.id, 'title', r.title, 'status', r.status, 'version', r.version,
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
      (select join_token from public.room_secrets where room_id = p_room_id));
  end if;
  if r.status in ('waiting', 'game_finished') then return v_result; end if;

  select * into q from public.room_questions where id = r.current_room_question_id;
  v_question := jsonb_build_object(
    'id', q.id, 'body', q.body,
    'period_number', (select period_number from public.periods where id = q.period_id),
    'number', (select count(*) from public.room_questions
               where period_id = q.period_id and presented_at <= q.presented_at));
  if r.status <> 'question_preview' then
    v_question := v_question || jsonb_build_object(
      'choices', q.choices, 'time_limit_seconds', q.time_limit_seconds,
      'deadline_at', q.deadline_at, 'grace_ms', r.grace_ms);
    select * into a from public.answers where room_question_id = q.id and entry_id = e.id;
    if a.id is not null then
      v_question := v_question || jsonb_build_object('my_answer',
        jsonb_build_object('selected', a.selected, 'response_time_ms', a.response_time_ms));
    end if;
  end if;
  if r.status not in ('question_preview', 'answering') then
    v_question := v_question || jsonb_build_object(
      'distribution', private.distribution(q.id),
      'answer_count', (select count(*) from public.answers where room_question_id = q.id));
  end if;
  if r.status in ('result', 'period_finished') then
    v_question := v_question || jsonb_build_object(
      'correct_answers', q.correct_answers, 'is_final_of_period', q.is_final_of_period,
      'correct_count', (select count(*) from public.answers where room_question_id = q.id and is_correct));
    if e.id is not null then
      v_question := v_question || jsonb_build_object('my_correct', coalesce(a.is_correct, false));
    end if;
  end if;
  return v_result || jsonb_build_object('question', v_question);
end $$;

create or replace function public.get_host_state(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.rooms; q public.room_questions; v_result jsonb;
begin
  perform private.require_host(p_room_id);
  select * into r from public.rooms where id = p_room_id;
  v_result := jsonb_build_object(
    'room_id', r.id, 'title', r.title, 'status', r.status, 'version', r.version,
    'is_public', r.is_public, 'server_now', clock_timestamp(),
    'next_period_number', private.next_period_number(r),
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname) order by e.joined_at, e.id)
      from public.room_entries e where e.room_id = r.id), '[]'),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', rq.id, 'period_number', p.period_number, 'order_in_period', rq.order_in_period,
        'body', rq.body, 'choices', rq.choices, 'correct_answers', rq.correct_answers,
        'time_limit_seconds', rq.time_limit_seconds, 'is_final_of_period', rq.is_final_of_period,
        'presented', rq.presented_at is not null) order by p.period_number, rq.order_in_period)
      from public.room_questions rq join public.periods p on p.id = rq.period_id
      where rq.room_id = r.id), '[]'));
  if r.current_room_question_id is null then return v_result; end if;

  select * into q from public.room_questions where id = r.current_room_question_id;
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
      from public.answers a join public.room_entries e on e.id = a.entry_id
      where a.room_question_id = q.id), '[]')));
end $$;

revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
