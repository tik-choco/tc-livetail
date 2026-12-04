# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail はローカルの JSONL イベントログを追尾し、ペアリング済みのブラウザーに端から端まで暗号化して送ります。Rust CLI がファイルを読み、TypeScript ダッシュボードがイベントの推移、種類別の件数、進行中のジョブ、所要時間、失敗の内訳、最近のイベントを表示します。通信には mistlib の Nostr シグナリングを使い、ダッシュボードは静的サイトとして配信できます。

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

イベントの例です。

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","id":"job-001","service":"export"}
```

タイムスタンプの既定フィールドは `timestamp` です。RFC 3339 文字列、または非負整数の Unix 時刻を指定できます。整数は 1,000 億未満なら秒、それ以上ならミリ秒として扱います。時刻が欠落しているか無効な場合、初回読み込みでは取得できればファイルの更新時刻を、それ以外では読み込み時刻を使います。`--fields type,id,service` で送るトップレベルのフィールドを絞り、`--max-string-chars 128` で入れ子も含めて文字列値の長さを制限できます。時刻はフィールドを絞る前に読み取ります。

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

設定はフラットな TOML で、`view` は JSON を含む文字列です。ビューのフィールドにはドット区切りでイベント内のパスを書けます。`groupBy` はイベント種類別の集計と、ジョブの開始・終了を対応付けるグループに使います。`history_hours` は初回接続と再接続の両方で、送信する履歴の範囲を制限します。`history_hours = 0` にすると、初回読み込みで既存のファイル内容をスキップします。

検出には mistlib の既定の Nostr リレーを使います。両端で使う公開の発見設定は `tik-choco-v1` と `tik-choco-public-v1` です。

## ダッシュボードの開発

```sh
npm ci
npm run dev
```

`http://localhost:5173/tc-livetail/?demo` を開くと、同梱の架空イベントを使って UI を調整できます。デモでは **Load JSONL** やドラッグ＆ドロップでローカルの JSONL も読み込めます。UI の変更は開発中に Vite が反映します。ライブ接続には `http://localhost:5173/tc-livetail/` を開きます。**設定** で英語、日本語、簡体字中国語と、ライトまたはダークのテーマを選べます。設定は保存され、動きの軽減には OS の設定が適用されます。

パネルを追加するには、[src/panels/](src/panels/) に `../view` の `PanelFrame` を受け取る Preact コンポーネントを作り、デフォルトエクスポートします。既存のパネルの後に自動で表示されます。共通の `Panel` と、翻訳用の `useT()` を使います。実装例は [by-type.tsx](src/panels/by-type.tsx) を参照してください。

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

プロトコルテストは実行ごとに Rust の fixture からベクトルを生成し、mistl の委任状付きのブラウザー証明を含む双方向の相互運用を確認します。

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
