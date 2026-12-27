# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail follows a local JSONL event log and sends events to paired browsers or shared read-only views with end-to-end encryption. The Rust CLI reads the file. The Preact and TypeScript dashboard is a workbench with a task tree, a flow graph, chat and requests, host and quota readings, and a plan view. Livetail uses mistlib’s `nostr_auto` signaling and serves the dashboard as a static site.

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

Repeat `--file` to follow multiple inputs in a single stream.

```sh
livetail serve --file events.jsonl --file changes.jsonl --file usage.jsonl
```

With multiple inputs, each forwarded event carries a top-level `file` source tag containing the input's basename without its final extension, such as `changes`. If the original event contains `file`, that field follows the normal forwarding rules and the source tag uses `_file`. In that case `_file` is reserved for the source tag. These tags are added after `--fields` selection. A single input keeps its original payload format. Initial history is merged by the configured event time, and the history limits apply to the combined stream.

Run `livetail serve --file events.jsonl --inbox requests.jsonl` to let paired browsers submit requests. The CLI appends requests to a private JSONL file separate from the `--file` inputs. Submissions are off by default, and shared viewers have read-only access.

Open chat with the round button. It is at the top right, or beside the panel switch on small screens. Use **Search projects** at the top of the chat to find a project by part of its name and direct requests to it. Its badge counts unread bot messages. **Escape** closes chat and keeps your draft and files. **Reply** quotes an excerpt and links the reply to the original task when available. Use the paperclip to attach files. **Search chat** at the top of the Plan chat finds messages in every conversation and takes you to the one you choose. In the Plan view, use **Add objective** to start a conversation. Describe what you want to achieve in your own words, and the Bot can register objectives, key results, roadmap items, and tasks. Use **Add this to the plan** to register the results of a discussion.

Chat accepts up to 30,000 Unicode characters, including the quote. Long messages are sent in order as up to nine numbered requests, with attachments on the last one. If sending fails, retry the remaining text in the composer to resume at the failed part. The plan chat has the same 30,000-character limit once the bot supports long messages, and 2,000 until then.

