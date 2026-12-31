-- 正解発表では正解だけを出し、押した順は司会者の操作で1段階ずつ出す
-- result → start_ranking（最後の1人を除いて表示。端末側で1人ずつ順番に出す）→ reveal_ranking（最後の1人）
alter table public.session_state add column ranking_started boolean not null default false;

drop function private.outcome(uuid, boolean);
create function private.outcome(p_question_id uuid, p_hide boolean, p_started boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'period_ended', p.ended_at is not null,
    'pending', p_hide,
    'eliminated', coalesce((
      select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname, 'reason', pe.eliminated_reason)
                       order by pe.eliminated_reason, e.joined_at, e.id)
      from public.period_entries pe join public.session_entries e on e.id = pe.entry_id
      where pe.period_id = p.id and pe.eliminated_question_id = q.id
        -- 発表の前は全員の失格を、押した順の表示中は最遅の失格だけを伏せる
        and not (p_hide and (not p_started or pe.eliminated_reason = 'slowest'))), '[]'))
    || case when p.ended_at is null or p_hide then '{}' else jsonb_build_object('champion', (
      select jsonb_build_object('entry_id', e.id, 'nickname', e.nickname)
      from public.session_entries e where e.id = p.champion_entry_id)) end
  from public.session_questions q join public.periods p on p.id = q.period_id
  where q.id = p_question_id
$$;

create function public.start_ranking(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'result' or not r.ranking_pending or r.ranking_started then perform private.fail('invalid_transition'); end if;
  update public.session_state set ranking_started = true, version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create or replace function public.reveal_ranking(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'result' or not r.ranking_pending or not r.ranking_started then perform private.fail('invalid_transition'); end if;
  update public.session_state set ranking_pending = false, ranking_started = false, version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create or replace function public.close_session() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_host();
  update public.session_state set status = 'game_finished', ranking_pending = false, ranking_started = false, finished_at = clock_timestamp(), version = version + 1
  where id = 1 and status <> 'game_finished';
  if found then
    update public.session_secrets set join_token = private.new_token() where id = 1;
  end if;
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
  set status = 'waiting', ranking_pending = false, ranking_started = false, current_period_id = null, current_question_id = null,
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
  -- 回答した人数は、回答受付中から公開端末に出す。選択肢ごとの分布は司会者が表示してから
  if r.status <> 'question_preview' then
    v_question := v_question || jsonb_build_object(
      'answer_count', (select count(*) from public.answers where question_id = q.id));
  end if;
  if r.status not in ('question_preview', 'answering', 'answer_closed') then
    v_question := v_question || jsonb_build_object('distribution', private.distribution(q.id));
  end if;
  if r.status in ('result', 'period_finished') then
    v_question := v_question || jsonb_build_object(
      'correct_answers', q.correct_answers, 'is_final_of_period', q.is_final_of_period,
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
