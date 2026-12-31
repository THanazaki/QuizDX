-- 並べ替え（ボーナス）の補足情報は、選択肢ごとに登録する（choices[].note）。
-- 出題中は端末へ送らず、その選択肢の正解の位置を公開したときに送る。
create function private.public_choices(p_choices jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(c - 'note' order by ord), '[]') from jsonb_array_elements(p_choices) with ordinality t(c, ord)
$$;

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
                   or (c ? 'note' and (jsonb_typeof(c->'note') is distinct from 'string' or char_length(c->>'note') > 200))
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
       or not private.valid_media(q->'media')
       or (coalesce((q->>'multiple')::boolean, false) and coalesce(q->>'kind', 'choice') <> 'choice')
       or (jsonb_array_length(q->'correct_answers') > 1 and not coalesce((q->>'multiple')::boolean, false)
           and coalesce(q->>'kind', 'choice') = 'choice') then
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
                                correct_answers, time_limit_seconds, is_final_of_period, kind, media, multiple)
  select v_id, p, row_number() over (partition by p order by ord), btrim(e->>'body'),
         e->'choices', e->'correct_answers', (e->>'time_limit_seconds')::int,
         -- ボーナスの並べ替えは最終問題にならない。最終問題は、その手前の4択系の最後の問題
         coalesce(e->>'kind', 'choice') <> 'order'
           and ord = max(case when coalesce(e->>'kind', 'choice') <> 'order' then ord end) over (partition by p),
         coalesce(e->>'kind', 'choice'), nullif(e->'media', 'null'::jsonb), coalesce((e->>'multiple')::boolean, false)
  from (select value as e, ordinality as ord, (value->>'period_number')::int as p
        from jsonb_array_elements(p_questions) with ordinality) s;
  -- 並べ替え（ボーナス）は、ピリオドの最後の1問だけ。その手前に最終問題が必要
  if exists (select 1 from public.questions x
             where x.quiz_id = v_id and x.kind = 'order'
               and (x.order_in_period <> (select max(y.order_in_period) from public.questions y
                                          where y.quiz_id = v_id and y.period_number = x.period_number)
                    or x.order_in_period = 1)) then
    perform private.fail('order_not_last');
  end if;
  return v_id;
end $$;

