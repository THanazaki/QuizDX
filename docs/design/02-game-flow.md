# 状態遷移・判定・タイム計測

## 状態遷移
締切後は、回答した人数だけを出し（`answer_count` は回答受付中から公開端末に出す）、分布は司会者が表示する。タイマーは `0` を表示する。

正解発表（`result`）では**正解だけ**を出す。失格者・押した順・チャンピオンは、司会者が `start_ranking` を押すまで端末に送らない（個人の○×は本人の端末に出る）。`start_ranking` のあと、最後の1人を除く最大10人を端末が1秒ごとに1人ずつ表示し、残りの1人は `reveal_ranking` で発表する。`ranking_pending` が true の間は、`show_question` と `finish_period` を拒否する。
- 最終問題以外（見出し「早押しワースト10」）: 正解者が2人以上のとき、正解者の中で最後に押した10人を**早い順**（上から下）に出す。最遅の1人は、司会者が `reveal_ranking` するまで端末に送らない。最遅の失格、それによるチャンピオン、生存人数、本人の生存表示も同様に伏せる。
- 最終問題（見出し「早押しベスト10」）: 正解者が1人以上のとき、最初に押した10人を**遅い順**に、**下から上へ**（10位側から1位へ）出す。最速の1人（チャンピオン）は、`reveal_ranking` まで送らない。

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> question_preview: show_question
  question_preview --> answering: start_answering
  answering --> answer_closed: close_answering（締切＋猶予の後。司会者端末が自動で要求）
  answer_closed --> showing_distribution: show_distribution（司会者が分布を表示）
  showing_distribution --> result: reveal_result（判定を確定）
  result --> result: start_ranking（押した順の表示。司会者）
  result --> result: reveal_ranking（最遅／最速の発表。司会者）
  result --> question_preview: show_question（ピリオド継続）
  result --> period_finished: finish_period（ピリオド終了条件を満たす）
  period_finished --> question_preview: show_question（次のピリオド）
  period_finished --> game_finished: finish_game（全ピリオド終了）
  game_finished --> [*]
```

### 共通の処理
遷移RPCは引数に `expected_version` を取る。
1. 司会者（`users.role = 'host'`）であることを確認し、`session_state`（`id = 1`）の行を `for update` でロックする。
2. `version` が `expected_version` と違えば何も変更せず、現在の状態を返す（連打・再送への対策）。
3. 遷移元の状態と条件を確認する。満たさなければエラーにする。
4. 更新して `version` を1増やす。トリガーが更新を通知する。

### 遷移ごとの条件と処理
| RPC | 条件 | 処理 |
|---|---|---|
| `show_question` | 未出題で、対象ピリオドの問題。参加者が1名以上 | `presented_at` を記録。ピリオドの1問目なら `period_entries` を全参加者分作成 |
| `start_answering` | － | `answering_started_at` と `deadline_at` を記録 |
| `close_answering` | 現在時刻 ≧ `deadline_at` ＋ `grace_ms` | － |
| `reveal_result` | 未判定 | 下記の判定を実行 |
| `finish_period` | 現在のピリオドに `ended_at` がある | － |
| `finish_game` | 全ピリオドに `ended_at` がある | `finished_at` を記録し、参加用トークンを無効にする |

- 対象ピリオドは、進行中なら現在のもの、終了後なら番号が次のもの。
- `close_answering` は司会者端末が締切後に自動で呼ぶ。端末が落ちていても `submit_answer` がサーバー時刻で締め切るため、公平性は保たれる。復帰した司会者端末が続きを呼ぶ。

## 判定
`reveal_result` のトランザクション内で一度だけ実行する（`private.judge_question`）。**先着順**は `response_time_ms`、`received_at`、`id` の順に比較する。

```text
生存者 = このピリオドで失格していない参加者
正解者 = 生存者のうち、選択の集合が正解の集合と完全に一致した人

回答した人の is_correct を設定
生存者のうち、不正解の人を wrong、未回答の人を no_answer で失格にする

最終問題の場合:
  champion = 正解者の先着1位（いなければ null）
  ピリオド終了
