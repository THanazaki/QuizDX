# DBスキーマと権限

## 関係図
```mermaid
erDiagram
  users ||--o{ quizzes : owns
  quizzes ||--o{ questions : has
  users ||--o{ rooms : hosts
  quizzes ||--o{ rooms : used_by
  rooms ||--|| room_secrets : has
  rooms ||--o{ room_viewers : shown_on
  rooms ||--o{ room_entries : joined_by
  rooms ||--o{ periods : has
  periods ||--o{ room_questions : has
  periods ||--o{ period_entries : tracks
  room_entries ||--o{ period_entries : plays
  room_questions ||--o{ answers : receives
  room_entries ||--o{ answers : submits
```

`room_secrets`、`room_viewers` は、トークンの保護と公開端末の権限管理のために追加した。

## テーブル定義
```sql
create type room_status as enum (
  'waiting','question_preview','answering','showing_distribution',
  'result','period_finished','game_finished');
create type elimination_reason as enum ('wrong','no_answer','slowest');
create type timing_source as enum ('client','server');

create table users (
  id uuid primary key references auth.users(id) on delete cascade,
  nickname text check (char_length(nickname) between 1 and 20), -- 次回の入力の初期値
  created_at timestamptz not null default now()
);

create table quizzes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);

create table questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references quizzes(id) on delete cascade,
  period_number int not null check (period_number >= 1),
  order_in_period int not null check (order_in_period >= 1),
  body text not null,
  kind text not null default 'choice', -- choice | order（並べ替え。room_questions にも持つ）
  choices jsonb not null,          -- [{"id":"a","text":"東京"}, ...]
  correct_answers jsonb not null,  -- ["a"]
  time_limit_seconds int not null check (time_limit_seconds between 1 and 300),
  is_final_of_period boolean not null default false,
  unique (quiz_id, period_number, order_in_period) deferrable initially deferred
);
create unique index on questions (quiz_id, period_number) where is_final_of_period;

create table rooms (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references users(id),
  quiz_id uuid references quizzes(id) on delete set null,
  title text not null,
  is_public boolean not null default true,
  status room_status not null default 'waiting',
  current_period_id uuid,          -- periods(id)。作成後に外部キーを追加
  current_room_question_id uuid,   -- room_questions(id)。同上
  grace_ms int not null default 1000 check (grace_ms between 0 and 5000),
  version int not null default 1,  -- 状態が変わるたびに +1
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create table room_secrets (
  room_id uuid primary key references rooms(id) on delete cascade,
  join_token text not null unique,     -- 128bit以上の乱数
  screen_token text not null unique,
  recovery_code_hash bytea not null,
  recovery_failed_count int not null default 0,
  recovery_window_started_at timestamptz
);

create table room_viewers (            -- 公開端末
  room_id uuid references rooms(id) on delete cascade,
  user_id uuid references users(id) on delete cascade,
  primary key (room_id, user_id)
);

create table room_entries (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  user_id uuid references users(id) on delete set null, -- 匿名ユーザー削除後も結果を残す
  nickname text not null check (char_length(nickname) between 1 and 20),
  joined_at timestamptz not null default now(),
  unique (room_id, user_id)
);
create unique index on room_entries (room_id, lower(nickname));

create table periods (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  period_number int not null,
  champion_entry_id uuid references room_entries(id), -- 終了後もnullなら「チャンピオンなし」
  started_at timestamptz,
  ended_at timestamptz,
  unique (room_id, period_number)
);

create table room_questions (          -- ルーム作成時にquestionsから複製
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  period_id uuid not null references periods(id) on delete cascade,
  order_in_period int not null,
  body text not null,
  choices jsonb not null,
  correct_answers jsonb not null,
  time_limit_seconds int not null,
  is_final_of_period boolean not null,
  presented_at timestamptz,            -- nullなら未出題
  answering_started_at timestamptz,
  deadline_at timestamptz,
  judged_at timestamptz,
  unique (period_id, order_in_period)
);

create table period_entries (          -- ピリオド開始時に全参加者分を作る
  period_id uuid references periods(id) on delete cascade,
  entry_id uuid references room_entries(id) on delete cascade,
  eliminated_reason elimination_reason, -- nullなら生存
  eliminated_question_id uuid references room_questions(id),
  primary key (period_id, entry_id)
);

create table answers (
  id bigint generated always as identity primary key,
  room_question_id uuid not null references room_questions(id) on delete cascade,
  entry_id uuid not null references room_entries(id) on delete cascade,
  selected jsonb not null,             -- ["a"]
  client_elapsed_ms int,
  server_elapsed_ms int not null,
  response_time_ms int not null,       -- 採用値
  timing_source timing_source not null,
  received_at timestamptz not null,
  is_correct boolean,                  -- 判定時に設定
  unique (room_question_id, entry_id)  -- 1問1回をDBで保証
);
```

