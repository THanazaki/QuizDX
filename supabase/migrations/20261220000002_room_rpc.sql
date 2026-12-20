-- クイズ保存、ルーム作成、参加、公開端末、復旧のRPC
-- 想定内のエラーは message にコードを入れて返し、画面側で文言に変換する。

create function private.fail(code text) returns void
language plpgsql set search_path = '' as $$
begin
  raise exception using message = code, errcode = 'P0001';
end $$;

create function private.require_uid() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := auth.uid();
begin
  if v is null or not exists (select 1 from public.users where id = v) then
    perform private.fail('not_authenticated');
  end if;
  return v;
end $$;

create function private.require_host(p_room_id uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := private.require_uid();
begin
  if not exists (select 1 from public.rooms where id = p_room_id and host_id = v) then
    perform private.fail('not_host');
  end if;
  return v;
end $$;

create function private.new_token() returns text
language sql volatile set search_path = '' as $$
  select encode(extensions.gen_random_bytes(16), 'hex')
$$;

-- 16文字（80bit）。読み間違えやすい I L O U を除いた32文字を使う
create function private.new_recovery_code() returns text
language sql volatile set search_path = '' as $$
  select string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', (get_byte(r.b, i) & 31) + 1, 1), '' order by i)
  from (select extensions.gen_random_bytes(16) as b) r, generate_series(0, 15) i
$$;

create function private.hash_recovery_code(code text) returns bytea
language sql immutable set search_path = '' as $$
  select sha256(convert_to(
    translate(regexp_replace(upper(code), '[^0-9A-Z]', '', 'g'), 'OIL', '011'), 'UTF8'))
$$;

create function private.validate_question(p_choices jsonb, p_correct jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_choices) is distinct from 'array'
     or jsonb_typeof(p_correct) is distinct from 'array' then
    perform private.fail('invalid_question');
  end if;
  if jsonb_array_length(p_choices) not between 2 and 6
     or jsonb_array_length(p_correct) < 1
     or exists (select 1 from jsonb_array_elements(p_choices) c
                where jsonb_typeof(c->'id') is distinct from 'string'
                   or jsonb_typeof(c->'text') is distinct from 'string'
                   or char_length(btrim(c->>'text')) not between 1 and 100)
     or (select count(distinct c->>'id') <> count(*) from jsonb_array_elements(p_choices) c)
     or (select count(distinct a) <> count(*) from jsonb_array_elements(p_correct) a)
     or exists (select 1 from jsonb_array_elements(p_correct) a
                where not exists (select 1 from jsonb_array_elements(p_choices) c
                                  where c->'id' = a)) then
    perform private.fail('invalid_question');
  end if;
end $$;

-- クイズ全体を置き換える。出題順は配列の順、各ピリオドの最後の問題を最終問題とする
create function public.save_quiz(p_quiz_id uuid, p_title text, p_questions jsonb) returns uuid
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
                                correct_answers, time_limit_seconds, is_final_of_period)
  select v_id, p, row_number() over (partition by p order by ord), btrim(e->>'body'),
         e->'choices', e->'correct_answers', (e->>'time_limit_seconds')::int,
         row_number() over (partition by p order by ord desc) = 1
  from (select value as e, ordinality as ord, (value->>'period_number')::int as p
        from jsonb_array_elements(p_questions) with ordinality) s;
  return v_id;
end $$;

create function private.copy_questions(p_room_id uuid, p_quiz_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.questions where quiz_id = p_quiz_id) then
    perform private.fail('no_questions');
  end if;
  insert into public.periods (room_id, period_number)
  select distinct p_room_id, period_number from public.questions where quiz_id = p_quiz_id;

  insert into public.room_questions (room_id, period_id, order_in_period, body, choices,
                                     correct_answers, time_limit_seconds, is_final_of_period)
  select p_room_id, p.id, q.order_in_period, q.body, q.choices,
         q.correct_answers, q.time_limit_seconds, q.is_final_of_period
  from public.questions q
  join public.periods p on p.room_id = p_room_id and p.period_number = q.period_number
  where q.quiz_id = p_quiz_id;
end $$;

