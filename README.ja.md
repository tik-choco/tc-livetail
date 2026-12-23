# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail はローカルの JSONL イベントログを追尾し、ペアリング済みのブラウザーに端から端まで暗号化して送ります。Rust CLI がファイルを読み、TypeScript ダッシュボードはワークベンチ形式で、タスクツリー、フローグラフ、チャットと依頼、ホストと利用枠の状況、プラン画面を表示します。通信には mistlib の `nostr_auto` シグナリングを使い、ダッシュボードは静的サイトとして配信できます。

## インストールとビルド

CLI には Unix 系 OS と Rust 1.89 以上、ダッシュボードには Node.js 22.13 以降の 22.x または 24 以降と npm が必要です。リポジトリのルートから実行します。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --manifest-path cli/Cargo.toml --locked
cargo install --path cli --locked

npm ci
npm run build
```

`mistlib-native` は **0.7.3-beta.6** のコミット `1ec92952ca7b674ef78fd3241bb151017876e747` に固定しており、SCTP パッチも同じリビジョンを使います。ダッシュボードは `@tik-choco/mistlib-web` **0.3.1-beta.5** と WASM の `@tik-choco/mistlib` **0.7.3-beta.6** の組み合わせです。この組み合わせでビルドするには、リポジトリに含まれるロックファイルを使います。

ビルドの出力先は `dist/` で、ベースパスは `/tc-livetail/` です。GitHub Pages に配置したら `https://tik-choco.github.io/tc-livetail/` を開きます。ライブ接続には HTTPS や localhost 上の HTTP など、ブラウザーのセキュアコンテキストが必要です。ローカルでは下記の開発手順で開けます。

## ログの追尾とペアリング

1 行に 1 個の JSON オブジェクトが入った通常ファイルを指定します。

```sh
livetail serve --file events.jsonl
```

`livetail serve --file events.jsonl --file changes.jsonl --file usage.jsonl` のように、複数ファイルを 1 つのストリームで追尾できます。複数入力の場合、拡張子を除いたファイル名を `file` に追加します。元のイベントに `file` がある場合は、入力元を `_file` に入れます。この情報は `--fields` の適用後に追加されます。初回履歴はイベント時刻順に統合され、履歴の上限は全入力に適用されます。

ペアリング済みのブラウザーから依頼を受け付けるには、`livetail serve --file events.jsonl --inbox requests.jsonl` で起動します。依頼は `--file` で指定した入力ファイルとは別の非公開 JSONL ファイルに追記されます。`--inbox` を省略すると受け付けません。共有リンクからは閲覧のみ可能です。

右下の丸いボタンでチャットを開きます。赤い数字は Bot の未読メッセージ数です。**Esc** で閉じても下書きと添付ファイルは残ります。**返信** は元のメッセージの一部を引用し、タスクがあればその会話に紐づけます。添付にはクリップのボタンを使います。計画画面では **目標を追加** から会話を始め、実現したいことをそのまま書くと、Bot が目標・成果指標・計画項目・タスクを整理して登録します。相談を続けたあとに登録するには、**ここまでの内容を計画に登録** を押します。

チャットには引用を含めて最大 30,000 文字入力できます。長文は番号付きの依頼に分けて順番に送り（最大 9 件）、ファイルは最後の依頼に添付します。途中で失敗した場合は、入力欄に残った内容をそのまま再送すると、失敗した箇所から再開します。計画画面のチャットも、Bot が長文に対応していれば 30,000 文字まで、未対応の間は 2,000 文字まで送れます。