`users` の行は、`auth.users` への追加時にトリガーで自動作成する。

クイズの形式は保存時とルーム作成時に検証する。
- 選択肢は2〜6個で、`id` が重複しない（初期画面では4択・単一正解に固定）
- `correct_answers` は1個以上で、すべて `choices` に存在する
- `order`（並べ替え）はピリオドの最後の問題だけ。`correct_answers` と `selected` は全選択肢を順番に並べた配列で、順番まで一致すれば正解
- ピリオド番号は1から連続し、各ピリオドの最後の問題だけが最終問題である

## RLSとテーブル権限
匿名ユーザーもDBでは `authenticated` ロールになる。「ログイン済みなら許可」という条件では保護にならない点に注意する。

| テーブル | 直接アクセス | ポリシー |
|---|---|---|
| `users` | 参照 | `id = auth.uid()` |
| `quizzes` | 参照・削除 | `owner_id = auth.uid()` |
| `questions` | 参照 | 親クイズの `owner_id = auth.uid()` |
| 上記以外 | **すべて禁止** | RLSを有効にしてポリシーを作らず、テーブル権限も剥奪する |

```sql
alter table questions enable row level security;
create policy questions_owner on questions for select to authenticated
  using (exists (select 1 from quizzes q
                 where q.id = quiz_id and q.owner_id = (select auth.uid())));

-- ルーム関連テーブルの例
alter table room_questions enable row level security;
revoke all on room_questions from anon, authenticated;
```

## RPC
すべて `security definer`、`set search_path = ''` とし、`public` と `anon` から実行権限を剥奪して `authenticated` だけに許可する。各関数は最初に `auth.uid()` の役割を確認する。補助関数はAPIに公開しない `private` スキーマに置く。

| 関数 | 実行者 | 内容 |
|---|---|---|
| `close_room` / `archive_room` / `delete_room` | 司会者 | 終了、一覧から隠す（終了後のみ）、削除 |
| `list_my_rooms` / `list_joined_rooms` | 本人 | 直近に動きがあった順のルーム |
| `save_quiz(quiz_id, title, questions)` | クイズの所有者 | 検証し、問題全体を1トランザクションで置き換える。出題順と最終問題は並び順から設定 |
| `list_my_rooms()` | 全員 | 自分が司会者のルームの一覧 |
| `create_room(quiz_id, title, is_public)` | クイズの所有者 | 検証、問題の複製、トークンと復旧コードの発行 |
| `resync_room_questions(room_id)` | 司会者 | `waiting` 中だけ、クイズの編集内容を反映 |
| `get_host_links(room_id)` | 司会者 | 参加用と公開端末用のトークンを返す |
| `reissue_recovery_code(room_id)` | 司会者 | 復旧コードの再発行 |
| `claim_host(room_id, code)` | 全員 | 復旧コードで権限を引き継ぐ |
| `list_public_rooms()` | 全員 | 終了していない公開ルームの一覧 |
| `join_room(room_id, nickname, token)` | 全員 | 参加。参加済みなら既存の参加情報を返す |
| `register_screen(room_id, token)` | 全員 | 公開端末として登録 |
| `show_question` / `start_answering` / `close_answering` / `reveal_result` / `finish_period` / `finish_game` | 司会者 | 状態遷移（[02](02-game-flow.md)） |
| `submit_answer(room_question_id, selected, client_elapsed_ms)` | 生存中の解答者 | 回答 |
| `get_room_state(room_id)` | 参加者・公開端末 | 段階に応じた公開情報 |
| `get_host_state(room_id)` | 司会者 | 問題リスト、参加者ごとの生存・失格・観戦、回答状況、計測差の大きい回答 |

## 段階ごとに返す値
`get_room_state` は値を隠すのではなく、**キー自体を返さない**。

| 値 | preview | answering | distribution | result以降 |
|---|:-:|:-:|:-:|:-:|
| 問題文 | ○ | ○ | ○ | ○ |
| 選択肢、締切時刻 | － | ○ | ○ | ○ |
| 選択肢ごとの人数 | － | － | ○ | ○ |
| 正解、最終問題か、失格者、チャンピオン | － | － | － | ○ |
| 自分の回答 | － | ○ | ○ | ○ |
| 自分の正誤 | － | － | － | ○ |

生存人数、`status`、`version`、`server_now` は常に返す。最終問題かどうかの推測につながるため、ピリオドの総問題数や残り問題数は参加者と公開端末に返さない。総合順位は `game_finished` でのみ返す。

## データの削除
Supabaseは匿名ユーザーを自動削除しない。終了から30日以上たったルームと、クイズを持たない古い匿名ユーザーを定期的に削除する。復旧できなくなるため、クイズを持つユーザーは対象から外す。