create or replace function private.copy_questions(p_quiz_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.questions where quiz_id = p_quiz_id) then
    perform private.fail('no_questions');
  end if;
  insert into public.periods (period_number)
  select distinct period_number from public.questions where quiz_id = p_quiz_id;

  insert into public.session_questions (period_id, order_in_period, body, choices,
                                        correct_answers, time_limit_seconds, is_final_of_period, kind, media, multiple, correct_unset)
  select p.id, q.order_in_period, q.body, q.choices,
         q.correct_answers, q.time_limit_seconds, q.is_final_of_period, q.kind, q.media, q.multiple,
         q.kind = 'choice' and jsonb_array_length(q.correct_answers) = 0
  from public.questions q
  join public.periods p on p.period_number = q.period_number
  where q.quiz_id = p_quiz_id;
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
    -- 複数正解の問題は、出題時から「正解は○つ」と知らせる（正解を後で決める問題は、個数も決まっていない）
    'multiple', q.multiple, 'kind', q.kind,
    'correct_total', case when q.multiple and jsonb_array_length(q.correct_answers) > 0 then jsonb_array_length(q.correct_answers) end,
    'period_number', (select period_number from public.periods where id = q.period_id),
    'number', (select count(*) from public.session_questions
               where period_id = q.period_id and presented_at <= q.presented_at));
  if r.status <> 'question_preview' then
    v_question := v_question || jsonb_build_object(
      'choices', private.public_choices(q.choices),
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
  if r.status not in ('question_preview', 'answering', 'answer_closed') and q.kind <> 'order' then
    v_question := v_question || jsonb_build_object('distribution', private.distribution(q.id));
  end if;
  -- 最終問題かどうかは、回答の締切後から公開する（端末側で、タイマーが0になって2秒後に表示する）
  if r.status not in ('question_preview', 'answering') then
    v_question := v_question || jsonb_build_object('is_final_of_period', q.is_final_of_period);
  end if;
  if q.kind = 'order' and r.status in ('showing_distribution', 'result', 'period_finished') then
    -- ボーナス: チャンピオンの答えを先に出し、正解は司会者の操作で先頭から公開する
    v_question := v_question || private.bonus_info(q, r, false);
    if r.status in ('result', 'period_finished') then
      v_question := v_question || jsonb_build_object('correct_answers', coalesce((
        select jsonb_agg(x order by ord) from jsonb_array_elements(q.correct_answers) with ordinality t(x, ord)
        where ord <= case when r.order_step >= private.order_total(q) then 1000 else r.order_step end), '[]'));
      if e.id is not null and r.order_step >= private.order_total(q) then
        v_question := v_question || jsonb_build_object('my_correct', coalesce(a.is_correct, false));
      end if;
      -- 公開した正解の位置の選択肢に、補足情報があれば付ける
      v_question := v_question || jsonb_build_object('choice_notes', coalesce((
        select jsonb_object_agg(c->>'id', c->>'note')
        from jsonb_array_elements(q.choices) c
        where nullif(btrim(coalesce(c->>'note', '')), '') is not null
          and exists (select 1 from jsonb_array_elements(q.correct_answers) with ordinality t(x, ord)
                      where x = c->'id' and ord <= case when r.order_step >= private.order_total(q) then 1000 else r.order_step end)), '{}'));
      -- ピリオドの結果（チャンピオン）は、最終問題で確定済み
      v_result := v_result || jsonb_build_object('outcome', private.outcome(q.id, false, true));
    end if;
  elsif r.status in ('result', 'period_finished') then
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
    'bonus_pending', r.bonus_pending, 'order_step', r.order_step, 'order_winners_shown', r.order_winners_shown,
    'bonus_question_id', case when r.status in ('result', 'period_finished') and not r.ranking_pending and not r.bonus_pending
        and not exists (select 1 from public.session_questions c where c.id = r.current_question_id and c.kind = 'order') then
      (select sq.id from public.session_questions sq join public.periods p on p.id = sq.period_id
       where sq.period_id = r.current_period_id and sq.kind = 'order' and sq.presented_at is null
         and p.ended_at is not null and p.champion_entry_id is not null limit 1) end,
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
        'body', sq.body, 'media', sq.media, 'multiple', sq.multiple, 'correct_unset', sq.correct_unset, 'kind', sq.kind, 'choices', sq.choices, 'correct_answers', sq.correct_answers,
        'time_limit_seconds', sq.time_limit_seconds, 'is_final_of_period', sq.is_final_of_period,
        'presented', sq.presented_at is not null) order by p.period_number, sq.order_in_period)
      from public.session_questions sq join public.periods p on p.id = sq.period_id), '[]'));
  if r.status = 'game_finished' then
    v_result := v_result || jsonb_build_object('final', private.final_result(false));
  elsif r.status in ('result', 'period_finished') then
    v_result := v_result || jsonb_build_object('outcome', private.outcome(r.current_question_id, false, true));
    if (select kind from public.session_questions where id = r.current_question_id) <> 'order'
       and private.ranking(r.current_question_id, false) is not null then
      v_result := v_result || jsonb_build_object('ranking', private.ranking(r.current_question_id, false));
    end if;
  end if;
  if r.current_question_id is null then return v_result; end if;

  select * into q from public.session_questions where id = r.current_question_id;
  if q.kind = 'order' and r.status in ('showing_distribution', 'result', 'period_finished') then
    v_result := v_result || jsonb_build_object('bonus', private.bonus_info(q, r, true));
  end if;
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

alter table public.questions drop column answer_note;
alter table public.session_questions drop column answer_note;

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
