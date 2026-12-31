# DBスキーマと権限

## 関係図
```mermaid
erDiagram
  users ||--o{ quizzes : owns
  quizzes ||--o{ questions : has
  users ||--o| session_state : hosts
  quizzes ||--o| session_state : used_by
  session_state ||--|| session_secrets : has
  session_state ||--o{ session_viewers : shown_on
  session_state ||--o{ session_entries : joined_by
  session_state ||--o{ periods : has
  periods ||--o{ session_questions : has
  periods ||--o{ period_entries : tracks
  session_entries ||--o{ period_entries : plays
  session_questions ||--o{ answers : receives
  session_entries ||--o{ answers : submits
```

`session_state` は固定の1行（`id = 1`）で、旧 `rooms` の後継。ルームは存在しない。`session_secrets`、`session_viewers` は、トークンの保護と公開端末の権限管理のために追加した。

## テーブル定義
```sql
create type session_status as enum (
  'waiting','question_preview','answering','showing_distribution',
  'result','period_finished','game_finished');
create type elimination_reason as enum ('wrong','no_answer','slowest');
create type timing_source as enum ('client','server');

create table users (
  id uuid primary key references auth.users(id) on delete cascade,
  nickname text check (char_length(nickname) between 1 and 20), -- 次回の入力の初期値
  role text not null default 'player' check (role in ('player', 'host')), -- 司会者はRPCだけが付与する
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
  kind text not null default 'choice', -- choice | order（並べ替え。session_questions にも持つ）
  choices jsonb not null,          -- [{"id":"a","text":"東京"}, ...]
  correct_answers jsonb not null,  -- ["a"]
  time_limit_seconds int not null check (time_limit_seconds between 1 and 300),
  is_final_of_period boolean not null default false,
  unique (quiz_id, period_number, order_in_period) deferrable initially deferred
);
create unique index on questions (quiz_id, period_number) where is_final_of_period;

create table session_state (          -- 固定の1行。マイグレーションで作成する
  id int primary key default 1 check (id = 1),
  host_id uuid references users(id),  -- 司会者。確保されるまでnull。users.role = 'host' と一致させる
  quiz_id uuid references quizzes(id) on delete set null,
  title text not null default 'クイズ大会', -- 選んだクイズのタイトル
  status session_status not null default 'waiting',
  current_period_id uuid,             -- periods(id)。作成後に外部キーを追加
  current_question_id uuid,           -- session_questions(id)。同上
  grace_ms int not null default 1000 check (grace_ms between 0 and 5000),
  version int not null default 1,     -- 状態が変わるたびに +1
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create table session_secrets (        -- 固定の1行
  id int primary key default 1 check (id = 1),
  join_token text not null unique,     -- 128bit以上の乱数。リセット・終了で再発行
  screen_token text not null unique,
  recovery_code_hash bytea not null,
  recovery_failed_count int not null default 0,
  recovery_window_started_at timestamptz
);

create table session_viewers (         -- 公開端末
  user_id uuid primary key references users(id) on delete cascade
);

create table session_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references users(id) on delete set null, -- 匿名ユーザー削除後も結果を残す
  nickname text not null check (char_length(nickname) between 1 and 20),
  joined_at timestamptz not null default now()
);
create unique index on session_entries (lower(nickname));

create table periods (
  id uuid primary key default gen_random_uuid(),
  period_number int not null unique,
  champion_entry_id uuid references session_entries(id), -- 終了後もnullなら「チャンピオンなし」
  started_at timestamptz,
  ended_at timestamptz
);

create table session_questions (       -- クイズを選んだときにquestionsから複製
  id uuid primary key default gen_random_uuid(),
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
  entry_id uuid references session_entries(id) on delete cascade,
  eliminated_reason elimination_reason, -- nullなら生存
  eliminated_question_id uuid references session_questions(id),
  primary key (period_id, entry_id)
);

create table answers (
  id bigint generated always as identity primary key,
  question_id uuid not null references session_questions(id) on delete cascade,
  entry_id uuid not null references session_entries(id) on delete cascade,
  selected jsonb not null,             -- ["a"]
  client_elapsed_ms int,
  server_elapsed_ms int not null,
  response_time_ms int not null,       -- 採用値
  timing_source timing_source not null,
  received_at timestamptz not null,
  is_correct boolean,                  -- 判定時に設定
  unique (question_id, entry_id)       -- 1問1回をDBで保証
);
```

