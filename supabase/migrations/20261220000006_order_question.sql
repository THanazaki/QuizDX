-- 並べ替えクイズ（kind = 'order'）。各ピリオドの最後の問題にだけ設定できる。
-- correct_answers と selected は、全選択肢のIDを順番どおりに並べた配列になる

alter table public.questions add column kind text not null default 'choice' check (kind in ('choice', 'order'));
alter table public.room_questions add column kind text not null default 'choice' check (kind in ('choice', 'order'));

create or replace function public.save_quiz(p_quiz_id uuid, p_title text, p_questions jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  v_id uuid := p_quiz_id;
  q jsonb;
begin
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 100 then
    perform private.fail('invalid_title');
  end if;
  if jsonb_typeof(p_questions) is distinct from 'array' then
    perform private.fail('no_questions');
  end if;
  if jsonb_array_length(p_questions) not between 1 and 200 then
    perform private.fail('no_questions');
  end if;
  for q in select value from jsonb_array_elements(p_questions) loop
    perform private.validate_question(q->'choices', q->'correct_answers');
    if coalesce(q->>'kind', 'choice') not in ('choice', 'order')
       -- 並べ替えは、全選択肢の順番が正解になる
       or (q->>'kind' = 'order' and jsonb_array_length(q->'correct_answers') <> jsonb_array_length(q->'choices')) then
      perform private.fail('invalid_question');
    end if;
    if char_length(btrim(coalesce(q->>'body', ''))) not between 1 and 500
       or coalesce(q->>'time_limit_seconds', '') !~ '^[0-9]{1,3}$'
       or coalesce(q->>'period_number', '') !~ '^[1-9][0-9]{0,2}$' then
      perform private.fail('invalid_question');
    end if;
    if (q->>'time_limit_seconds')::int not between 1 and 300 then
      perform private.fail('invalid_question');
    end if;
  end loop;
  if (select max((e->>'period_number')::int) <> count(distinct (e->>'period_number')::int)
      from jsonb_array_elements(p_questions) e) then
    perform private.fail('invalid_periods');
  end if;

  if v_id is null then
    insert into public.quizzes (owner_id, title) values (v_uid, btrim(p_title)) returning id into v_id;
  else
    update public.quizzes set title = btrim(p_title) where id = v_id and owner_id = v_uid;
    if not found then perform private.fail('quiz_not_found'); end if;
    delete from public.questions where quiz_id = v_id;
  end if;

  insert into public.questions (quiz_id, period_number, order_in_period, body, choices,
                                correct_answers, time_limit_seconds, is_final_of_period, kind)
  select v_id, p, row_number() over (partition by p order by ord), btrim(e->>'body'),
         e->'choices', e->'correct_answers', (e->>'time_limit_seconds')::int,
         row_number() over (partition by p order by ord desc) = 1,
         coalesce(e->>'kind', 'choice')
  from (select value as e, ordinality as ord, (value->>'period_number')::int as p
        from jsonb_array_elements(p_questions) with ordinality) s;
  if exists (select 1 from public.questions
             where quiz_id = v_id and kind = 'order' and not is_final_of_period) then
    perform private.fail('order_not_last');
  end if;
  return v_id;
end $$;

create or replace function private.copy_questions(p_room_id uuid, p_quiz_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.questions where quiz_id = p_quiz_id) then
    perform private.fail('no_questions');
  end if;
  insert into public.periods (room_id, period_number)
  select distinct p_room_id, period_number from public.questions where quiz_id = p_quiz_id;

  insert into public.room_questions (room_id, period_id, order_in_period, body, choices,
                                     correct_answers, time_limit_seconds, is_final_of_period, kind)
  select p_room_id, p.id, q.order_in_period, q.body, q.choices,
         q.correct_answers, q.time_limit_seconds, q.is_final_of_period, q.kind
  from public.questions q
  join public.periods p on p.room_id = p_room_id and p.period_number = q.period_number
  where q.quiz_id = p_quiz_id;
end $$;

create or replace function private.judge_question(p_room_question_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  q public.room_questions;
  v_correct uuid[]; -- 正解者の先着順
  v_champion uuid;
  v_ended boolean;
begin
  update public.room_questions set judged_at = clock_timestamp()
  where id = p_room_question_id and judged_at is null returning * into q;
  if not found then perform private.fail('invalid_transition'); end if;

  -- 4択は選択と正解の集合が、並べ替えは順番まで完全に一致した場合だけ正解とする
  update public.answers
  set is_correct = case when q.kind = 'order' then selected = q.correct_answers
    else selected @> q.correct_answers and selected <@ q.correct_answers end
  where room_question_id = q.id;

  select coalesce(array_agg(entry_id order by response_time_ms, received_at, id), '{}') into v_correct
  from public.answers where room_question_id = q.id and is_correct;

  update public.period_entries pe
  set eliminated_question_id = q.id,
      eliminated_reason = case when exists (
        select 1 from public.answers a where a.room_question_id = q.id and a.entry_id = pe.entry_id)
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

create or replace function public.submit_answer(p_room_question_id uuid, p_selected jsonb, p_client_elapsed_ms bigint default null)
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

-- 4択は選択肢ごとの人数、並べ替えは回答された順番ごとの人数（多い順）
create or replace function private.distribution(p_room_question_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when q.kind = 'order' then coalesce((
    select jsonb_agg(jsonb_build_object('order', t.selected, 'count', t.n) order by t.n desc, t.selected::text)
    from (select a.selected, count(*) as n from public.answers a
          where a.room_question_id = q.id group by a.selected) t), '[]')
  else (
    select jsonb_agg(jsonb_build_object('choice_id', c.value->>'id', 'count',
      (select count(*) from public.answers a
       where a.room_question_id = q.id and a.selected @> jsonb_build_array(c.value->'id'))) order by c.ordinality)
    from jsonb_array_elements(q.choices) with ordinality c)
  end
  from public.room_questions q where q.id = p_room_question_id
$$;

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
  if r.status = 'waiting' then return v_result; end if;
  if r.status = 'game_finished' then
    return v_result || jsonb_build_object('final', private.final_result(r.id));
  end if;

  select * into q from public.room_questions where id = r.current_room_question_id;
  v_question := jsonb_build_object(
    'id', q.id, 'body', q.body,
    'period_number', (select period_number from public.periods where id = q.period_id),
    'number', (select count(*) from public.room_questions
               where period_id = q.period_id and presented_at <= q.presented_at));
  if r.status <> 'question_preview' then
    v_question := v_question || jsonb_build_object(
      'kind', q.kind, 'choices', q.choices, 'time_limit_seconds', q.time_limit_seconds,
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
  if r.status in ('result', 'period_finished') then
    v_result := v_result || jsonb_build_object('outcome', private.outcome(q.id));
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
      select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname,
        'standing', case when r.current_period_id is null or pe.entry_id is not null and pe.eliminated_reason is null then 'alive'
                         when pe.entry_id is null then 'spectator' else 'eliminated' end) order by e.joined_at, e.id)
      from public.room_entries e
      left join public.period_entries pe on pe.period_id = r.current_period_id and pe.entry_id = e.id
      where e.room_id = r.id), '[]'),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', rq.id, 'period_number', p.period_number, 'order_in_period', rq.order_in_period,
        'body', rq.body, 'kind', rq.kind, 'choices', rq.choices, 'correct_answers', rq.correct_answers,
        'time_limit_seconds', rq.time_limit_seconds, 'is_final_of_period', rq.is_final_of_period,
        'presented', rq.presented_at is not null) order by p.period_number, rq.order_in_period)
      from public.room_questions rq join public.periods p on p.id = rq.period_id
      where rq.room_id = r.id), '[]'));
  if r.status = 'game_finished' then
    v_result := v_result || jsonb_build_object('final', private.final_result(r.id));
  elsif r.status in ('result', 'period_finished') then
    v_result := v_result || jsonb_build_object('outcome', private.outcome(r.current_room_question_id));
  end if;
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
