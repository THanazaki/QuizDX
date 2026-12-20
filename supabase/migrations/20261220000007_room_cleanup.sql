-- ルームの終了・アーカイブ・削除と、直近のルームへの復帰

alter table public.rooms
  add column archived_at timestamptz,
  add column last_active_at timestamptz not null default now();

create function private.touch_room() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.last_active_at := clock_timestamp();
  return new;
end $$;
create trigger room_touched before update of version on public.rooms
for each row execute function private.touch_room();

-- 削除したことも開いている画面に伝える。版番号を付けないため、受け取った端末は必ず取り直す
create function private.notify_room_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'room:' || old.id::text, true);
  return null;
end $$;
create trigger room_deleted after delete on public.rooms
for each row execute function private.notify_room_deleted();

-- 進行の途中でも打ち切る。判定していない回答は、総合結果に含まれない
create function public.close_room(p_room_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_host(p_room_id);
  update public.rooms set status = 'game_finished', finished_at = clock_timestamp(), version = version + 1
  where id = p_room_id and status <> 'game_finished';
  if found then
    update public.room_secrets set join_token = private.new_token() where room_id = p_room_id;
  end if;
end $$;

-- 一覧から隠すだけで、結果は残る。終了したルームが対象
create function public.archive_room(p_room_id uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_host(p_room_id);
  update public.rooms set archived_at = case when p_archived then clock_timestamp() end
  where id = p_room_id and status = 'game_finished';
  if not found then perform private.fail('room_not_finished'); end if;
end $$;

create function public.delete_room(p_room_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_host(p_room_id);
  delete from public.rooms where id = p_room_id;
end $$;

drop function public.list_my_rooms();
create function public.list_my_rooms()
returns table (id uuid, title text, status public.room_status, archived boolean,
               participant_count bigint, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_uid();
begin
  return query
    select r.id, r.title, r.status, r.archived_at is not null,
           (select count(*) from public.room_entries e where e.room_id = r.id), r.created_at
    from public.rooms r
    where r.host_id = v_uid order by r.last_active_at desc limit 200;
end $$;

-- 解答者として参加している、終了していないルーム
create function public.list_joined_rooms()
returns table (id uuid, title text)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_uid();
begin
  return query
    select r.id, r.title from public.room_entries e join public.rooms r on r.id = e.room_id
    where e.user_id = v_uid and r.status <> 'game_finished'
    order by r.last_active_at desc limit 3;
end $$;

-- 放置されたルームは、24時間で公開一覧から外す（QRコードや直接のURLは使える）
create or replace function public.list_public_rooms()
returns table (id uuid, title text, status public.room_status, participant_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_uid();
  return query
    select r.id, r.title, r.status,
           (select count(*) from public.room_entries e where e.room_id = r.id)
    from public.rooms r
    where r.is_public and r.status <> 'game_finished' and r.last_active_at > now() - interval '24 hours'
    order by r.created_at desc limit 50;
end $$;

-- 打ち切ったルームでは、終わっていないピリオドをチャンピオン一覧に含めない
create or replace function private.final_result(p_room_id uuid) returns jsonb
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
      where p.room_id = p_room_id and p.ended_at is not null), '[]'))
$$;

revoke execute on function public.close_room(uuid), public.archive_room(uuid, boolean), public.delete_room(uuid),
  public.list_my_rooms(), public.list_joined_rooms() from public, anon;
grant execute on function public.close_room(uuid), public.archive_room(uuid, boolean), public.delete_room(uuid),
  public.list_my_rooms(), public.list_joined_rooms() to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.can_receive_topic(text) to authenticated;