Paste files into the composer, drop them anywhere in chat or choose **Attach**. If attachments are unavailable, choose **Attach** to see why. Select a sent image to enlarge it. Each request accepts up to 10 files of 25 MiB each by default. The CLI stores each distinct file once in `requests.jsonl.files/` and writes its metadata and absolute path to the inbox. Use `--attachments DIR` to choose a private directory and `--attachment-max-mb N` to change the per-file limit in MiB. See [request attachments](docs/protocol.md#request-attachments) for details.

For example, a file can contain this event.

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","task":"job-001","service":"export"}
```

The default timestamp field is `timestamp`. It accepts RFC 3339 strings and nonnegative integer Unix times, interpreted as seconds below 100 billion and milliseconds at or above that threshold. Missing or invalid timestamps use the file modification time during the initial read when available, and the read time otherwise. Use `--fields type,task,service` to forward only those top-level fields. The `string_chars` setting limits string values recursively and defaults to 8192 characters. Override it with an option such as `--max-string-chars 128`. The limit includes the `…` added to shortened strings. Timestamp extraction happens before field selection.

In another terminal under the same account, run:

```sh
livetail pair
```

1. Open the dashboard and choose **Menu → Connect**. Enter the code shown by the CLI and choose **Find host**.
2. Compare the six-digit confirmation and the displayed fingerprints in the terminal and browser. Approve in the browser and enter `y` at the terminal prompt if they match.
3. After pairing, the dashboard opens the private stream. To reconnect later, use **Menu → Connect** and select the host under **Paired hosts**.

List or revoke browser identities using the leaf DID shown by `livetail peers list`.

```sh
livetail peers list
livetail peers revoke '<browser-did>'
```

New pairs use a mistseed Ed25519 identity. In **Menu → Settings → Pair with mistl**, enter the code from `mistl key pair` and approve the request on that device to obtain a delegation. The CLI shows a verified root DID during host pairing and records it in `peers list`. Add root DIDs to `allow_roots` to mark their devices as trusted during approval. Both endpoints still compare the confirmation and approve the Livetail pairing. A valid same-origin delegation for the browser DID is picked up automatically. Existing pairs continue to use their original browser key. Livetail keeps its own identity copy, so its DID can [differ from other apps on the same origin](docs/protocol.md#shared-identity-record). If another app replaces the DID that Livetail uses, Livetail switches to the new one after a reload: pair with each host and mistl again, then revoke the old DID on the host.

Upgrade the CLI and dashboard together. Older releases use a different discovery namespace and cannot find an updated peer. The dashboard migrates saved pairs and their original keys on the same browser origin. Once a pair has connected with the hybrid X25519 and ML-KEM-768 key exchange, either side refuses a release without it. If you go back to such a release, pair again. See the [compatibility rules](docs/protocol.md#compatibility-and-downgrade-rules).

## Share a read-only live view

```sh
livetail serve --file events.jsonl --share --share-limit 30
```

Send the printed invite link to viewers. Opening it in an updated dashboard connects automatically and loads a short history before showing live events. The dashboard removes the invite fragment from the address bar and stores the viewing keys as non-extractable keys in the dashboard origin's IndexedDB. Reloading the same tab reuses its seat while the lease is active and rebuilds the view from a fresh snapshot.

The dashboard allows up to 32 seconds for the first signed head. Once it receives one, it detects an unresponsive host after 10 seconds without a newer signed head or 15 seconds without an admission or renewal confirmation. After a temporary failure, the dashboard shows **Reconnecting** and retries with exponential backoff and jitter up to 15 seconds. After rejoining, it catches up from its last cursor and shows a history-gap notice if it needs to rebuild from a snapshot. An invalid invite or a verified rotation notice stops retries. Use **Leave shared view** to disconnect. You can still pair browsers for private viewing while sharing is enabled. To test on a local dashboard, open its URL with the invite's `#share=...` fragment.

The default limit is 30 active dashboard sessions. `--share-limit` accepts 1–100. The CLI logs the current count. An inactive session expires after 30 seconds. When all seats are occupied, new sessions show a full-room reason while retrying. The capacity setting controls admission and history access for the dashboard. Anyone with the invite can decrypt live broadcasts with their own client.

For connection tests, pass `--share-max-connections N` and `--share-hops N` to `livetail serve --share`, or, in a development build of the dashboard, set `?share-max-connections=N&share-hops=N` on the URL to tune the browser independently. Each side defaults to mistlib's 30 connections and two forwarding hops. The overrides apply to the mistlib node for that process or tab.

In a development build of the dashboard, with `?share-diag=1`, run `window.__livetailShareDiag()` in the browser console to inspect topology, whether the host is a direct neighbor, verified receive times, join submissions, presence replies and retry history. Every 10 seconds the CLI emits a `Shared diagnostics` JSON log line with direct connection and viewer counts, join outcomes, and presence, head and live send counts. Both diagnostics omit invite credentials.

Run `livetail share rotate` while the CLI is serving to replace the room and keys and print a new invite. Share the new link with viewers who should continue receiving data. Restarting `livetail serve --share` also creates a new room and invite.

## Configuration

Save `config.toml` under `${XDG_CONFIG_HOME:-$HOME/.config}/livetail/` and start `livetail serve` with the same configuration directory. The directory must be private. To create it for a new installation, run `mkdir -p -m 700 "${XDG_CONFIG_HOME:-$HOME/.config}/livetail"`.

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

### Dashboard view (schema v2)

`view` is a JSON object in a TOML string. It controls how events become tasks. The dashboard layout is fixed.

- `typeField` selects the event type and defaults to `type`. Give it a path or an ordered list of paths, such as `["type", "action"]`. The first present value wins, including an explicit JSON `null`. `time` selects an RFC 3339 or Unix timestamp field and defaults to `at`. Missing or invalid values use the CLI's event timestamp.
- `window` sets the default time range. It accepts `5m`, `30m`, `1h`, `6h` or `24h` and defaults to `30m`. The browser remembers the user's selection and gives it priority over the view default.
- `entity.id` lists ID paths in priority order and defaults to `task`. The first present ID identifies a new task. A record with multiple IDs links those aliases, even when each previously identified a different task. IDs are scoped to their fields.
- `entity.label` selects the task title and defaults to `name`. The latest non-empty value wins.
- `entity.stages` maps event types to stages. Each stage can have a `title` string or a map with `en`, `ja` and `zh` entries. A repeat of the current stage keeps its original entry time. `done` maps outcomes to terminal types and closes the current stage. A terminal type takes precedence over a stage match. If a run that did not succeed returns to the first of several stages under the same ID, it is treated as resumed and opens again. Use unique IDs for separate runs. Events are processed in event-time order, with arrival order breaking ties.
- `entity.staleAfterMinutes` lists an open task under issues once it has stayed in its current stage that long. The default is 30.
- `entity.expireAfterMinutes` closes an open task as `lost` after that much inactivity. Every linked event refreshes the deadline. If a terminal event subsequently arrives, it supplies the final outcome and end time.

Without `stages` and `done`, the dashboard uses built-in event types such as `queued`, `started`, `verifying`, `publishing`, `done` and `failed`. The dashboard ignores `panels`, `layout`, `entity.detail`, `entity.actor`, `entity.flags` and `entity.measures`.

The task tree groups tasks by repository, using `repo` values in the form `owner/name`, and shows their workers. Every view is made of panels that fit the browser viewport, so the page itself does not scroll. In the Progress view, the Tasks, Main, Quota, host and Details panels share the screen without overlapping, and long lists scroll inside their panel. Chat opens as an overlay on top of them, which you can move by its header and resize by its edges. Use the button in the chat header to dock it as a panel or return it to an overlay. Drag the grip at the top of a panel, or its header, onto the edge of another panel to place it there, or onto the middle to swap the two. **Escape** cancels the move. Drag a divider to resize. The arrow keys also work on a focused grip or divider. Use the **Panel layout** button at the top to open or close panels and reset the layout, which also returns chat to an overlay. On screens up to 850px wide or 520px high, use the switch at the top to show one panel at a time, such as **Tasks**, **Main** and **Status** in the Progress view. The center panel switches between the flow graph, the selected task's stages and events, and records: a timeline, issues, costs and recent events. In the tree, select an organization for all chat or a repository to direct requests to it. Select a task to see its stages and conversation, or a worker to open its details alongside the conversation. Use chat history to switch conversations and load older messages. **Release** lists finished tasks pushed to develop since the last main or deploy event. Approval sends a request to merge and deploy. The plan view (`?screen=plan`) shows decisions waiting for you, the roadmap, objectives, tasks and plan chat. The chat starts as a panel there and can also float. Sending requests or plan changes requires a paired browser and `--inbox`.

The page switch also links to Review (`?screen=review`), Organization (`?screen=org`) and Schedule (`?screen=schedule`). Review automatically shows the selected app's published page (main). If the bot has a develop server configured for the app, select **Start** to show it once it runs. Under Organization, **Improve** lets you select recent failures and send one request to investigate and fix them together. On desktop, drag the edge of a floating window, or focus its grip and press the arrow keys. Double-click a grip to reset the size. Panels move and resize the same way in every view. The browser remembers their sizes and placement for each view, and whether chat is docked in the Progress and Plan views. **Auto** shows running tasks and workers by agent and model.

Schedule lists recurring jobs by project. Turn jobs on or off, change how often they run, and choose how far each run continues without you, from review or research to deployment. Going on to main or deployment asks for permission first. Suggestions based on the last 14 days can be added or dismissed, and their bar charts open the evidence. Values set under **All** apply to every project unless the project has its own. Select a project and then **Custom** to set its model, limits and instructions. Changes in the frequency popup are sent when it closes. The bot must publish [schedule records](docs/bot-contract.md#schedule) and run the jobs. Without that support the page shows no jobs.

These views also read fixed fields from events. For example, `model` and `branch` describe a task, and an event with `kind`, `costUsd` and `turns` but no `type` records usage. Events whose `type` is `log`, `worker`, `step` or `message` supply task activity and chat, `host` and `quota` supply the readings, and `plan` supplies the plan view.

While serving, the CLI checks `config.toml` about every two seconds. A valid view change updates connected browsers, which reprocess their retained events. Invalid edits are logged and leave the last valid view in place. Other CLI settings take effect at restart.

When using `--fields`, include the top-level keys for every ID, event type, timestamp and label, plus the fields the dashboard reads. For the view above, task and usage events can use `--fields timestamp,type,action,task,runId,title,repo,name,model,branch,stage,kind,result,costUsd,turns,failure`. Activity, telemetry and plan events need their own keys as well. `history_hours` limits replay on initial connections and reconnects. Retain at least as much history as the dashboard window you use. Set it to `0` to skip existing file contents on the initial read.

The dashboard displays a running event count during history replay with an updated CLI and applies the replayed events when the snapshot is complete.

The CLI and browser try any localhost relays in their configuration or relay list first. They fall back to public relays when no localhost relay is listed or reachable. Both endpoints use the public discovery values `tik-choco-v1` and `tik-choco-public-v1`.

## Dashboard development

```sh
npm ci
npm run dev
```

Open `http://localhost:5173/tc-livetail/?demo` to see the workbench with fictional tasks across several repositories, their workers, a plan chat, and quota and host readings. Demo mode also accepts a local JSONL file via **Menu → Load JSONL** or a drop outside chat. Loaded files use the default view settings. Edits to the UI are served by Vite as you work. Open `http://localhost:5173/tc-livetail/` for a live connection. In **Menu → Settings**, choose English, Japanese or Simplified Chinese. The theme button cycles through Auto (system default), Dark and Light. The dashboard saves these choices and respects the system’s reduced-motion preference.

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

When Cargo is on `PATH`, the protocol tests regenerate vectors from the Rust fixture and verify interoperability in both directions, including a browser proof with a mistl delegation. The dashboard tests also run without Cargo. Use `LIVETAIL_REQUIRE_RUST=1 npm test` to require the Rust interoperability tests, as CI does.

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

The live check starts the CLI with an isolated configuration and a synthetic log, compares pairing details and checks a newly appended event in the dashboard. All modes accept the dashboard URL as a second argument. The demo check also accepts a screenshot path as a third argument and otherwise saves `livetail-demo.png` in the system temporary directory.

The shared-viewing check starts with five independent Chromium contexts and a four-viewer limit by default. Use `--viewers` and `--limit` to change those values. Use `--hold S` to monitor connections for S seconds after admission. The default is zero.

```sh
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs share
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs share \
  --viewers 30 --limit 30 --hold 120 \
  --share-max-connections 48 --share-hops 3 \
  --browser-share-max-connections 48 --browser-share-hops 3
```

The check verifies admission and the full-room message when viewers exceed the limit. During the hold it samples all admitted viewers every 10 seconds, then appends a marker and measures how long it takes to reach each viewer. Viewers can reconnect during the hold. Every admitted viewer must recover and receive the final marker. The check also verifies late admission and history, reload at the same seat, invite rotation and removal of invite fragments. At capacity it waits for a departing viewer's lease before testing late admission.

The JSON result on stdout includes viewer samples, reconnect counts and durations, marker latency in milliseconds with nearest-rank p50 and p95, and CLI diagnostic lines. A failed run still reports samples from each browser context it reached. Progress goes to stderr, and a failure exits with a nonzero status. The check requires access to mistlib's default Nostr relays.

## Security

- Keep pairing codes private and compare the confirmation and fingerprints before approving. Each browser profile has its own local identity and pair records.
- Use a trusted dashboard deployment. Code running in the dashboard origin can access pair records and use browser signing keys. Mistseed stores the new identity as an exportable PKCS#8 value in localStorage, so same-origin scripts and browser profile copies can extract it.
- Only send fields suitable for the recipient. Revoking a peer blocks future authenticated access. A recipient can retain data already received.
- Nostr relays participate in discovery and signaling. End-to-end encryption protects Livetail message contents. Connection metadata and availability have different guarantees.
- Treat a shared invite as a viewing credential. Anyone who receives it can save the data or reshare the link. For a public demo, use data you are willing to publish. Viewer-to-viewer P2P connections can expose viewers' IP addresses to each other. Scripts running on the dashboard origin can access and use stored viewing keys.

See the [protocol documentation](docs/protocol.md) for pairing, shared viewing and the threat model. The project is licensed under the [MPL 2.0](LICENSE).