`users` の行は、`auth.users` への追加時にトリガーで自動作成する。

クイズの形式は保存時に検証する。
- 選択肢は2〜6個で、`id` が重複しない（初期画面では4択・単一正解に固定）
- `correct_answers` は1個以上で、すべて `choices` に存在する
- `order`（並べ替え）はピリオドの最後の問題だけ。`correct_answers` と `selected` は全選択肢を順番に並べた配列で、順番まで一致すれば正解
- ピリオド番号は1から連続し、各ピリオドの最後の問題だけが最終問題である

## RLSとテーブル権限
匿名ユーザーもDBでは `authenticated` ロールになる。「ログイン済みなら許可」という条件では保護にならない点に注意する。

| テーブル | 直接アクセス | ポリシー |
|---|---|---|
| `users` | 参照 | `id = auth.uid()`（`role` はRPCだけが変更する） |
| `quizzes` | 参照・削除 | `owner_id = auth.uid()` |
| `questions` | 参照 | 親クイズの `owner_id = auth.uid()` |
| 上記以外 | **すべて禁止** | RLSを有効にしてポリシーを作らず、テーブル権限も剥奪する |

```sql
alter table questions enable row level security;
create policy questions_owner on questions for select to authenticated
  using (exists (select 1 from quizzes q
                 where q.id = quiz_id and q.owner_id = (select auth.uid())));

-- セッション関連テーブルの例
alter table session_questions enable row level security;
revoke all on session_questions from anon, authenticated;
```

## RPC
すべて `security definer`、`set search_path = ''` とし、`public` と `anon` から実行権限を剥奪して `authenticated` だけに許可する。各関数は最初に `auth.uid()` の役割を確認する。補助関数はAPIに公開しない `private` スキーマに置く。

| 関数 | 実行者 | 内容 |
|---|---|---|
| `get_host_status()` | 全員 | 司会者が確保済みか、自分が司会者か。`/host` が表示を決める |
| `claim_session_host()` | 全員 | 司会者がいないときだけ、呼び出したユーザーが司会者になる（`users.role = 'host'`）。復旧コードを返す |
| `claim_host(code)` | 全員 | 復旧コードで司会者の権限とクイズを引き継ぐ。元の司会者の `role` は `player` に戻る |
| `reissue_recovery_code()` | 司会者 | 復旧コードの再発行 |
| `save_quiz(quiz_id, title, questions)` | 全員（自分のクイズ） | 検証し、問題全体を1トランザクションで置き換える。出題順と最終問題は並び順から設定 |
| `set_session_quiz(quiz_id)` | 司会者 | `waiting` 中だけ、クイズを選び、問題を複製する。編集内容の反映にも使う |
| `reset_session()` | 司会者 | 参加者・回答・ピリオド・出題を消して `waiting` に戻す。クイズと司会者は維持し、参加用トークンを再発行する |
| `close_session()` | 司会者 | どの状態でも終了（`game_finished`）にする |
| `get_host_links()` | 司会者 | 参加用と公開端末用のトークンを返す |
| `join_session(nickname, token)` | 全員 | 参加。参加済みなら既存の参加情報を返す。トークンは必須 |
| `register_screen(token)` | 全員 | 公開端末として登録 |
| `show_question` / `start_answering` / `close_answering` / `reveal_result` / `finish_period` / `finish_game` | 司会者 | 状態遷移（[02](02-game-flow.md)） |
| `submit_answer(question_id, selected, client_elapsed_ms)` | 生存中の解答者 | 回答 |
| `get_session_state()` | 参加者・公開端末 | 段階に応じた公開情報 |
| `get_host_state()` | 司会者 | 問題リスト、参加者ごとの生存・失格・観戦、回答状況、計測差の大きい回答 |

司会者の判定は、`private.require_host()` が `users.role = 'host'` かつ `session_state.host_id = auth.uid()` を確認する。

## 段階ごとに返す値
`get_session_state` は値を隠すのではなく、**キー自体を返さない**。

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
Supabaseは匿名ユーザーを自動削除しない。クイズを持たない古い匿名ユーザーを定期的に削除する。単一セッションの結果は、次の `reset_session` まで残る。復旧できなくなるため、クイズを持つユーザーは対象から外す。
