# 04 単一セッション化（ルーム制度の廃止）

ルームを廃止し、ホスト1人・セッション1つの運用にする。本書は実装前の整理で、確認後に段階的に実装する。
**CLAUDE.md の「ルーム管理」「画面ごとのアクセス権限」「主なテーブル」は、実装の完了時に本書に合わせて更新する。**

## 1. 方針と決めること

| 項目 | 方針 |
|---|---|
| ルーティング | `/host` `/screen` `/play` のみ。`/rooms/*` `/host/rooms/new` と公開ルーム一覧、`/join` の `roomId` を廃止 |
| 状態 | 固定1行 `session_state`（`id = 1`、`check (id = 1)`）。`rooms` を置き換える |
| 参加 | `session_entries`（`room_entries` の後継、`room_id` なし）。ニックネームは全体で一意 |
| ホスト | `session_state.host_id` の1人だけが `/host` を操作できる（決めること A） |
| リセット | `/host` から、エントリー・回答・進行状態を初期化する |
| QR | `/play` 固定（`/play?token=…`）。復帰先も `/play` |
| Realtime | 通知先を `session_state` の行（`id = 1`）に揃える（決めること B） |

### 決めること
- **A. ホストの指定**: 現状に `role` という概念はない。候補は次のとおり。
  1. `session_state.host_id`（匿名ユーザーID）。最初に `/host` を開いた人が確保し、以降は復旧コードで引き継ぐ。**推奨**
  2. `users.role = 'host'` を追加し、復旧コードを入力した人に付与する。ホスト権限が人に紐づくため、外部アカウント連携の拡張と相性がよい。
  3. 環境変数で指定。匿名IDは端末ごとに変わるため不向き。
- **B. Realtime**: 現状は秘匿データを通知に含めないため、DBトリガーが版番号だけをプライベートなbroadcastで送る。`postgres_changes`（`session_state` の `id=eq.1`）を使うと、100人分のRLS評価が変更のたびに走り、負荷が増える。**推奨は、broadcastの話題を `session_state:1` に固定する方式**。行の `version` の更新を契機にする点は同じ。
- 既存ルームのデータは移行せず破棄する（開発中のため）。

## 2. DB変更（新規マイグレーション `20261231000001_single_session.sql`）
既存の7本は書き換えず、新規で変換する。

| 現在 | 変更後 |
|---|---|
| `rooms` | `session_state`（`id int primary key check (id = 1)`）。`is_public` `archived_at` `title` を削除。`host_id` `quiz_id` `status` `current_*` `grace_ms` `version` `last_active_at` `finished_at` は維持。初期行を挿入 |
| `room_secrets` | `session_secrets`（`id = 1`）。`join_token` `screen_token` 復旧コード関連は維持 |
| `room_viewers` | `session_viewers (user_id primary key)` |
| `room_entries` | `session_entries`。`room_id` を削除し、`unique (user_id)` と `unique (lower(nickname))` に変更 |
| `periods` | `room_id` を削除。`unique (period_number)` |
| `room_questions` | `session_questions`。`room_id` を削除 |
| `period_entries` `answers` | 参照先の改名のみ |
| `room_status` 型 | `session_status` に改名 |

### RPCの変更（`p_room_id` を全廃）
- **削除**: `create_room` `list_public_rooms` `list_my_rooms` `list_joined_rooms` `close_room` `archive_room` `delete_room` `resync_room_questions`
- **改名・引数削減**: `join_room`→`join_session(p_nickname, p_token)`、`get_room_state`→`get_session_state`、`get_host_state` `show_question` `start_answering` `close_answering` `reveal_result` `finish_period` `finish_game` `register_screen` `get_host_links` `reissue_recovery_code` `claim_host`
- **新規**:
  - `reset_session()`: ホストのみ。`session_entries`（`period_entries` `answers` も連鎖削除）、`periods`、`session_questions` を消し、`status = 'waiting'`、`version + 1`。クイズ選択と `join_token` `screen_token` は維持（掲示済みのQRを無効にしないため）。
  - `set_session_quiz(p_quiz_id)`: `waiting` のときだけ、クイズを選んで問題をコピーする（`create_room` と `resync_room_questions` の代替）。
  - `claim_session_host()`: 初回のホスト確保（決めること A の案1の場合）。
- `private.require_host()` は引数なしで `session_state.host_id = auth.uid()` を検査する。
- トリガー `notify_room_changed` / `touch_room` / `notify_room_deleted` は、話題を固定にして `notify_session_changed` に統合。`can_receive_topic` は固定の話題だけを許可する。
- 状態遷移・秘匿データの段階公開・判定ロジックは変えない（`room_id` の除去のみ）。`game_finished` 後は `reset_session` で `waiting` に戻す。

## 3. 影響ファイル

| 区分 | ファイル |
|---|---|
| DB | `supabase/migrations/`（新規1本） |
| ルーティング | `src/app/rooms/[id]/{host,play,screen}/page.tsx` → `src/app/{host,play,screen}/page.tsx`。削除: `src/app/host/rooms/new`、`src/app/join` は `roomId` なしに変更、`src/app/page.tsx`（一覧を廃止し役割の入口に） |
| lib | `types.ts`（`room_id` `HostRoom` `PublicRoom` 削除）、`use-room-state.ts`→`use-session-state.ts`（購読先の固定）、`next-path.ts`（`/play` のみ許可） |
| 画面 | `host-panel` `host-controls` `host-lists` `connect-links` `recovery-code` `recover-form` `quiz-list` `play-view` `play-question` `screen-view` `screen-question` `join-form` `join-qr` `demo-player` を `roomId` なしに。削除: `new-room` `host-rooms` `public-rooms` `resume-rooms`。`/host` にリセット操作を追加 |
| スクリプト・テスト | `scripts/demo.mts` `src/lib/demo.ts` `tests/{helpers,flow,rooms,next-path}.test.ts`（`rooms.test`→`session.test`）、`tests/e2e/*`、`tests/load/run.mts` |
| 文書 | `docs/design/01〜03` `docs/sync-check.md` `README.md` `CLAUDE.md` |

## 4. 実装の順序（各段階でコミット）
1. 本書（この文書）
2. マイグレーションとDBテスト（`session.test.ts`）
3. 型・フック・`next-path`（`/play` 固定、リロード後の復元）
4. ルーティングと3画面、`/host` のリセット操作
5. デモ・負荷試験・E2E
6. 設計書と CLAUDE.md の更新
7. 検証: `npm run lint` `npm run test` `npm run test:e2e`。`/screen` と `/play` をリロードして状態が復元されることを確認する

## 5. リスク
- 全RPCが1行をロックするため、100人の同時回答は行ロックの待ちになる。回答は `submit_answer` で `session_questions` を軸にしており、`session_state` は共有ロックで足りるか、負荷試験で確認する。
- `reset_session` は破壊的な操作。確認ダイアログと、`game_finished` 以外では二段階の確認を設ける。
- 匿名ユーザーが1ブラウザ1IDのため、ホスト権限を失った場合の復旧コードは必須。