画像や ZIP は入力欄への貼り付け、チャット内へのドロップ、または **添付** で追加できます。添付できないときは **添付** を押すと理由が表示されます。送信した画像はクリックで拡大できます。依頼 1 件につき最大 10 ファイル、既定で 1 ファイルあたり 25 MiB までです。CLI は同じ内容のファイルを `requests.jsonl.files/` に 1 度だけ保存し、メタデータと絶対パスを依頼の JSONL に記録します。`--attachments DIR` で非公開の保存先を、`--attachment-max-mb N` で 1 ファイルあたりの上限（MiB）を変更できます。詳しくは[添付ファイルの仕様](docs/protocol.md#request-attachments)をご覧ください。

イベントの例です。

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","task":"job-001","service":"export"}
```

タイムスタンプの既定フィールドは `timestamp` です。RFC 3339 文字列、または非負整数の Unix 時刻を指定できます。整数は 1,000 億未満なら秒、それ以上ならミリ秒として扱います。時刻が欠落しているか無効な場合、初回読み込みでは取得できればファイルの更新時刻を、それ以外では読み込み時刻を使います。`--fields type,task,service` で送るトップレベルのフィールドを絞れます。入れ子を含む文字列値の上限は `string_chars` で指定し、既定は 8192 文字です。`--max-string-chars 128` などで上書きできます。上限には、短縮した文字列の末尾に付く `…` も含まれます。時刻はフィールドを絞る前に読み取ります。

同じユーザーの別ターミナルで実行します。

```sh
livetail pair
```

1. ダッシュボードで **メニュー → 接続** を押し、CLI に出たコードを入力して **ホストを探す** を選びます。
2. 6 桁の確認値とフィンガープリントをターミナルとブラウザーで照合します。一致したらブラウザーで承認し、ターミナルで `y` を入力します。
3. ペアリング後にプライベートな配信が開きます。後日接続するには **メニュー → 接続** を押し、**ペアリング済みのホスト** からホストを選びます。

一覧に表示されたブラウザーの leaf DID を使って失効できます。

```sh
livetail peers list
livetail peers revoke '<browser-did>'
```

新しいペアには mistseed の Ed25519 の身元を使います。端末で `mistl key pair` を実行し、ブラウザーの **メニュー → 設定 → mistl とペアリング** で表示されたコードを入力して、端末で承認すると委任状を受け取れます。CLI はホストとのペアリング時に検証済みの root DID を表示し、`peers list` に記録します。`allow_roots` に登録した root の端末には信頼済みの表示が付きます。Livetail の確認値の照合と両端末での承認は引き続き必要です。同じオリジンにこのブラウザー DID の有効な委任状があれば、自動で使われます。既存ペアは元のブラウザー鍵で接続できます。

CLI とダッシュボードは同時に更新してください。旧版と新版では発見の名前空間が異なるため、互いを検出できません。同じオリジンのブラウザーでは、保存済みのペアと元の鍵が移行されます。

## 設定

`${XDG_CONFIG_HOME:-$HOME/.config}/livetail/` に `config.toml` を保存し、同じ設定ディレクトリで `livetail serve` を起動します。新規作成する場合は `mkdir -p -m 700 "${XDG_CONFIG_HOME:-$HOME/.config}/livetail"` で非公開のディレクトリを用意できます。

```toml
allow_roots = []
timestamp_field = "timestamp"
history_hours = 6
history_events = 10000
pair_seconds = 120
peer_days = 30
string_chars = 8192

view = '''
{
  "typeField": ["type", "action"],
  "time": "timestamp",
  "window": "6h",
  "entity": {
    "id": ["task", "runId"],
    "label": "title",
    "stages": [
      {"name": "queued", "on": ["enqueued"]},
      {"name": "working", "on": ["started"]},
      {"name": "review", "on": ["review_ready"]},
      {"name": "merging", "on": ["merge_started"], "title": {"en": "Merging", "ja": "マージ中", "zh": "合并中"}}
    ],
    "done": {"succeeded": ["merged"], "failed": ["failed"], "parked": ["parked"]},
    "staleAfterMinutes": 30,
    "expireAfterMinutes": 180
  }
}
'''
```

### ダッシュボードのビュー（スキーマ v2）

`view` は TOML の文字列に入れた JSON オブジェクトで、イベントをタスクにまとめる方法を指定します。画面のレイアウトは固定です。

- `typeField` はイベント種類のフィールドで、既定は `type` です。`["type", "action"]` のような配列では、明示的な JSON の `null` も含め、最初に存在する値を使います。`time` は RFC 3339 または Unix 時刻のフィールドで、既定は `at` です。値がないか無効な場合は CLI が付けた時刻を使います。
- `window` は初期表示期間です。`5m`、`30m`、`1h`、`6h`、`24h` を指定でき、省略時は `30m` です。ブラウザーに保存されたユーザーの選択が優先されます。
- `entity.id` は ID フィールドを優先順に並べたもので、既定は `task` です。最初に見つかった ID が新規タスクの識別子になります。複数の ID が同じイベントに含まれていれば、以前に別々に観測されたタスクでも関連付けます。ID の名前空間はフィールドごとに独立しています。
- `entity.label` はタスクのタイトルに使うフィールドで、既定は `name` です。空でない最新の値を使います。
- `entity.stages` に、各ステージに入るきっかけとなるイベントの種類を指定します。表示名の `title` は文字列か、`en`、`ja`、`zh` をキーにしたオブジェクトです。同じステージの連続イベントでは開始時刻を維持します。`done` は終了結果ごとにイベント種類を指定して現在のステージを閉じ、ステージの定義より優先します。ステージが複数あり、成功せずに終わった実行が同じ ID で最初のステージに戻ると、再開したものとして進行中に戻します。別々の実行には固有の ID を使ってください。イベント時刻順で処理し、同時刻の場合は受信順を使います。
- 進行中のタスクが `entity.staleAfterMinutes` 以上同じステージにとどまると、問題の一覧に表示します。既定は 30 分です。
- `entity.expireAfterMinutes` の間、関連イベントが届かない進行中タスクは `lost` として終了します。関連イベントが届くたびに期限は延びます。後から終了イベントが届いた場合は、その結果と終了時刻を使います。

`stages` と `done` を省略すると、`queued`、`started`、`verifying`、`publishing`、`done`、`failed` などの組み込みのイベント種類を使います。ダッシュボードは `panels`、`layout`、`entity.detail`、`entity.actor`、`entity.flags`、`entity.measures` を無視します。

タスクツリーは `owner/name` 形式の `repo` でタスクをリポジトリごとにまとめ、ワーカーも表示します。中央の画面は、フローグラフ、選択したタスクのステージとイベント、記録（タイムライン、問題、コスト、最近のイベント）を切り替えます。ツリーで組織を選ぶと全体チャット、リポジトリを選ぶとそのリポジトリ宛てのチャットが開きます。タスクを選ぶと工程と会話、ワーカーを選ぶと詳細と親タスクの会話が開きます。チャットの履歴から会話を切り替え、以前のメッセージも読み込めます。**リリース** では直近の main 反映・デプロイ以降に develop に push した終了タスクを確認し、マージとデプロイを依頼できます。プラン画面（`?screen=plan`）にはロードマップとプランのチャットがあります。依頼やプランの変更を送るには、ペアリング済みのブラウザーと `--inbox` が必要です。

右上のタブから評価（`?screen=review`）と組織（`?screen=org`）にも切り替えられます。評価では、選んだアプリの公開ページ（main）を自動で表示します。Bot に `develop` の起動設定があれば、**起動** を押すと起動後の画面に替わります。組織の **改善** では、直近の失敗から直したい問題を選び、原因の調査と修正をまとめて 1 件の依頼として送れます。PC ではパネルやウィンドウの端をドラッグするか、端のつまみにフォーカスして矢印キーでサイズを変更します。ダブルクリックで元に戻ります。タスク欄は見出しで折りたたみ、左右に移動できます。パネルのサイズと配置はブラウザーに保存されます。**自動** を押すと、実行中のタスクとワーカーの内訳をエージェント別・モデル別に確認できます。

これらの画面はイベントの決まったフィールドも読み取ります。たとえば `model` と `branch` はタスクの情報になり、`kind`、`costUsd`、`turns` を持ち `type` のないイベントは利用量の記録になります。`type` が `log`、`worker`、`step`、`message` のイベントはタスクの活動とチャット、`host` と `quota` は状況表示、`plan` はプラン画面に使います。

稼働中の CLI は約 2 秒ごとに `config.toml` を確認します。有効なビューに変更すると、接続中のブラウザーが保持済みのイベントを再処理します。無効な変更はログに記録し、最後に有効だったビューを使い続けます。他の CLI 設定は再起動時に反映されます。

`--fields` を指定する場合は、ID、種類、時刻、ラベルに加え、ダッシュボードが読み取るフィールドの最上位キーを含めてください。上の例では、タスクと利用量のイベントには `--fields timestamp,type,action,task,runId,title,repo,name,model,branch,stage,kind,result,costUsd,turns,failure` を指定できます。活動、状況、プランのイベントには、それぞれのキーも必要です。`history_hours` は初回接続と再接続時の履歴の範囲を制限します。ダッシュボードで使う表示期間以上の履歴を残してください。`history_hours = 0` にすると、初回読み込み時に既存の内容をスキップします。

CLI とブラウザーは、設定やリレー一覧にある localhost のリレーを先に試します。localhost のリレーがない場合や接続できない場合は、公開リレーを使います。両端で使う公開の発見設定は `tik-choco-v1` と `tik-choco-public-v1` です。

## ダッシュボードの開発

```sh
npm ci
npm run dev
```

`http://localhost:5173/tc-livetail/?demo` を開くと、複数のリポジトリにまたがる架空のタスクとワーカー、プランのチャット、利用枠とホストの状況をワークベンチで確認できます。デモでは **メニュー → JSONL 読込** やチャット外へのドロップでローカルの JSONL も読み込めます。読み込んだファイルには既定のビュー設定を使います。UI の変更は開発中に Vite が反映します。ライブ接続には `http://localhost:5173/tc-livetail/` を開きます。**メニュー → 設定** で英語、日本語、簡体字中国語を選べます。テーマボタンは自動（OS に追従）、ダーク、ライトの順で切り替わります。設定は保存され、動きの軽減には OS の設定が適用されます。

## テスト

リポジトリのルートから実行します。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path cli/Cargo.toml --locked
npm run typecheck
npm run lint
npm test
npm run build
```

Cargo が `PATH` にある場合、プロトコルテストは Rust の fixture からベクトルを生成し、mistl の委任状付きのブラウザー証明を含む双方向の相互運用を確認します。Cargo がなくてもダッシュボードのテストは実行できます。CI と同様に Rust との相互運用テストを必須にするには、`LIVETAIL_REQUIRE_RUST=1 npm test` を実行します。

[Playwright の確認スクリプト](scripts/smoke.mjs)は、新しい Chromium プロファイルを使います。上記の手順で Vite を起動し、リポジトリのルートから CLI をビルドしてブラウザー用のツールを一時ディレクトリに入れます。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --manifest-path cli/Cargo.toml --locked
smoke_deps=$(mktemp -d)
npm install --prefix "$smoke_deps" --no-save playwright-core
"$smoke_deps/node_modules/.bin/playwright-core" install chromium
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs live
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs demo
```

ライブ試験は独立した設定と架空のログで CLI を起動し、ペアリング情報を照合して、追記したイベントの表示を確認します。どちらのモードも第 2 引数でダッシュボード URL を指定できます。デモ確認では第 3 引数で保存先を指定でき、既定ではシステムの一時ディレクトリに `livetail-demo.png` を保存します。

## セキュリティ

- ペアリングコードは秘密にし、確認値とフィンガープリントを照合してから承認します。ブラウザーの身元とペア情報はプロファイルごとに保存されます。
- 信頼できるダッシュボードを開いてください。同じオリジンで動くコードはペア情報にアクセスでき、ブラウザーの署名鍵も使えます。mistseed は新しい身元を抽出可能な PKCS#8 形式で localStorage に保存します。同じオリジンのスクリプトやブラウザープロファイルのコピーから鍵を取り出せます。
- 受信者に共有できるフィールドを指定してください。ペアを失効させると以降の認証を止められます。受信済みのデータは受信者が保持できます。
- Nostr リレーは検出とシグナリングに関与します。端から端までの暗号化は Livetail メッセージの中身を保護します。接続のメタデータや配信の可用性には別の制約があります。

ハンドシェイク、セッションの動作、脅威モデルは [Protocol v1](docs/protocol.md) にまとめています。ライセンスは [MPL 2.0](LICENSE) です。
