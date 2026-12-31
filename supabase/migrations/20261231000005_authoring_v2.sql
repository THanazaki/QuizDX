-- 問題作成ルールの変更: 選択肢・問題文のメディア、正解の後決め、最終問題の公開時期、総合成績の段階表示
alter table public.questions add column media jsonb;
alter table public.session_questions add column media jsonb;
alter table public.session_questions add column correct_unset boolean not null default false;
alter table public.session_state add column final_cursor int not null default 0;

-- メディアは {kind:'image'|'video', path:'<uid>/<uuid>.<ext>'}。null か、この形のオブジェクトだけを許す
create function private.valid_media(m jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select m is null or jsonb_typeof(m) = 'null' or (
    jsonb_typeof(m) = 'object'
    and m->>'kind' in ('image', 'video')
    and coalesce(m->>'path', '') ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{2,4}$')
$$;

-- 選択肢は2〜6件。文字か画像・映像のどちらかは必須。正解は空（司会者が後で決める）か、選択肢の部分集合
create or replace function private.validate_question(p_choices jsonb, p_correct jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_choices) is distinct from 'array'
     or jsonb_typeof(p_correct) is distinct from 'array' then
    perform private.fail('invalid_question');
  end if;
  if jsonb_array_length(p_choices) not between 2 and 6
     or exists (select 1 from jsonb_array_elements(p_choices) c
                where jsonb_typeof(c->'id') is distinct from 'string'
                   or jsonb_typeof(c->'text') is distinct from 'string'
                   or char_length(c->>'text') > 100
                   or not private.valid_media(c->'media')
                   or (char_length(btrim(c->>'text')) = 0
                       and (c->'media' is null or jsonb_typeof(c->'media') = 'null')))
     or (select count(distinct c->>'id') <> count(*) from jsonb_array_elements(p_choices) c)
     or (select count(distinct a) <> count(*) from jsonb_array_elements(p_correct) a)
     or exists (select 1 from jsonb_array_elements(p_correct) a
                where not exists (select 1 from jsonb_array_elements(p_choices) c
                                  where c->'id' = a)) then
    perform private.fail('invalid_question');
  end if;
end $$;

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
       or (q->>'kind' = 'order' and jsonb_array_length(q->'correct_answers') <> jsonb_array_length(q->'choices'))
       or not private.valid_media(q->'media') then
      perform private.fail('invalid_question');
    end if;
    if char_length(btrim(coalesce(q->>'body', ''))) > 500
       or (char_length(btrim(coalesce(q->>'body', ''))) = 0
           and (q->'media' is null or jsonb_typeof(q->'media') = 'null'))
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
                                correct_answers, time_limit_seconds, is_final_of_period, kind, media)
  select v_id, p, row_number() over (partition by p order by ord), btrim(e->>'body'),
         e->'choices', e->'correct_answers', (e->>'time_limit_seconds')::int,
         row_number() over (partition by p order by ord desc) = 1,
         coalesce(e->>'kind', 'choice'), nullif(e->'media', 'null'::jsonb)
  from (select value as e, ordinality as ord, (value->>'period_number')::int as p
        from jsonb_array_elements(p_questions) with ordinality) s;
  if exists (select 1 from public.questions
             where quiz_id = v_id and kind = 'order' and not is_final_of_period) then
    perform private.fail('order_not_last');
  end if;
  return v_id;
end $$;

alter table public.questions drop constraint questions_body_check;
alter table public.questions add check (char_length(body) <= 500);

create or replace function private.copy_questions(p_quiz_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.questions where quiz_id = p_quiz_id) then
    perform private.fail('no_questions');
  end if;
  insert into public.periods (period_number)
  select distinct period_number from public.questions where quiz_id = p_quiz_id;

  insert into public.session_questions (period_id, order_in_period, body, choices,
                                        correct_answers, time_limit_seconds, is_final_of_period, kind, media, correct_unset)
  select p.id, q.order_in_period, q.body, q.choices,
         q.correct_answers, q.time_limit_seconds, q.is_final_of_period, q.kind, q.media,
         q.kind = 'choice' and jsonb_array_length(q.correct_answers) = 0
  from public.questions q
  join public.periods p on p.period_number = q.period_number
  where q.quiz_id = p_quiz_id;
end $$;

alter table public.session_questions drop constraint if exists session_questions_body_check;

create function public.set_correct_answers(p_expected_version int, p_ids jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status not in ('answer_closed', 'showing_distribution') then perform private.fail('invalid_transition'); end if;
  select * into q from public.session_questions where id = r.current_question_id;
  if not q.correct_unset then perform private.fail('invalid_transition'); end if;
  if jsonb_typeof(p_ids) is distinct from 'array' or jsonb_array_length(p_ids) < 1
     or (select count(distinct a) <> count(*) from jsonb_array_elements(p_ids) a)
     or exists (select 1 from jsonb_array_elements(p_ids) a
                where not exists (select 1 from jsonb_array_elements(q.choices) c where c->'id' = a)) then
    perform private.fail('invalid_question');
  end if;
  update public.session_questions set correct_answers = p_ids where id = q.id;
  update public.session_state set version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create or replace function public.reveal_result(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; v_correct int; v_final boolean;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'showing_distribution' then perform private.fail('invalid_transition'); end if;
  if exists (select 1 from public.session_questions where id = r.current_question_id
             and correct_unset and jsonb_array_length(correct_answers) = 0) then
    perform private.fail('correct_not_set');
  end if;
  perform private.judge_question(r.current_question_id);
  select count(*) filter (where is_correct) into v_correct from public.answers where question_id = r.current_question_id;
  select is_final_of_period into v_final from public.session_questions where id = r.current_question_id;
  -- 最終問題は最速の人、それ以外は最遅の人を、司会者が発表するまで伏せる
  update public.session_state
  set status = 'result', ranking_pending = case when v_final then v_correct >= 1 else v_correct >= 2 end,
      version = version + 1
  where id = 1;
  return public.get_host_state();
end $$;

drop function private.final_result();
create function private.final_result(p_hide boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cursor int; v_total int; v_top int; v_ranking jsonb;
begin
  select final_cursor into v_cursor from public.session_state where id = 1;
  with t as (
    select e.id as entry_id, e.nickname, count(*) as correct_count, sum(a.response_time_ms) as total_ms,
           rank() over (order by count(*) desc, sum(a.response_time_ms)) as rank,
           row_number() over (order by count(*) desc, sum(a.response_time_ms), e.nickname, e.id) as position
    from public.session_entries e join public.answers a on a.entry_id = e.id and a.is_correct
    group by e.id, e.nickname)
  select count(*) into v_total from t;
  v_top := least(v_total, 10);
  with t as (
    select e.id as entry_id, e.nickname, count(*) as correct_count, sum(a.response_time_ms) as total_ms,
           rank() over (order by count(*) desc, sum(a.response_time_ms)) as rank,
           row_number() over (order by count(*) desc, sum(a.response_time_ms), e.nickname, e.id) as position
    from public.session_entries e join public.answers a on a.entry_id = e.id and a.is_correct
    group by e.id, e.nickname)
  select coalesce(jsonb_agg(to_jsonb(t) order by t.position)
           filter (where not p_hide or t.position > 10 or t.position > v_top - v_cursor), '[]')
  into v_ranking from t;
  return jsonb_build_object(
    'ranking', v_ranking, 'total', v_total, 'top_count', v_top, 'revealed', least(v_cursor, v_top),
    'period_champions', coalesce((
      select jsonb_agg(jsonb_build_object('period_number', p.period_number, 'nickname', e.nickname) order by p.period_number)
      from public.periods p left join public.session_entries e on e.id = p.champion_entry_id
      where p.ended_at is not null), '[]'));
end $$;

create function public.reveal_final_next(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; v_top int;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  v_top := least(10, (select count(distinct e.id) from public.session_entries e
                      join public.answers a on a.entry_id = e.id and a.is_correct));
  if r.status <> 'game_finished' or r.final_cursor >= v_top then perform private.fail('invalid_transition'); end if;
  update public.session_state set final_cursor = final_cursor + 1, version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create or replace function public.reset_session() returns void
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
  set status = 'waiting', ranking_pending = false, ranking_started = false, final_cursor = 0, current_period_id = null, current_question_id = null,
      finished_at = null, version = version + 1
  where id = 1;
end $$;

create or replace function public.get_session_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  r public.session_state;
  e public.session_entries;
  q public.session_questions;
  a public.answers;
  v_viewer boolean;
  v_total int;
  v_hide boolean;
  v_question jsonb;
  v_result jsonb;
begin
  select * into e from public.session_entries where user_id = v_uid;
  v_viewer := exists (select 1 from public.session_viewers where user_id = v_uid);
  if e.id is null and not v_viewer then perform private.fail('not_member'); end if;
  select * into r from public.session_state where id = 1;
  select count(*) into v_total from public.session_entries;
  v_hide := r.status = 'result' and r.ranking_pending;

  v_result := jsonb_build_object(
    'title', r.title, 'status', r.status, 'version', r.version,
    'server_now', clock_timestamp(), 'participant_count', v_total,
    'alive_count', case when r.current_period_id is null then v_total else
      (select count(*) from public.period_entries
       where period_id = r.current_period_id
         and (eliminated_reason is null
              or (v_hide and eliminated_question_id = r.current_question_id
                  and (not r.ranking_started or eliminated_reason = 'slowest')))) end);
  if e.id is not null then
    v_result := v_result || jsonb_build_object('me', jsonb_build_object(
      'entry_id', e.id, 'nickname', e.nickname,
      'standing', case when r.current_period_id is null then 'alive' else coalesce(
        (select case when eliminated_reason is null
                      or (v_hide and eliminated_question_id = r.current_question_id
                         and (not r.ranking_started or eliminated_reason = 'slowest'))
                     then 'alive' else 'eliminated' end
         from public.period_entries where period_id = r.current_period_id and entry_id = e.id), 'spectator') end));
  end if;
  if v_viewer and r.status <> 'game_finished' then
    v_result := v_result || jsonb_build_object('join_token',
      (select join_token from public.session_secrets where id = 1));
  end if;
  if r.status = 'waiting' then return v_result; end if;
  if r.status = 'game_finished' then
    return v_result || jsonb_build_object('final', private.final_result(true));
  end if;

  select * into q from public.session_questions where id = r.current_question_id;
  v_question := jsonb_build_object(
    'id', q.id, 'body', q.body, 'media', q.media, 'time_limit_seconds', q.time_limit_seconds,
    'period_number', (select period_number from public.periods where id = q.period_id),
    'number', (select count(*) from public.session_questions
               where period_id = q.period_id and presented_at <= q.presented_at));
  if r.status <> 'question_preview' then
    v_question := v_question || jsonb_build_object(
      'kind', q.kind, 'choices', q.choices,
      'deadline_at', q.deadline_at, 'grace_ms', r.grace_ms);
    select * into a from public.answers where question_id = q.id and entry_id = e.id;
    if a.id is not null then
      v_question := v_question || jsonb_build_object('my_answer',
        jsonb_build_object('selected', a.selected, 'response_time_ms', a.response_time_ms));
    end if;
  end if;
  -- 回答した人数は、回答受付中から公開端末に出す。選択肢ごとの分布は司会者が表示してから
  if r.status <> 'question_preview' then
    v_question := v_question || jsonb_build_object(
      'answer_count', (select count(*) from public.answers where question_id = q.id));
  end if;
  if r.status not in ('question_preview', 'answering', 'answer_closed') then
    v_question := v_question || jsonb_build_object('distribution', private.distribution(q.id));
  end if;
  -- 最終問題かどうかは、回答の締切後から公開する（端末側で、タイマーが0になって2秒後に表示する）
  if r.status not in ('question_preview', 'answering') then
    v_question := v_question || jsonb_build_object('is_final_of_period', q.is_final_of_period);
  end if;
  if r.status in ('result', 'period_finished') then
    v_question := v_question || jsonb_build_object(
      'correct_answers', q.correct_answers,
      'correct_count', (select count(*) from public.answers where question_id = q.id and is_correct));
    if e.id is not null then
      v_question := v_question || jsonb_build_object('my_correct', coalesce(a.is_correct, false));
    end if;
    v_result := v_result || jsonb_build_object('outcome', private.outcome(q.id, v_hide, r.ranking_started));
    if (not v_hide or r.ranking_started) and private.ranking(q.id, v_hide) is not null then
      v_result := v_result || jsonb_build_object('ranking', private.ranking(q.id, v_hide));
    end if;
  end if;
  return v_result || jsonb_build_object('question', v_question);
end $$;

create or replace function public.get_host_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions; v_result jsonb;
begin
  perform private.require_host();
  select * into r from public.session_state where id = 1;
  v_result := jsonb_build_object(
    'title', r.title, 'quiz_id', r.quiz_id,
    'ranking_pending', r.ranking_pending,
    'ranking_started', r.ranking_started,
    'final_cursor', r.final_cursor,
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
        'body', sq.body, 'media', sq.media, 'correct_unset', sq.correct_unset, 'kind', sq.kind, 'choices', sq.choices, 'correct_answers', sq.correct_answers,
        'time_limit_seconds', sq.time_limit_seconds, 'is_final_of_period', sq.is_final_of_period,
        'presented', sq.presented_at is not null) order by p.period_number, sq.order_in_period)
      from public.session_questions sq join public.periods p on p.id = sq.period_id), '[]'));
  if r.status = 'game_finished' then
    v_result := v_result || jsonb_build_object('final', private.final_result(false));
  elsif r.status in ('result', 'period_finished') then
    v_result := v_result || jsonb_build_object('outcome', private.outcome(r.current_question_id, false, true));
    if private.ranking(r.current_question_id, false) is not null then
      v_result := v_result || jsonb_build_object('ranking', private.ranking(r.current_question_id, false));
    end if;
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
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
