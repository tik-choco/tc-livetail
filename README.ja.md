# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail はローカルの JSONL イベントログを追尾し、ペアリング済みのブラウザーに端から端まで暗号化して送ります。Rust CLI がファイルを読み、TypeScript ダッシュボードが進行中のジョブと現在のステージ、所要時間、イベントの発生数、最近のイベントを表示します。通信には mistlib の `nostr_auto` シグナリングを使い、ダッシュボードは静的サイトとして配信できます。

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

画像や ZIP などのファイルを貼り付け、ドラッグ＆ドロップ、または添付ボタンで追加できます。依頼 1 件につき最大 10 ファイル、既定で 1 ファイルあたり 25 MiB までです。CLI は同じ内容のファイルを `requests.jsonl.files/` に 1 度だけ保存し、メタデータと絶対パスを依頼の JSONL に記録します。`--attachments DIR` で非公開の保存先を、`--attachment-max-mb N` で 1 ファイルあたりの上限（MiB）を変更できます。詳しくは[添付ファイルの仕様](docs/protocol.md#request-attachments)をご覧ください。

イベントの例です。

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","id":"job-001","service":"export"}
```

タイムスタンプの既定フィールドは `timestamp` です。RFC 3339 文字列、または非負整数の Unix 時刻を指定できます。整数は 1,000 億未満なら秒、それ以上ならミリ秒として扱います。時刻が欠落しているか無効な場合、初回読み込みでは取得できればファイルの更新時刻を、それ以外では読み込み時刻を使います。`--fields type,id,service` で送るトップレベルのフィールドを絞れます。入れ子を含む文字列値の上限は `string_chars` で指定し、既定は 8192 文字です。`--max-string-chars 128` などで上書きできます。上限には、短縮した文字列の末尾に付く `…` も含まれます。時刻はフィールドを絞る前に読み取ります。

同じユーザーの別ターミナルで実行します。

```sh
livetail pair
```

1. ダッシュボードで **Connect** を押し、CLI に出たコードを入力して **Find host** を選びます。
2. 6 桁の確認値とフィンガープリントをターミナルとブラウザーで照合します。一致したらブラウザーで承認し、ターミナルで `y` を入力します。
3. ペアリング後にプライベートな配信が開きます。後日接続するには **Connect** を押し、**Paired hosts** からホストを選びます。

一覧に表示されたブラウザーの leaf DID を使って失効できます。

```sh
livetail peers list
livetail peers revoke '<browser-did>'
```

新しいペアには mistseed の Ed25519 の身元を使います。端末で `mistl key pair` を実行し、ブラウザーの **設定 → mistl とペアリング** で表示されたコードを入力して、端末で承認すると委任状を受け取れます。CLI はホストとのペアリング時に検証済みの root DID を表示し、`peers list` に記録します。`allow_roots` に登録した root の端末には信頼済みの表示が付きます。Livetail の確認値の照合と両端末での承認は引き続き必要です。同じオリジンにこのブラウザー DID の有効な委任状があれば、自動で使われます。既存ペアは元のブラウザー鍵で接続できます。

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
  "typeField": "type",
  "time": "timestamp",
  "window": "6h",
  "entity": {
    "id": ["jobId", "runId"],
    "label": "title",
    "fields": ["repo", "pipeline"],
    "stages": [
      {"name": "queued", "on": ["enqueued"]},
      {"name": "running", "on": ["started"]},
      {"name": "review", "on": ["review_ready"]},
      {"name": "merging", "on": ["merge_started"]}
    ],
    "done": {"succeeded": ["merged"], "failed": ["failed"], "parked": ["parked"]},
    "staleAfterMinutes": 30
  },
  "panels": [
    {"kind": "active", "columns": ["label", "stage", "repo", "elapsed", "total"], "sort": "elapsed"},
    {"kind": "stages"},
    {"kind": "timeline", "laneBy": "repo", "hours": 6},
    {"kind": "rate", "by": "type", "bucketMinutes": 5},
    {"kind": "breakdown", "by": "error.category", "filter": {"type": ["failed"]}, "top": 10},
    {"kind": "latest", "columns": ["at", "type", "repo", "title"]}
  ]
}
'''
```

### ダッシュボードのビュー（スキーマ v2）

`view` は TOML の文字列に入れた JSON オブジェクトです。パネルは配列の順番で表示されます。`title` は文字列か `en`、`ja`、`zh` をキーにしたオブジェクトで指定できます。現在の言語、英語、指定済みの他の言語の順に選び、省略時は既定タイトルを表示します。有効なパネル指定がなければ標準レイアウトを使います。旧形式の `groupBy`、`duration`、`failures` は既定値に反映されます。

- `typeField` はイベント種類のフィールドで、既定は `type` です。`["type", "action"]` のような配列では、最初に存在する値を使います。`time` には RFC 3339 または Unix 時刻のフィールドを指定できます。値がないか無効な場合は CLI が付けた時刻を使います。
- `window` はダッシュボードの初期表示期間です。`5m`、`30m`、`1h`、`6h`、`24h` を指定でき、省略時は `30m` です。ブラウザーに保存されたユーザーの選択が優先されます。
- `entity.id` は ID フィールドを優先順に並べたものです。最初に見つかった ID が新規ジョブの識別子になります。複数の ID が同じイベントに含まれていれば、以前に別々に観測されたジョブでも関連付けられます。ID の名前空間はフィールドごとに独立しています。`label` と `fields` には空でない最新の値を使います。
- `entity.stages` に、各ステージに入るきっかけとなるイベントの種類を指定します。ステージの表示名は `title` で指定でき、パネルと同様に文字列または言語別のオブジェクトが使えます。同じステージの連続イベントでは開始時刻を維持します。`done` は終了結果ごとにイベント種類を指定し、ステージの定義より優先します。別々の実行には固有の ID を使ってください。イベント時刻順で処理し、同時刻の場合は受信順を使います。
- `active` は保持している履歴中の進行中ジョブを表示します。`columns` と `sort` を指定できます。組み込み列は `id`、`label`、`stage`、`elapsed`（現在のステージ）、`total`（最初のステージから）、`entered` です。現在のステージが `staleAfterMinutes` に達したジョブには停滞の可能性を表示します。
- `stages` はステージごとの進行中件数と最長経過時間、および選択期間内に終了したステージの訪問数・中央値・90 パーセンタイルを表示します。進行中件数と最長経過時間の積が最大のステージをボトルネックとして強調します。
- `graph` は、進行中のジョブと選択期間内に終了した直近のジョブがたどったステージを表示します。`{"kind":"graph","groupBy":"repo","recent":8}` の例ではリポジトリ名を表示し、終了したジョブは最大 8 件まで表示します。`groupBy` と `recent` はどちらも省略でき、`recent` に指定できる件数は 1〜50 件です。
- `timeline` は `hours` で指定した期間に、ジョブのバーを `laneBy` の値ごとにまとめます。各区間にフォーカスするかポインターを合わせると詳細が表示されます。
- `rate` は `by` で分類したイベント数を `bucketMinutes` 分ごとに計測します。`breakdown` は `by` の上位 `top` 件を表示します。`latest` は検索と `columns` に対応します。`at` は適用された時刻、`type` はイベント種類、`data` は転送イベントの全体です。
- イベントを扱う 3 種類のパネルは選択期間に従います。`filter` は `{フィールド: [許可する値]}` とし、フィールド間は AND、同じフィールド内は型も含めた値の一致で判定します。イベントフィールドにはドット区切りのパスを使えます。`type` は `typeField` の参照として使えます。
- ジョブの行やタイムラインの区間を選択すると、ステージ履歴、ID の別名、計測値、複数の入力にまたがる関連イベントを詳細パネルで確認できます。詳細ではイベントの JSON や HTTP/HTTPS のリンクも確認できます。`entity.detail.fields` で概要のフィールドと順番を指定できます。
- `entity.actor` に `["family", "model", "effort", "role"]` のようなフィールドを指定すると、実行担当の情報が進行中の行と詳細に表示されます。イベントに `repo` も記録し、`active.columns` に加えると、どのリポジトリでどのエージェントとモデルが実行中かを確認できます。
- `entity.flags` はローカライズ可能な `title` とイベントの `filter` をフラグごとに指定します。いずれかの関連イベントが条件に一致するとフラグが付きます。`active.columns` の `flags` で専用列を追加できます。`outcomes` と `kpi` は `"by": "flag:reviewed"` でフラグの有無を比較し、`"filter": {"flag:reviewed": [true]}` で絞り込めます。
- `kpi.tiles` は `successRate`、`closed`、`medianDuration`、`measurePerSuccess`、`eventCount` を `metric` に指定でき、直前の同じ長さの期間と比較します。各タイルは `better` に `higher` または `lower` を指定できます。設定例は[英語版の設定](README.md#configuration)を参照してください。
- `entity.measures` に `{"tokens":"total"}` のように指定すると、関連付けられた全イベントから数値を合計します。`active` の列や `timeline` の詳細に指標を表示できます。`rate` と `breakdown` の `sum` には合計対象の数値フィールドを指定します。
- `entity.expireAfterMinutes` の間、関連イベントが届かないジョブは `lost` になります。`stages` の集計には件数がある結果を表示します。`outcomes` は `by` で指定したグループを 1 行ずつ表示し、全グループで 0 件の結果列を省きます。分類値がないグループは最後に表示します。各指標には総量、成功したジョブの平均、失敗・保留・終了記録なしのジョブの合計を表示します。
- `versions` は初回観測が新しい順に、観測時刻、変更、メモ、件数、成功率、所要時間、成功 1 件あたりの指標と主な失敗原因を表示します。7 文字以上の接頭辞で長い ID を一意に特定できる場合は同じバージョンにまとめます。メモは注釈として扱い、変更イベントは観測時刻に含めます。`timeline` で `versionMarks: true` を指定すると、初回観測と変更の目印が表示されます。設定例は [英語版](README.md#configuration) を参照してください。

稼働中の CLI は約 2 秒ごとに `config.toml` を確認します。有効なビューに変更すると、接続中のブラウザーが保持済みのイベントを再処理します。無効な変更はログに記録し、最後に有効だったビューを使い続けます。他の CLI 設定は再起動時に反映されます。

`--fields` を指定する場合は ID、種類、時刻、ラベル、表示やフィルターで使うフィールドの最上位キーを含めてください。上の例では `--fields timestamp,type,jobId,runId,title,repo,pipeline,error` です。`history_hours` は初回接続と再接続時の履歴の範囲を制限します。`history_hours = 0` にすると、初回読み込み時に既存の内容をスキップします。

CLI とブラウザーは、設定やリレー一覧にある localhost のリレーを先に試します。localhost のリレーがない場合や接続できない場合は、公開リレーを使います。両端で使う公開の発見設定は `tik-choco-v1` と `tik-choco-public-v1` です。

## ダッシュボードの開発

```sh
npm ci
npm run dev
```

`http://localhost:5173/tc-livetail/?demo` を開くと、同梱の架空イベントを使って UI を調整できます。デモでは **Load JSONL** やドラッグ＆ドロップでローカルの JSONL も読み込めます。UI の変更は開発中に Vite が反映します。ライブ接続には `http://localhost:5173/tc-livetail/` を開きます。**設定** で英語、日本語、簡体字中国語と、ライトまたはダークのテーマを選べます。設定は保存され、動きの軽減には OS の設定が適用されます。

`http://localhost:5173/tc-livetail/?demo#entity=job-012` でサンプルジョブの詳細を直接開けます。履歴が読み込まれると詳細が表示されます。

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
