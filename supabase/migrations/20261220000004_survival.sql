-- 失格・チャンピオン・総合集計（設計: docs/design/02-game-flow.md）

-- 結果が確定したルームも、参照の順序に関係なく削除できるようにする
alter table public.periods
  drop constraint periods_champion_entry_id_fkey,
  add constraint periods_champion_entry_id_fkey
    foreign key (champion_entry_id) references public.room_entries(id) on delete set null;
alter table public.period_entries
  drop constraint period_entries_eliminated_question_id_fkey,
  add constraint period_entries_eliminated_question_id_fkey
    foreign key (eliminated_question_id) references public.room_questions(id) on delete set null;

-- 失格者の回答は submit_answer が拒否するため、この問題の回答者は全員が生存者である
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

  -- 選択の集合と正解の集合が完全に一致した場合だけ正解とする
  update public.answers
  set is_correct = selected @> q.correct_answers and selected <@ q.correct_answers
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

-- 正解発表で公開する結果。champion のキーはピリオドが終了した場合だけ入る（null ならチャンピオンなし）
create function private.outcome(p_room_question_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'period_ended', p.ended_at is not null,
    'eliminated', coalesce((
      select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname, 'reason', pe.eliminated_reason)
                       order by pe.eliminated_reason, e.joined_at, e.id)
      from public.period_entries pe join public.room_entries e on e.id = pe.entry_id
      where pe.period_id = p.id and pe.eliminated_question_id = q.id), '[]'))
    || case when p.ended_at is null then '{}' else jsonb_build_object('champion', (
      select jsonb_build_object('entry_id', e.id, 'nickname', e.nickname)
      from public.room_entries e where e.id = p.champion_entry_id)) end
  from public.room_questions q join public.periods p on p.id = q.period_id
  where q.id = p_room_question_id
$$;

-- 正解が1問もない人は順位に含めない。rank = 1 の全員が総合優勝
create function private.final_result(p_room_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'ranking', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.rank, t.nickname) from (
        select e.id as entry_id, e.nickname, count(*) as correct_count,
               sum(a.response_time_ms) as total_ms,
               rank() over (order by count(*) desc, sum(a.response_time_ms)) as rank
        from public.room_entries e join public.answers a on a.entry_id = e.id and a.is_correct
        where e.room_id = p_room_id group by e.id, e.nickname) t), '[]'),
    'period_champions', coalesce((
      select jsonb_agg(jsonb_build_object('period_number', p.period_number, 'nickname', e.nickname) order by p.period_number)
      from public.periods p left join public.room_entries e on e.id = p.champion_entry_id
      where p.room_id = p_room_id), '[]'))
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

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
