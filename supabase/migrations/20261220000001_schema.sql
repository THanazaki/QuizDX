-- テーブル、RLS、テーブル権限（設計: docs/design/01-database.md）
create schema if not exists private;
revoke all on schema private from public;

create type public.room_status as enum (
  'waiting','question_preview','answering','showing_distribution',
  'result','period_finished','game_finished');
create type public.elimination_reason as enum ('wrong','no_answer','slowest');
create type public.timing_source as enum ('client','server');

create table public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  nickname text check (char_length(nickname) between 1 and 20),
  created_at timestamptz not null default now()
);

create table public.quizzes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  created_at timestamptz not null default now()
);
create index on public.quizzes (owner_id);

create table public.questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  period_number int not null check (period_number >= 1),
  order_in_period int not null check (order_in_period >= 1),
  body text not null check (char_length(body) between 1 and 500),
  choices jsonb not null,
  correct_answers jsonb not null,
  time_limit_seconds int not null check (time_limit_seconds between 1 and 300),
  is_final_of_period boolean not null default false,
  unique (quiz_id, period_number, order_in_period) deferrable initially deferred
);
create unique index on public.questions (quiz_id, period_number) where is_final_of_period;

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.users(id),
  quiz_id uuid references public.quizzes(id) on delete set null,
  title text not null check (char_length(title) between 1 and 100),
  is_public boolean not null default true,
  status public.room_status not null default 'waiting',
  current_period_id uuid,
  current_room_question_id uuid,
  grace_ms int not null default 1000 check (grace_ms between 0 and 5000),
  version int not null default 1,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index on public.rooms (host_id);
create index on public.rooms (quiz_id);

create table public.room_secrets (
  room_id uuid primary key references public.rooms(id) on delete cascade,
  join_token text not null unique,
  screen_token text not null unique,
  recovery_code_hash bytea not null,
  recovery_failed_count int not null default 0,
  recovery_window_started_at timestamptz
);

create table public.room_viewers (
  room_id uuid references public.rooms(id) on delete cascade,
  user_id uuid references public.users(id) on delete cascade,
  primary key (room_id, user_id)
);

create table public.room_entries (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid references public.users(id) on delete set null,
  nickname text not null check (char_length(nickname) between 1 and 20),
  joined_at timestamptz not null default now(),
  unique (room_id, user_id)
);
create unique index room_entries_nickname_key on public.room_entries (room_id, lower(nickname));
create index on public.room_entries (user_id);

create table public.periods (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  period_number int not null,
  champion_entry_id uuid references public.room_entries(id),
  started_at timestamptz,
  ended_at timestamptz,
  unique (room_id, period_number)
);

create table public.room_questions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  period_id uuid not null references public.periods(id) on delete cascade,
  order_in_period int not null,
  body text not null,
  choices jsonb not null,
  correct_answers jsonb not null,
  time_limit_seconds int not null,
  is_final_of_period boolean not null,
  presented_at timestamptz,
  answering_started_at timestamptz,
  deadline_at timestamptz,
  judged_at timestamptz,
  unique (period_id, order_in_period)
);
create index on public.room_questions (room_id);

alter table public.rooms
  add foreign key (current_period_id) references public.periods(id) on delete set null,
  add foreign key (current_room_question_id) references public.room_questions(id) on delete set null;

create table public.period_entries (
  period_id uuid references public.periods(id) on delete cascade,
  entry_id uuid references public.room_entries(id) on delete cascade,
  eliminated_reason public.elimination_reason,
  eliminated_question_id uuid references public.room_questions(id),
  primary key (period_id, entry_id)
);

create table public.answers (
  id bigint generated always as identity primary key,
  room_question_id uuid not null references public.room_questions(id) on delete cascade,
  entry_id uuid not null references public.room_entries(id) on delete cascade,
  selected jsonb not null,
  client_elapsed_ms int,
  server_elapsed_ms int not null,
  response_time_ms int not null,
  timing_source public.timing_source not null,
  received_at timestamptz not null,
  is_correct boolean,
  unique (room_question_id, entry_id)
);
create index on public.answers (entry_id);

-- 権限: いったんすべて剥奪し、必要なものだけ許可する
alter table public.users          enable row level security;
alter table public.quizzes        enable row level security;
alter table public.questions      enable row level security;
alter table public.rooms          enable row level security;
alter table public.room_secrets   enable row level security;
alter table public.room_viewers   enable row level security;
alter table public.room_entries   enable row level security;
alter table public.periods        enable row level security;
alter table public.room_questions enable row level security;
alter table public.period_entries enable row level security;
alter table public.answers        enable row level security;

revoke all on all tables in schema public from anon, authenticated;
grant select on public.users to authenticated;
-- クイズの保存は save_quiz で検証するため、直接の追加・更新は許可しない
grant select, delete on public.quizzes to authenticated;
grant select on public.questions to authenticated;

create policy users_self on public.users for select to authenticated
  using (id = (select auth.uid()));
create policy quizzes_owner_select on public.quizzes for select to authenticated
  using (owner_id = (select auth.uid()));
create policy quizzes_owner_delete on public.quizzes for delete to authenticated
  using (owner_id = (select auth.uid()));
create policy questions_owner on public.questions for select to authenticated
  using (exists (select 1 from public.quizzes q
                 where q.id = quiz_id and q.owner_id = (select auth.uid())));

-- auth.users への追加時に users の行を作る
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.users (id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
for each row execute function private.handle_new_user();
