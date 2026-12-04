# Livetail

[English](README.md)

Livetail はローカルの JSONL イベントログを追尾し、ペアリング済みのブラウザーに端から端まで暗号化して送ります。Rust CLI がファイルを読み、TypeScript ダッシュボードがイベントの推移、種類別の件数、進行中のジョブ、所要時間、失敗の内訳、最近のイベントを表示します。通信には mistlib の Nostr シグナリングを使い、ダッシュボードは静的サイトとして配信できます。

## インストールとビルド

CLI には Unix 系 OS と Rust 1.89 以上、ダッシュボードには Node.js 22.13 以上と npm が必要です。リポジトリのルートから実行します。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --locked
cargo install --path crates/livetail-cli --locked

cd web
npm ci
npm run build
```

`mistlib-native` は **0.7.3-beta.6** のコミット `1ec92952ca7b674ef78fd3241bb151017876e747` に固定しており、SCTP パッチも同じリビジョンを使います。ダッシュボードは `@tik-choco/mistlib-web` **0.3.1-beta.5** と WASM の `@tik-choco/mistlib` **0.7.3-beta.6** の組み合わせです。この組み合わせでビルドするには、リポジトリに含まれるロックファイルを使います。

ビルドの出力先は `web/dist/` で、ベースパスは `/tc-livetail/` です。GitHub Pages に配置したら `https://tik-choco.github.io/tc-livetail/` を開きます。ライブ接続には HTTPS や localhost 上の HTTP など、ブラウザーのセキュアコンテキストが必要です。ローカルでは下記の開発手順で開けます。

## ログの追尾とペアリング

1 行に 1 個の JSON オブジェクトが入った通常ファイルを指定します。

```sh
livetail serve --file events.jsonl
```

イベントの例です。

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","id":"job-001","service":"export"}
```

タイムスタンプの既定フィールドは `timestamp` です。RFC 3339 文字列、または非負整数の Unix 時刻を指定できます。整数は 1,000 億未満なら秒、それ以上ならミリ秒として扱います。時刻が欠落しているか無効な場合、初回読み込みでは取得できればファイルの更新時刻を、それ以外では読み込み時刻を使います。`--fields type,id,service` で送るトップレベルのフィールドを絞り、`--max-string-chars 128` で入れ子も含めて文字列値の長さを制限できます。時刻はフィールドを絞る前に読み取ります。

同じユーザーの別ターミナルで実行します。

```sh
livetail pair
```

1. ダッシュボードで **Connect** を押し、CLI に出たコードを入力して **Find host** を選びます。CLI とブラウザーが互いを見つけるには、共通の Nostr リレーが少なくとも 1 つ必要です。CLI のリレー設定を変更した場合は、送信前にその URL のうち少なくとも 1 つを **Nostr relays** に入力します。
2. 6 桁の確認値とフィンガープリントをターミナルとブラウザーで照合します。一致したらブラウザーで承認し、ターミナルで `y` を入力します。
3. ペアリング後にプライベートな配信が開きます。後日接続するには **Connect** を押し、**Paired hosts** からホストを選びます。

一覧に表示されたブラウザーの DID を使って失効できます。

```sh
livetail peers list
livetail peers revoke '<browser-did>'
```

## 設定

`${XDG_CONFIG_HOME:-$HOME/.config}/livetail/` に `config.toml` を保存し、同じ設定ディレクトリで `livetail serve` を起動します。新規作成する場合は `mkdir -p -m 700 "${XDG_CONFIG_HOME:-$HOME/.config}/livetail"` で非公開のディレクトリを用意できます。

```toml
relays = ["wss://nostr.fediverse.jp", "wss://relay-jp.nostr.wirednet.jp", "wss://relay.primal.net"]
timestamp_field = "timestamp"
history_hours = 6
history_events = 10000
pair_seconds = 120
peer_days = 30
string_chars = 512

view = '''
{
  "typeField": "type",
  "groupBy": ["service"],
  "duration": {"start":"started","end":["finished","failed"],"idField":"id"},
  "failures": {"type":"failed","path":"error.category"}
}
'''
```

設定はフラットな TOML で、`view` は JSON を含む文字列です。ビューのフィールドにはドット区切りでイベント内のパスを書けます。`groupBy` はイベント種類別の集計と、ジョブの開始・終了を対応付けるグループに使います。`history_hours` は初回接続と再接続の両方で、送信する履歴の範囲を制限します。`history_hours = 0` にすると、初回読み込みで既存のファイル内容をスキップします。リレー URL は `wss://` を使い、ループバックに限り `ws://` も指定できます。この例のリレー一覧は CLI とブラウザーの既定値です。

## ダッシュボードの開発

```sh
cd web
npm ci
npm run dev
```

`http://localhost:5173/tc-livetail/?demo` を開くと、同梱の架空イベントを使って UI を調整できます。デモでは **Load JSONL** やドラッグ＆ドロップでローカルの JSONL も読み込めます。UI の変更は開発中に Vite が反映します。ライブ接続には `http://localhost:5173/tc-livetail/` を開きます。

パネルを追加するには、[web/src/panels/](web/src/panels/) に TypeScript ファイルを 1 つ作り、`../view` の `Panel` を満たすオブジェクトをデフォルトエクスポートします。`order` で表示順、必要なら `wide` で横幅を指定します。`mount(container)` で要素を作り、`(events, view)` を受けて要素を更新する関数を返します。ダッシュボードが該当ファイルを自動で読み込み、順番に配置します。実装例は [by-type.ts](web/src/panels/by-type.ts) を参照してください。

## テスト

リポジトリのルートから実行します。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --locked
cd web
npm run typecheck
npm run lint
npm test
npm run build
```

[Playwright の確認スクリプト](scripts/smoke.mjs)は、新しい Chromium プロファイルを使います。上記の手順で Vite を起動し、リポジトリのルートから CLI をビルドしてブラウザー用のツールを一時ディレクトリに入れます。

```sh
cargo build --locked
smoke_deps=$(mktemp -d)
npm install --prefix "$smoke_deps" --no-save playwright-core
"$smoke_deps/node_modules/.bin/playwright-core" install chromium
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs live
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs demo
```

ライブ試験は独立した設定と架空のログで CLI を起動し、ペアリング情報を照合して、追記したイベントの表示を確認します。`LIVETAIL_RELAY` を設定すると使用する Nostr リレーを指定できます。どちらのモードも第 2 引数でダッシュボード URL を指定できます。デモ確認では第 3 引数で保存先を指定でき、既定ではシステムの一時ディレクトリに `livetail-demo.png` を保存します。

## セキュリティ

- ペアリングコードは秘密にし、確認値とフィンガープリントを照合してから承認します。ブラウザーの身元とペア情報はプロファイルごとに保存されます。
- 信頼できるダッシュボードを開いてください。同じオリジンで動くコードはペア情報にアクセスでき、ブラウザーの署名鍵も使えます。
- 受信者に共有できるフィールドを指定してください。ペアを失効させると以降の認証を止められます。受信済みのデータは受信者が保持できます。
- Nostr リレーは検出とシグナリングに関与します。端から端までの暗号化は Livetail メッセージの中身を保護します。接続のメタデータや配信の可用性には別の制約があります。

ハンドシェイク、セッションの動作、脅威モデルは [Protocol v1](docs/protocol.md) にまとめています。ライセンスは [MPL 2.0](LICENSE) です。
