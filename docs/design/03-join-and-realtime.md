# QR参加・復帰とRealtime

## 画面
| パス | 用途 |
|---|---|
| `/` | 解答者・司会者の入口 |
| `/join?next=...` | ニックネーム入力 |
| `/host/quizzes` | クイズの作成・編集 |
| `/host` | 司会者操作端末。司会者の確保・復旧コードでの引き継ぎ・クイズの選択・リセットもここで行う |
| `/screen`, `/play` | 公開端末と解答者端末の画面 |

## QR参加と復帰
```mermaid
sequenceDiagram
  participant P as スマホ
  participant A as Next.js
  participant S as Supabase
  P->>A: QRから /play?token=T
  P->>S: セッションと参加状態を確認
  alt 参加済み
    S-->>P: 現在の状態を表示
  else 未参加
    P->>A: /join?next=（元のパスとtoken）
    Note over P: ニックネームを入力
    opt セッションなし
      P->>S: signInAnonymously
    end
    P->>S: join_session(nickname, T)
    P->>A: next に復帰
    Note over P: 参加確認後、URLからtokenを消す
  end
```

- `next` は `/play` と `token` だけを許可する。外部URL、`//` で始まる値、ほかのパスは拒否し、参加画面にエラーを出す。
- 匿名サインインは、既存のセッションがない場合だけ**ブラウザから**実行する。送信中はボタンを無効にし、ユーザーの二重作成を防ぐ。
- 回数制限（429）のときは「混み合っています」と表示し、間隔を空けて再試行する。
- 名前の重複、無効なトークン、終了したセッションには、それぞれ専用のメッセージを出す。
- 司会者は解答者として参加できない。同じブラウザで `/host` と `/play` を開くと同じユーザーになるため、動作確認では別のブラウザを使う。
- QRのURLは `NEXT_PUBLIC_APP_URL`、なければ `window.location.origin` から作る。
- `Referrer-Policy: no-referrer` を設定し、トークンを外部へ漏らさない。

### セッション
- `@supabase/ssr` を使い、セッションをCookieに保存する。ユーザーごとの画面は動的に描画し、キャッシュしない（別の人の情報が表示される事故を防ぐ）。
- プライベートブラウズや、アプリ内ブラウザからSafari / Chromeへ移った場合は、参加状態を引き継げない。参加画面に「SafariまたはChromeで開いてください」と案内する。

## 公開端末
1. 司会者端末に `/screen?token=S` を開くリンクを表示する。QRには含めない。
2. 開いた端末は、必要なら匿名サインインし、`register_screen` で登録する。
3. 登録後はURLからトークンを消す。投影画面にURLが映る場合の対策でもある。

## 司会者の復旧
- 司会者を確保したとき（`claim_session_host`）に、16文字（80bit）の復旧コードを**一度だけ**表示する。控えたことを確認してから次へ進む。
- DBにはSHA-256のハッシュだけを保存する。十分に長い乱数なので、総当たりは現実的でない。
- `claim_host` に成功すると、元の司会者の全クイズと司会者の権限（`users.role = 'host'`、`session_state.host_id`）を新しいユーザーへ移す。元の端末は `role` が `player` に戻り、操作権限を失う。使用済みのコードは無効にし、新しいコードを発行する。
- 引き継ぐユーザーが解答者として参加している場合は拒否する。
- 失敗は1時間10回まで。例外を投げると失敗回数も巻き戻るため、失敗は戻り値で返す。
- コードは全データの鍵になるため、公開端末には絶対に表示しない。

## Realtime
通知は、DBから `realtime.send()` で非公開チャンネルに送る。クライアントからの送信は許可しない。

```sql
create function private.notify_session_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    jsonb_build_object('version', new.version),
    'changed', 'session_state:1', true);
  return null;
end $$;

create trigger session_changed after update of version on session_state
for each row execute function private.notify_session_changed();

-- 司会者、参加者、公開端末だけが受信できる
create policy session_members_receive on realtime.messages
for select to authenticated
using (extension = 'broadcast'
       and private.can_receive_topic((select realtime.topic())));
```
`private.can_receive_topic` は、トピックが固定の `session_state:1` で、本人が司会者・参加者・公開端末のいずれかである場合だけ `true` を返す `security definer` 関数とする。

購読先を `postgres_changes`（`session_state` の `id=eq.1`）にしないのは、変更のたびに100人分のRLS評価が走るためと、通知に行の内容を載せないため。話題名が `session_state:1` なのは、対象の行（`id = 1`）と対応させるため。

### 状態の取得
| きっかけ | 動作 |
|---|---|
| 初回表示、購読の完了 | 取得。購読完了後にも取ることで、その間の更新を逃さない |
| 通知の受信 | 手元の `version` より新しければ取得 |
| 再接続、画面の再表示、`online` イベント | 取得 |
| 10秒ごと（端末ごとに時間をずらす） | 取得。通知が欠落した場合の保険 |
| 司会者端末の `answering` 中 | 1秒ごとに回答状況を取得 |
| `waiting` 中の参加人数 | 司会者端末と公開端末だけ3秒ごとに取得 |

`reset_session` で参加者のエントリーを消すと、その参加者は受信権限を失うため通知が届かない。参加者は、10秒ごとの定期取得で `not_member` を検知して参加画面へ戻る。公開端末と司会者には通知が届く。
参加人数と回答は版番号を変えないため通知せず、上の表の定期取得で反映する（100人全員への通知を増やさないため）。

取得結果は `version` が手元より古ければ捨てる（応答の順序が入れ替わる場合への対策）。`version` が変わらない参加人数や回答状況は、最後に要求した応答だけを採用する。接続が切れている間は、画面に「再接続中」と表示する。

## 実機と負荷の確認
- iOS Safari / Android Chrome: QRからの参加、リロード、画面ロックからの復帰、Wi-Fiとモバイル回線の切り替え
- 100人が60秒以内に参加し、同時に回答する。回答数が送信数と一致し、二重登録がないこと
- 通知から選択肢の表示までの時間、`submit_answer` の応答時間、計測差の分布を記録する
