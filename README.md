# Livetail

[日本語](README.ja.md)

Livetail follows a local JSONL event log and sends events to paired browsers with end-to-end encryption. The Rust CLI reads the file. The TypeScript dashboard shows activity, event types, jobs in progress, durations, failure categories and recent events. Livetail uses mistlib in Nostr signaling mode and serves the dashboard as a static site.

## Install and build

Use a Unix-like system for the CLI, Rust 1.89 or later, and Node.js 22.13 or later with npm for the dashboard. To build and install from the repository root:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --locked
cargo install --path crates/livetail-cli --locked

cd web
npm ci
npm run build
```

The workspace pins `mistlib-native` **0.7.3-beta.6** at commit `1ec92952ca7b674ef78fd3241bb151017876e747`, along with the SCTP patch from that revision. The dashboard uses `@tik-choco/mistlib-web` **0.3.1-beta.5** with the `@tik-choco/mistlib` WASM package **0.7.3-beta.6**. Use the checked-in lockfiles for this combination.

The dashboard build is in `web/dist/`, with `/tc-livetail/` as its base path. Open the deployed site at `https://tik-choco.github.io/tc-livetail/`. Live connections require a secure browser context such as HTTPS or HTTP on localhost. See the development steps below to open it locally.

## Follow a log and pair a browser

Start the CLI with a regular file containing one JSON object per line.

```sh
livetail serve --file events.jsonl
```

For example, a file can contain this event.

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","id":"job-001","service":"export"}
```

The default timestamp field is `timestamp`. It accepts RFC 3339 strings and nonnegative integer Unix times, interpreted as seconds below 100 billion and milliseconds at or above that threshold. Missing or invalid timestamps use the file modification time during the initial read when available, and the read time otherwise. Use `--fields type,id,service` to forward only those top-level fields, and `--max-string-chars 128` to limit string values recursively. Timestamp extraction happens before field selection.

In another terminal under the same account, run:

```sh
livetail pair
```

1. Open the dashboard and choose **Connect**. Enter the code shown by the CLI and choose **Find host**. The CLI and browser need at least one Nostr relay in common to discover each other. If you changed the CLI relays, enter at least one of those URLs under **Nostr relays** before submitting.
2. Compare the six-digit confirmation and the displayed fingerprints in the terminal and browser. Approve in the browser and enter `y` at the terminal prompt if they match.
3. After pairing, the dashboard opens the private stream. To reconnect later, use **Connect** and select the host under **Paired hosts**.

List or revoke browser identities using the DID shown by `livetail peers list`.

```sh
livetail peers list
livetail peers revoke '<browser-did>'
```

## Configuration

Save `config.toml` under `${XDG_CONFIG_HOME:-$HOME/.config}/livetail/` and start `livetail serve` with the same configuration directory. The directory must be private. To create it for a new installation, run `mkdir -p -m 700 "${XDG_CONFIG_HOME:-$HOME/.config}/livetail"`.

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

The file uses a flat TOML schema with `view` as a string containing JSON. View fields can use dotted paths into event objects. `groupBy` adds fields to event-type groups and to the grouping used to match job starts and ends. `history_hours` limits replay on both initial connections and reconnects. Set `history_hours = 0` to skip existing file contents on the initial read. Relay URLs use `wss://`, with `ws://` accepted for loopback. The example relay list is the default on both endpoints.

## Dashboard development

```sh
cd web
npm ci
npm run dev
```

Open `http://localhost:5173/tc-livetail/?demo` to work on the UI with the bundled fictional events. Demo mode also accepts a local JSONL file via **Load JSONL** or drag and drop. Edits to the UI are served by Vite as you work. Open `http://localhost:5173/tc-livetail/` for a live connection.

To add a panel, add one TypeScript file under [web/src/panels/](web/src/panels/) with a default export that satisfies `Panel` from `../view`. Set `order` and optionally `wide`. In `mount(container)`, create the panel's elements and return a function that updates them from `(events, view)`. The dashboard loads and sorts these files automatically. See [by-type.ts](web/src/panels/by-type.ts) for a working example.

## Tests

From the repository root:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --locked
cd web
npm run typecheck
npm run lint
npm test
npm run build
```

The optional [Playwright smoke checks](scripts/smoke.mjs) use a fresh Chromium profile. Start Vite as above. From the repository root, build the CLI and install the browser tooling in a temporary directory:

```sh
cargo build --locked
smoke_deps=$(mktemp -d)
npm install --prefix "$smoke_deps" --no-save playwright-core
"$smoke_deps/node_modules/.bin/playwright-core" install chromium
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs live
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs demo
```

The live check starts the CLI with an isolated configuration and a synthetic log, compares pairing details and checks a newly appended event in the dashboard. It uses the default Nostr relay list. Set `LIVETAIL_RELAY` to use a single relay URL. Both modes accept the dashboard URL as a second argument. The demo check also accepts a screenshot path as a third argument and otherwise saves `livetail-demo.png` in the system temporary directory.

## Security

- Keep pairing codes private and compare the confirmation and fingerprints before approving. Each browser profile has its own local identity and pair records.
- Use a trusted dashboard deployment. Code running in the dashboard origin can access pair records and use browser signing keys.
- Only send fields suitable for the recipient. Revoking a peer blocks future authenticated access. A recipient can retain data already received.
- Nostr relays participate in discovery and signaling. End-to-end encryption protects Livetail message contents. Connection metadata and availability have different guarantees.

See [Protocol v1](docs/protocol.md) for the handshake, session behavior and threat model. The project is licensed under the [MPL 2.0](LICENSE).
