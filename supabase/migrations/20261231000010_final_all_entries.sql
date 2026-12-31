-- 総合成績に、正解が0問の人も含めて参加者全員を載せる。0問の人は末尾の同順位で、総合優勝の対象にはしない
create or replace function private.final_result(p_hide boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cursor int; v_total int; v_top int; v_ranking jsonb;
begin
  select final_cursor into v_cursor from public.session_state where id = 1;
  with t as (
    select e.id as entry_id, e.nickname, count(a.entry_id) as correct_count, coalesce(sum(a.response_time_ms), 0) as total_ms,
           rank() over (order by count(a.entry_id) desc, coalesce(sum(a.response_time_ms), 0)) as rank,
           row_number() over (order by count(a.entry_id) desc, coalesce(sum(a.response_time_ms), 0), e.nickname, e.id) as position
    from public.session_entries e left join public.answers a on a.entry_id = e.id and a.is_correct
      and a.question_id in (select id from public.session_questions where kind <> 'order')
    group by e.id, e.nickname)
  select count(*) into v_total from t;
  v_top := least(v_total, 10);
  with t as (
    select e.id as entry_id, e.nickname, count(a.entry_id) as correct_count, coalesce(sum(a.response_time_ms), 0) as total_ms,
           rank() over (order by count(a.entry_id) desc, coalesce(sum(a.response_time_ms), 0)) as rank,
           row_number() over (order by count(a.entry_id) desc, coalesce(sum(a.response_time_ms), 0), e.nickname, e.id) as position
    from public.session_entries e left join public.answers a on a.entry_id = e.id and a.is_correct
      and a.question_id in (select id from public.session_questions where kind <> 'order')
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

create or replace function public.reveal_final_next(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; v_top int;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  v_top := least(10, (select count(*) from public.session_entries));
  if r.status <> 'game_finished' or r.final_cursor >= v_top then perform private.fail('invalid_transition'); end if;
  update public.session_state set final_cursor = final_cursor + 1, version = version + 1 where id = 1;
  return public.get_host_state();
end $$;
