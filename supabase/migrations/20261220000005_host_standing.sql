-- 司会者用の状態に、参加者ごとの生存・失格・観戦を加える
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
        'body', rq.body, 'choices', rq.choices, 'correct_answers', rq.correct_answers,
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
