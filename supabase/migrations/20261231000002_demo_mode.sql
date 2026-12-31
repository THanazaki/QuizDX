-- デモモード: 司会者の操作で、100人の架空の参加者と、ばらけた回答を作る
alter table public.session_entries add column is_demo boolean not null default false;

-- 開始前に、参加者が100人になるまで架空の参加者を加える
create function public.demo_fill_session() returns void
language plpgsql security definer set search_path = '' as $$
declare s public.session_state; v_n int;
begin
  perform private.require_host();
  select * into s from public.session_state where id = 1 for update;
  if s.status <> 'waiting' then perform private.fail('session_started'); end if;
  select count(*) into v_n from public.session_entries;
  insert into public.session_entries (user_id, nickname, is_demo)
  select null, 'デモ' || lpad(g::text, 3, '0'), true
  from generate_series(1, 100) g
  where not exists (select 1 from public.session_entries where lower(nickname) = 'デモ' || lpad(g::text, 3, '0'))
  order by g limit greatest(100 - v_n, 0);
  update public.session_state set version = version + 1 where id = 1;
end $$;

-- 回答受付中、生存している架空の参加者の回答を作る。約85%が正解で、約8%は無回答。再実行しても二重登録しない
create function public.demo_answer() returns int
language plpgsql security definer set search_path = '' as $$
declare
  r public.session_state; q public.session_questions;
  e record; v_limit_ms int; v_ms int; v_sel jsonb; v_n int := 0;
begin
  perform private.require_host();
  select * into r from public.session_state where id = 1 for share;
  if r.status <> 'answering' then return 0; end if;
  select * into q from public.session_questions where id = r.current_question_id;
  v_limit_ms := q.time_limit_seconds * 1000;
  for e in
    select se.id from public.session_entries se
    join public.period_entries pe on pe.entry_id = se.id and pe.period_id = q.period_id and pe.eliminated_reason is null
    where se.is_demo
      and not exists (select 1 from public.answers a where a.question_id = q.id and a.entry_id = se.id)
  loop
    if abs(hashtext(e.id::text || q.id::text)) % 100 < 8 then continue; end if; -- 無回答は決まった人にして、再実行しても結果を変えない
    if random() < 0.85 then
      v_sel := q.correct_answers;
    elsif q.kind = 'order' then
      v_sel := (select jsonb_agg(c->'id' order by random()) from jsonb_array_elements(q.choices) c);
    else
      v_sel := (select jsonb_build_array(c->'id') from jsonb_array_elements(q.choices) c
                where not q.correct_answers @> jsonb_build_array(c->'id') order by random() limit 1);
    end if;
    v_sel := coalesce(v_sel, q.correct_answers);
    v_ms := 700 + floor(random() * greatest(v_limit_ms * 0.85 - 700, 1))::int;
    insert into public.answers (question_id, entry_id, selected, client_elapsed_ms, server_elapsed_ms,
                                response_time_ms, timing_source, received_at)
    values (q.id, e.id, v_sel, v_ms, v_ms, v_ms, 'client', q.answering_started_at + make_interval(secs => v_ms / 1000.0))
    on conflict (question_id, entry_id) do nothing;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function public.get_host_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions; v_result jsonb;
begin
  perform private.require_host();
  select * into r from public.session_state where id = 1;
  v_result := jsonb_build_object(
    'title', r.title, 'quiz_id', r.quiz_id,
    'demo_count', (select count(*) from public.session_entries where is_demo), 'status', r.status, 'version', r.version,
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

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
