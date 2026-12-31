# 並べ替えクイズ（ボーナス）と複数正解（案→確定）

2026-12-31 に、司会者の回答（ボーナス問題として成績に含めない／チャンピオンなしなら出さない／1番目→2番目→3・4番目の3回／他の正解者は回答順に表示）を反映した設計。

## 1. 複数正解（ピリオドの問題）
- `questions.multiple` / `session_questions.multiple`。4択系で `true` のとき、正解は複数（2つ以上）にできる。`multiple` は選択肢と同じ段階（`answering`）から端末へ送る。**正解の個数は送らない**（個数のヒントになるため、「正解をすべて選んで回答」とだけ表示する）。
- 判定は集合の完全一致。**正解をすべて選ばなければ失格**、余計な選択肢を選んでも失格。
- 回答はタップで選び、最後の「回答する」ボタンで送信する。**最速・最遅の判定は、この最後のボタンを押した時刻**（`performance.now()` の計測とサーバー検証は従来どおり）。
- 正解の後決め（`correct_unset`）も、`multiple` なら司会者が複数選べる。

## 2. 並べ替えクイズ（ボーナス）
- 各ピリオドの**最終問題の後**に、1問だけ置ける（`kind = 'order'`、ピリオドの最後。最終問題は、その手前の4択系の最後の問題）。
- 出題の条件: ピリオドの最終問題が終わり（押した順の発表も完了）、**チャンピオンがいる**こと。チャンピオンなしのピリオドでは出せない。司会者が問題リストから出題する（出さずに `finish_period` してもよい）。
- **全員参加**: 生存・失格・観戦にかかわらず、エントリー済みの全員が回答できる。
- **成績に含めない**: 生存・失格、チャンピオン、総合成績（正解数・合計時間）に影響しない。`private.final_result` と総合順位から除外する。
- 状態は `question_preview → answering → answer_closed` までは通常どおり。分布は出さない。
  1. `answer_closed → showing_distribution`（司会者の「ピリオドチャンピオンの答えを表示」）: **チャンピオンの答え**を公開端末へ出す。
  2. `showing_distribution → result`（正解発表）: 判定（`is_correct`）だけ行い、正解の順番はまだ送らない。
  3. `reveal_order_step`（司会者）: **1番目 → 2番目 → 3・4番目（残り）** の順に、正解の先頭から公開する。選択肢が2つなら2回、3つ以上は3回。公開していない部分は端末へ送らない。
  4. チャンピオンが不正解（未回答含む）のとき、正解の公開が終わってから、司会者の操作（`reveal_order_winners`）で**ほかの正解者全員**を公開端末へ出す。並びは回答した順。時間による順位付けはせず、時間切れ（締切後の回答は受け付けない）だけを判定に使う。
- `bonus_pending` の間（`result` で正解の公開が終わるまで）は `finish_period` を拒否する。
- 作成画面: 最終問題の後ろに「並べ替え（ボーナス）」を付ける。ピリオドの最後の1問だけ。

## 3. DB の追加
- `session_state.bonus_pending`, `order_step`, `order_winners_shown`。`reset_session` / `close_session` で初期化。
- RPC: `reveal_order_step(version)`, `reveal_order_winners(version)`。`show_question` はボーナス問題を `result`（ピリオド終了後）から出題できるように拡張。
- `get_session_state` / `get_host_state`: ボーナス問題では、`distribution` の代わりに `champion_answer`、公開段階に応じた `correct_answers`（先頭から）、`order_step`、`order_winners` を返す。