それ以外:
  正解者が0名 → champion = null、ピリオド終了
  正解者が1名 → champion = その人、ピリオド終了
  正解者が2名以上 →
    先着順で最後の1名を slowest で失格にする
    残りが1名なら champion = その人、ピリオド終了
    残りが2名以上ならピリオド継続
```

### 必須テスト
| ケース | 最終問題以外 | 最終問題 |
|---|---|---|
| 2名とも正解 | 遅い方が失格、早い方がチャンピオン | 早い方がチャンピオン |
| 3名とも正解 | 最遅1名が失格し、2名で継続 | 最速がチャンピオン |
| 1名だけ正解 | その人がチャンピオン（最遅失格なし） | その人がチャンピオン |
| 全員不正解 | チャンピオンなしで終了 | 同左 |
| 全員未回答 | チャンピオンなしで終了 | 同左 |
| 正解者の `response_time_ms` が同じ | サーバー受信が遅い方を最遅とする | サーバー受信が早い方がチャンピオン |

このほか、`reveal_result` の二重呼び出し、失格者の回答、同じ人の同時送信、次のピリオドでの復活を確認する。

## タイム計測
```mermaid
sequenceDiagram
  participant H as 司会者端末
  participant DB as DB
  participant P as 解答者端末
  H->>DB: start_answering
  Note over DB: answering_started_at を記録
  DB-->>P: 更新通知
  P->>DB: get_session_state
  DB-->>P: 選択肢、deadline_at、server_now
  Note over P: 選択肢の描画後に計測開始
  Note over P: タップで計測終了
  P->>DB: submit_answer(選択, client_elapsed_ms)
  Note over DB: received_at を記録、検証して保存
```

### 端末側
- 選択肢を描画した直後のフレーム（`requestAnimationFrame` を2回）で `performance.now()` を記録し、タップ時刻との差を四捨五入して送る。
- 起点はメモリだけに置く。リロードで失われた場合は `client_elapsed_ms` を `null` で送る。
- 残り時間は、端末の時計ではなく `deadline_at − server_now` を基準に表示する。0になったら入力を止める。
- 通信エラー時は、同じ計測値のまま猶予の終了まで再送する。登録済みなら、サーバーは最初の回答を返す。

### サーバー側（`submit_answer`）
1. 最初に `clock_timestamp()` で `received_at` を取る（ロック待ちの時間を含めないため）。
2. `session_state` を `for share` でロックする。回答どうしは並行でき、締切処理とは順番に実行される。
3. `answering` 状態、出題中の問題、生存者、選択肢の妥当性、`received_at ≦ deadline_at + grace_ms` を確認する。
4. `server_elapsed_ms = received_at − answering_started_at` を計算し、採用値を決める。

| `client_elapsed_ms` | 採用値 | `timing_source` |
|---|---|---|
| 0以上、制限時間以下、かつ `server_elapsed_ms` 以下 | 端末の計測値 | `client` |
| 欠落、負、制限時間超過、`server_elapsed_ms` より大きい | `server_elapsed_ms` | `server` |

5. 採用値が制限時間を超える場合は受け付けない。
6. `insert ... on conflict do nothing` で保存する。応答には正誤を含めない。

### 計測差の確認
`server_elapsed_ms − client_elapsed_ms` が1,500ミリ秒を超える回答は、司会者端末に印を付けて表示する。通信の遅れでも起こるため、自動では失格にしない。1,500ミリ秒は仮の値で、負荷試験の結果を見て調整する。

## 総合集計
```sql
select e.id, e.nickname,
       count(a.entry_id) as correct_count,
       coalesce(sum(a.response_time_ms), 0) as total_ms,
       rank() over (order by count(a.entry_id) desc, coalesce(sum(a.response_time_ms), 0)) as rank
from session_entries e
left join answers a on a.entry_id = e.id and a.is_correct
group by e.id, e.nickname;
```
`rank = 1` の全員を総合優勝とする（完全に同じなら同時優勝）。参加者全員を結果に含め、正解が0問の人は末尾の同順位とする（総合優勝の対象にはしない）。該当者がいなければ「総合優勝なし」と表示する。
