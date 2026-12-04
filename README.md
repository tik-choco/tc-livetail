# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail follows a local JSONL event log and sends events to paired browsers with end-to-end encryption. The Rust CLI reads the file. The Preact and TypeScript dashboard shows activity, event types, jobs in progress, durations, failure categories and recent events. Livetail uses mistlib in Nostr signaling mode and serves the dashboard as a static site.

## Install and build

Use a Unix-like system for the CLI, Rust 1.89 or later, and Node.js 22.13+ (22.x) or 24+ with npm for the dashboard. To build and install from the repository root:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --manifest-path cli/Cargo.toml --locked
cargo install --path cli --locked

npm ci
npm run build
```

The CLI pins `mistlib-native` **0.7.3-beta.6** at commit `1ec92952ca7b674ef78fd3241bb151017876e747`, along with the SCTP patch from that revision. The dashboard uses `@tik-choco/mistlib-web` **0.3.1-beta.5** with the `@tik-choco/mistlib` WASM package **0.7.3-beta.6**. Use the checked-in lockfiles for this combination.

The dashboard build is in `dist/`, with `/tc-livetail/` as its base path. Open the deployed site at `https://tik-choco.github.io/tc-livetail/`. Live connections require a secure browser context such as HTTPS or HTTP on localhost. See the development steps below to open it locally.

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

1. Open the dashboard and choose **Connect**. Enter the code shown by the CLI and choose **Find host**.
2. Compare the six-digit confirmation and the displayed fingerprints in the terminal and browser. Approve in the browser and enter `y` at the terminal prompt if they match.
3. After pairing, the dashboard opens the private stream. To reconnect later, use **Connect** and select the host under **Paired hosts**.

List or revoke browser identities using the leaf DID shown by `livetail peers list`.

```sh
livetail peers list
livetail peers revoke '<browser-did>'
```

New pairs use a mistseed Ed25519 identity. In **Settings → Pair with mistl**, enter the code from `mistl key pair` and approve the request on that device to obtain a delegation. The CLI shows a verified root DID during host pairing and records it in `peers list`. Add root DIDs to `allow_roots` to mark their devices as trusted during approval. Both endpoints still compare the confirmation and approve the Livetail pairing. A valid same-origin delegation for the browser DID is picked up automatically. Existing pairs continue to use their original browser key.

Upgrade the CLI and dashboard together. Older releases use a different discovery namespace and cannot find an updated peer. The dashboard migrates saved pairs and their original keys on the same browser origin.

## Configuration

Save `config.toml` under `${XDG_CONFIG_HOME:-$HOME/.config}/livetail/` and start `livetail serve` with the same configuration directory. The directory must be private. To create it for a new installation, run `mkdir -p -m 700 "${XDG_CONFIG_HOME:-$HOME/.config}/livetail"`.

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

The file uses a flat TOML schema with `view` as a string containing JSON. View fields can use dotted paths into event objects. `groupBy` adds fields to event-type groups and to the grouping used to match job starts and ends. `history_hours` limits replay on both initial connections and reconnects. Set `history_hours = 0` to skip existing file contents on the initial read.

Discovery uses mistlib’s default Nostr relays. Both endpoints use the public discovery values `tik-choco-v1` and `tik-choco-public-v1`.

## Dashboard development

```sh
npm ci
npm run dev
```

Open `http://localhost:5173/tc-livetail/?demo` to work on the UI with the bundled fictional events. Demo mode also accepts a local JSONL file via **Load JSONL** or drag and drop. Edits to the UI are served by Vite as you work. Open `http://localhost:5173/tc-livetail/` for a live connection. In **Settings**, choose English, Japanese or Simplified Chinese and a light or dark theme. The dashboard saves these choices and respects the system’s reduced-motion preference.

Add a Preact component with a default export under [src/panels/](src/panels/) that accepts `PanelFrame` from `../view`. The dashboard loads it automatically after the built-in panels. Use the shared `Panel` wrapper and `useT()` for text. See [by-type.tsx](src/panels/by-type.tsx) for an example.

## Tests

From the repository root:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path cli/Cargo.toml --locked
npm run typecheck
npm run lint
npm test
npm run build
```

The protocol tests regenerate their vectors from the Rust fixture on every run and verify interoperability in both directions, including a browser proof with a mistl delegation.

The optional [Playwright smoke checks](scripts/smoke.mjs) use a fresh Chromium profile. Start Vite as above. From the repository root, build the CLI and install the browser tooling in a temporary directory:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --manifest-path cli/Cargo.toml --locked
smoke_deps=$(mktemp -d)
npm install --prefix "$smoke_deps" --no-save playwright-core
"$smoke_deps/node_modules/.bin/playwright-core" install chromium
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs live
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs demo
```

The live check starts the CLI with an isolated configuration and a synthetic log, compares pairing details and checks a newly appended event in the dashboard. Both modes accept the dashboard URL as a second argument. The demo check also accepts a screenshot path as a third argument and otherwise saves `livetail-demo.png` in the system temporary directory.

## Security

- Keep pairing codes private and compare the confirmation and fingerprints before approving. Each browser profile has its own local identity and pair records.
- Use a trusted dashboard deployment. Code running in the dashboard origin can access pair records and use browser signing keys. Mistseed stores the new identity as an exportable PKCS#8 value in localStorage, so same-origin scripts and browser profile copies can extract it.
- Only send fields suitable for the recipient. Revoking a peer blocks future authenticated access. A recipient can retain data already received.
- Nostr relays participate in discovery and signaling. End-to-end encryption protects Livetail message contents. Connection metadata and availability have different guarantees.

See [Protocol v1](docs/protocol.md) for the handshake, session behavior and threat model. The project is licensed under the [MPL 2.0](LICENSE).