create function public.create_room(p_quiz_id uuid, p_title text, p_is_public boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  v_room uuid;
  v_code text := private.new_recovery_code();
begin
  perform 1 from public.quizzes where id = p_quiz_id and owner_id = v_uid for share;
  if not found then perform private.fail('quiz_not_found'); end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 100 then
    perform private.fail('invalid_title');
  end if;
  insert into public.rooms (host_id, quiz_id, title, is_public)
  values (v_uid, p_quiz_id, btrim(p_title), coalesce(p_is_public, true)) returning id into v_room;
  insert into public.room_secrets (room_id, join_token, screen_token, recovery_code_hash)
  values (v_room, private.new_token(), private.new_token(), private.hash_recovery_code(v_code));
  perform private.copy_questions(v_room, p_quiz_id);
  return jsonb_build_object('room_id', v_room, 'recovery_code', v_code);
end $$;

create function public.resync_room_questions(p_room_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  perform private.require_host(p_room_id);
  select * into r from public.rooms where id = p_room_id for update;
  if r.status <> 'waiting' then perform private.fail('room_started'); end if;
  if r.quiz_id is null then perform private.fail('quiz_not_found'); end if;
  delete from public.periods where room_id = p_room_id;
  perform private.copy_questions(p_room_id, r.quiz_id);
  update public.rooms set version = version + 1 where id = p_room_id;
end $$;

create function public.get_host_links(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_host(p_room_id);
  return (select jsonb_build_object('join_token', join_token, 'screen_token', screen_token)
          from public.room_secrets where room_id = p_room_id);
end $$;

create function public.reissue_recovery_code(p_room_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text := private.new_recovery_code();
begin
  perform private.require_host(p_room_id);
  update public.room_secrets
  set recovery_code_hash = private.hash_recovery_code(v_code),
      recovery_failed_count = 0, recovery_window_started_at = null
  where room_id = p_room_id;
  return v_code;
end $$;

-- 失敗回数を残すため、失敗は例外ではなく戻り値で返す
create function public.claim_host(p_room_id uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  v_old uuid;
  s public.room_secrets;
  v_new_code text;
begin
  select host_id into v_old from public.rooms where id = p_room_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;
  select * into s from public.room_secrets where room_id = p_room_id for update;

  if s.recovery_window_started_at is null
     or s.recovery_window_started_at < now() - interval '1 hour' then
    s.recovery_failed_count := 0;
    s.recovery_window_started_at := now();
  end if;
  if s.recovery_failed_count >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  if private.hash_recovery_code(coalesce(p_code, '')) <> s.recovery_code_hash then
    update public.room_secrets
    set recovery_failed_count = s.recovery_failed_count + 1,
        recovery_window_started_at = s.recovery_window_started_at
    where room_id = p_room_id;
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;
  if v_old = v_uid then
    return jsonb_build_object('ok', false, 'error', 'already_host');
  end if;
  if exists (select 1 from public.room_entries e join public.rooms r on r.id = e.room_id
             where r.host_id = v_old and e.user_id = v_uid) then
    return jsonb_build_object('ok', false, 'error', 'host_cannot_join');
  end if;

  update public.quizzes set owner_id = v_uid where owner_id = v_old;
  update public.rooms set host_id = v_uid, version = version + 1 where host_id = v_old;
  v_new_code := private.new_recovery_code();
  update public.room_secrets
  set recovery_code_hash = private.hash_recovery_code(v_new_code),
      recovery_failed_count = 0, recovery_window_started_at = null
  where room_id = p_room_id;
  return jsonb_build_object('ok', true, 'recovery_code', v_new_code);
end $$;

create function public.list_public_rooms()
returns table (id uuid, title text, status public.room_status, participant_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_uid();
  return query
    select r.id, r.title, r.status,
           (select count(*) from public.room_entries e where e.room_id = r.id)
    from public.rooms r
    where r.is_public and r.status <> 'game_finished'
    order by r.created_at desc limit 50;
end $$;

create function public.list_my_rooms()
returns table (id uuid, title text, status public.room_status)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_uid();
begin
  return query select r.id, r.title, r.status from public.rooms r
    where r.host_id = v_uid order by r.created_at desc limit 50;
end $$;

create function public.join_room(p_room_id uuid, p_nickname text, p_token text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  v_name text := btrim(coalesce(p_nickname, ''));
  r public.rooms;
  e public.room_entries;
  v_constraint text;
begin
  -- 定員の判定を直列にするため、ルームの行をロックする
  select * into r from public.rooms where id = p_room_id for update;
  if not found then perform private.fail('room_not_found'); end if;

  select * into e from public.room_entries where room_id = p_room_id and user_id = v_uid;
  if found then
    return jsonb_build_object('entry_id', e.id, 'nickname', e.nickname);
  end if;

  if r.status = 'game_finished' then perform private.fail('room_finished'); end if;
  if r.host_id = v_uid then perform private.fail('host_cannot_join'); end if;
  if p_token is not null then
    if not exists (select 1 from public.room_secrets
                   where room_id = p_room_id and join_token = p_token) then
      perform private.fail('invalid_token');
    end if;
  elsif not r.is_public then
    perform private.fail('token_required');
  end if;
  if char_length(v_name) not between 1 and 20 then perform private.fail('invalid_nickname'); end if;
  if (select count(*) from public.room_entries where room_id = p_room_id) >= 100 then
    perform private.fail('room_full');
  end if;

  begin
    insert into public.room_entries (room_id, user_id, nickname)
    values (p_room_id, v_uid, v_name) returning * into e;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'room_entries_nickname_key' then perform private.fail('nickname_taken'); end if;
    raise;
  end;
  update public.users set nickname = v_name where id = v_uid;
  return jsonb_build_object('entry_id', e.id, 'nickname', e.nickname);
end $$;

create function public.register_screen(p_room_id uuid, p_token text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_uid();
begin
  if not exists (select 1 from public.room_secrets
                 where room_id = p_room_id and screen_token = p_token) then
    perform private.fail('invalid_token');
  end if;
  insert into public.room_viewers (room_id, user_id) values (p_room_id, v_uid) on conflict do nothing;
end $$;

-- 参加者と公開端末に見せてよい値だけを返す
create function public.get_room_state(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_uid();
  r public.rooms;
  e public.room_entries;
  v_viewer boolean;
  v_result jsonb;
begin
  select * into e from public.room_entries where room_id = p_room_id and user_id = v_uid;
  v_viewer := exists (select 1 from public.room_viewers where room_id = p_room_id and user_id = v_uid);
  if e.id is null and not v_viewer then perform private.fail('not_member'); end if;
  select * into r from public.rooms where id = p_room_id;

  v_result := jsonb_build_object(
    'room_id', r.id, 'title', r.title, 'status', r.status, 'version', r.version,
    'server_now', clock_timestamp(),
    'participant_count', (select count(*) from public.room_entries where room_id = p_room_id));
  if e.id is not null then
    v_result := v_result || jsonb_build_object('me', jsonb_build_object('entry_id', e.id, 'nickname', e.nickname));
  end if;
  -- 公開端末は参加用QRを表示する
  if v_viewer and r.status <> 'game_finished' then
    v_result := v_result || jsonb_build_object('join_token',
      (select join_token from public.room_secrets where room_id = p_room_id));
  end if;
  return v_result;
end $$;

create function public.get_host_state(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_host(p_room_id);
  return (
    select jsonb_build_object(
      'room_id', r.id, 'title', r.title, 'status', r.status, 'version', r.version,
      'is_public', r.is_public, 'server_now', clock_timestamp(),
      'participants', coalesce((
        select jsonb_agg(jsonb_build_object('entry_id', e.id, 'nickname', e.nickname) order by e.joined_at, e.id)
        from public.room_entries e where e.room_id = r.id), '[]'),
      'questions', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', q.id, 'period_number', p.period_number, 'order_in_period', q.order_in_period,
          'body', q.body, 'choices', q.choices, 'correct_answers', q.correct_answers,
          'time_limit_seconds', q.time_limit_seconds, 'is_final_of_period', q.is_final_of_period,
          'presented', q.presented_at is not null) order by p.period_number, q.order_in_period)
        from public.room_questions q join public.periods p on p.id = q.period_id
        where q.room_id = r.id), '[]'))
    from public.rooms r where r.id = p_room_id);
end $$;

-- Realtime: 更新されたことだけを通知する
create function private.notify_room_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('version', new.version),
                        'changed', 'room:' || new.id::text, true);
  return null;
end $$;
create trigger room_changed after update of version on public.rooms
for each row execute function private.notify_room_changed();

create function private.can_receive_topic(p_topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_room uuid; v_uid uuid := auth.uid();
begin
  if v_uid is null or p_topic is null
     or p_topic !~ '^room:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_room := substr(p_topic, 6)::uuid;
  return exists (select 1 from public.rooms where id = v_room and host_id = v_uid)
      or exists (select 1 from public.room_entries where room_id = v_room and user_id = v_uid)
      or exists (select 1 from public.room_viewers where room_id = v_room and user_id = v_uid);
end $$;

create policy room_members_receive on realtime.messages for select to authenticated
  using (extension = 'broadcast' and private.can_receive_topic((select realtime.topic())));

-- 実行権限: 公開RPCは authenticated だけ、補助関数はRLSで使うものだけ許可する
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
grant usage on schema private to authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
