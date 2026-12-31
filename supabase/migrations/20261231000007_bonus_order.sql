-- 並べ替えクイズ（ボーナス）と、ピリオドの問題の複数正解
alter table public.questions add column multiple boolean not null default false;
alter table public.session_questions add column multiple boolean not null default false;
alter table public.session_state
  add column bonus_pending boolean not null default false,
  add column order_step int not null default 0,
  add column order_winners_shown boolean not null default false;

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

create or replace function public.set_correct_answers(p_expected_version int, p_ids jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status not in ('answer_closed', 'showing_distribution') then perform private.fail('invalid_transition'); end if;
  select * into q from public.session_questions where id = r.current_question_id;
  if not q.correct_unset then perform private.fail('invalid_transition'); end if;
  if jsonb_typeof(p_ids) is distinct from 'array' or jsonb_array_length(p_ids) < 1
     or (jsonb_array_length(p_ids) > 1 and not q.multiple)
     or (select count(distinct a) <> count(*) from jsonb_array_elements(p_ids) a)
     or exists (select 1 from jsonb_array_elements(p_ids) a
                where not exists (select 1 from jsonb_array_elements(q.choices) c where c->'id' = a)) then
    perform private.fail('invalid_question');
  end if;
  update public.session_questions set correct_answers = p_ids where id = q.id;
  update public.session_state set version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create or replace function private.judge_question(p_question_id uuid) returns void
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

  -- 並べ替え（ボーナス）は、正誤だけを記録する。生存・失格、チャンピオンには影響しない
  if q.kind = 'order' then
    update public.answers set is_correct = (selected = q.correct_answers) where question_id = q.id;
    return;
  end if;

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
  if (select kind from public.session_questions where id = r.current_question_id) = 'order' then
    update public.session_state set status = 'result', bonus_pending = true, order_step = 0,
      order_winners_shown = false, version = version + 1 where id = 1;
    return public.get_host_state();
  end if;
  select count(*) filter (where is_correct) into v_correct from public.answers where question_id = r.current_question_id;
  select is_final_of_period into v_final from public.session_questions where id = r.current_question_id;
  -- 最終問題は最速の人、それ以外は最遅の人を、司会者が発表するまで伏せる
  update public.session_state
  set status = 'result', ranking_pending = case when v_final then v_correct >= 1 else v_correct >= 2 end,
      version = version + 1
  where id = 1;
  return public.get_host_state();
end $$;

create or replace function public.show_question(p_expected_version int, p_question_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions; p public.periods;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status not in ('waiting', 'result', 'period_finished') then perform private.fail('invalid_transition'); end if;
  if r.ranking_pending then perform private.fail('invalid_transition'); end if;
  select * into q from public.session_questions where id = p_question_id;
  if not found or q.presented_at is not null then perform private.fail('question_unavailable'); end if;
  select * into p from public.periods where id = q.period_id;
  if q.kind = 'order' then
    -- ボーナスの並べ替えは、ピリオドの最終問題の発表が終わり（ピリオド終了後でもよい）、チャンピオンがいるときだけ出せる
    if r.status not in ('result', 'period_finished') or r.bonus_pending or q.period_id is distinct from r.current_period_id
       or not exists (select 1 from public.periods where id = q.period_id and ended_at is not null
                      and champion_entry_id is not null) then
      perform private.fail('question_unavailable');
    end if;
  elsif r.bonus_pending or p.period_number is distinct from private.next_period_number(r) then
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
  set status = 'question_preview', order_step = 0, order_winners_shown = false, current_period_id = p.id, current_question_id = q.id, version = version + 1
  where id = 1;
  return public.get_host_state();
end $$;

create or replace function public.finish_period(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  if r.status <> 'result' or r.ranking_pending or r.bonus_pending or not exists (
    select 1 from public.periods where id = r.current_period_id and ended_at is not null) then
    perform private.fail('invalid_transition');
  end if;
  update public.session_state set status = 'period_finished', version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

create or replace function public.submit_answer(p_question_id uuid, p_selected jsonb, p_client_elapsed_ms bigint default null)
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
  -- ボーナスの並べ替えは、失格者や途中参加の人も含めて全員が回答できる
  if q.kind <> 'order' and not exists (select 1 from public.period_entries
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

create or replace function public.demo_answer() returns int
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
    left join public.period_entries pe on pe.entry_id = se.id and pe.period_id = q.period_id
    where se.is_demo
      and (q.kind = 'order' or (pe.entry_id is not null and pe.eliminated_reason is null))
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

create or replace function private.final_result(p_hide boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cursor int; v_total int; v_top int; v_ranking jsonb;
begin
  select final_cursor into v_cursor from public.session_state where id = 1;
  with t as (
    select e.id as entry_id, e.nickname, count(*) as correct_count, sum(a.response_time_ms) as total_ms,
           rank() over (order by count(*) desc, sum(a.response_time_ms)) as rank,
           row_number() over (order by count(*) desc, sum(a.response_time_ms), e.nickname, e.id) as position
    from public.session_entries e join public.answers a on a.entry_id = e.id and a.is_correct
      and a.question_id in (select id from public.session_questions where kind <> 'order')
    group by e.id, e.nickname)
  select count(*) into v_total from t;
  v_top := least(v_total, 10);
  with t as (
    select e.id as entry_id, e.nickname, count(*) as correct_count, sum(a.response_time_ms) as total_ms,
           rank() over (order by count(*) desc, sum(a.response_time_ms)) as rank,
           row_number() over (order by count(*) desc, sum(a.response_time_ms), e.nickname, e.id) as position
    from public.session_entries e join public.answers a on a.entry_id = e.id and a.is_correct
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
  v_top := least(10, (select count(distinct e.id) from public.session_entries e
                      join public.answers a on a.entry_id = e.id and a.is_correct
                      and a.question_id in (select id from public.session_questions where kind <> 'order')));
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
  set status = 'waiting', ranking_pending = false, ranking_started = false, final_cursor = 0, bonus_pending = false, order_step = 0, order_winners_shown = false, current_period_id = null, current_question_id = null,
      finished_at = null, version = version + 1
  where id = 1;
end $$;

create or replace function public.close_session() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_host();
  update public.session_state set status = 'game_finished', ranking_pending = false, ranking_started = false, bonus_pending = false, finished_at = clock_timestamp(), version = version + 1
  where id = 1 and status <> 'game_finished';
  if found then
    update public.session_secrets set join_token = private.new_token() where id = 1;
  end if;
end $$;

create function private.order_total(q public.session_questions) returns int
language sql immutable set search_path = '' as $$
  select least(3, jsonb_array_length(q.choices))
$$;

-- 正解の順番を、1番目 → 2番目 → 3・4番目（残り）の順に公開する
create function public.reveal_order_step(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  select * into q from public.session_questions where id = r.current_question_id;
  if r.status <> 'result' or q.kind <> 'order' or not r.bonus_pending or r.order_step >= private.order_total(q) then
    perform private.fail('invalid_transition');
  end if;
  update public.session_state
  set order_step = order_step + 1, bonus_pending = (order_step + 1 < private.order_total(q)), version = version + 1
  where id = 1;
  return public.get_host_state();
end $$;

-- チャンピオンが正解でなかったとき、ほかの正解者全員を公開する
create function public.reveal_order_winners(p_expected_version int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.session_state; q public.session_questions; v_ok boolean;
begin
  r := private.lock_session(p_expected_version);
  if r.id is null then return public.get_host_state(); end if;
  select * into q from public.session_questions where id = r.current_question_id;
  if r.status <> 'result' or q.kind <> 'order' or r.order_step < private.order_total(q) or r.order_winners_shown then
    perform private.fail('invalid_transition');
  end if;
  select coalesce(a.is_correct, false) into v_ok
  from public.periods p left join public.answers a on a.entry_id = p.champion_entry_id and a.question_id = q.id
  where p.id = q.period_id;
  if v_ok then perform private.fail('invalid_transition'); end if;
  update public.session_state set order_winners_shown = true, version = version + 1 where id = 1;
  return public.get_host_state();
end $$;

-- ボーナス問題の、チャンピオンの答えと、ほかの正解者（回答した順）
create function private.bonus_info(q public.session_questions, r public.session_state, p_full boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'champion_answer', (select jsonb_build_object('nickname', e.nickname, 'selected', a.selected, 'answered', a.id is not null)
      from public.periods p join public.session_entries e on e.id = p.champion_entry_id
      left join public.answers a on a.entry_id = e.id and a.question_id = q.id
      where p.id = q.period_id),
    'order_step', r.order_step, 'order_total', private.order_total(q))
  || case when r.status in ('result', 'period_finished') and (p_full or r.order_step >= private.order_total(q)) then
    jsonb_build_object('champion_correct', coalesce((select a.is_correct from public.periods p
        join public.answers a on a.entry_id = p.champion_entry_id and a.question_id = q.id where p.id = q.period_id), false))
  else '{}'::jsonb end
  || case when r.order_winners_shown or (p_full and r.order_step >= private.order_total(q)) then
    jsonb_build_object('order_winners', coalesce((
      select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname) order by a.received_at, a.id)
      from public.answers a join public.session_entries e on e.id = a.entry_id
      where a.question_id = q.id and a.is_correct
        and e.id is distinct from (select champion_entry_id from public.periods where id = q.period_id)), '[]'))
  else '{}'::jsonb end
$$;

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
      'choices', q.choices,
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

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
