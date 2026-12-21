# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail follows a local JSONL event log and sends events to paired browsers or shared read-only views with end-to-end encryption. The Rust CLI reads the file. The Preact and TypeScript dashboard shows live jobs and their current stages, time spent, event rates and recent events. Livetail uses mistlib’s `nostr_auto` signaling and serves the dashboard as a static site.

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

Paired users can paste, drop or select images, ZIP archives and other files. Each request accepts up to 10 files of 25 MiB each by default. The CLI stores each distinct file once in `requests.jsonl.files/` and writes its metadata and absolute path to the inbox. Use `--attachments DIR` to choose a private directory and `--attachment-max-mb N` to change the per-file limit in MiB. See [request attachments](docs/protocol.md#request-attachments) for details.

For example, a file can contain this event.

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","id":"job-001","service":"export"}
```

The default timestamp field is `timestamp`. It accepts RFC 3339 strings and nonnegative integer Unix times, interpreted as seconds below 100 billion and milliseconds at or above that threshold. Missing or invalid timestamps use the file modification time during the initial read when available, and the read time otherwise. Use `--fields type,id,service` to forward only those top-level fields. The `string_chars` setting limits string values recursively and defaults to 8192 characters. Override it with an option such as `--max-string-chars 128`. The limit includes the `…` added to shortened strings. Timestamp extraction happens before field selection.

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
    "id": ["jobId", "runId"],
    "label": "title",
    "fields": ["repo", "pipeline", "pr"],
    "detail": {"fields": ["repo", "pr", "pipeline"]},
    "actor": ["family", "model", "effort", "role"],
    "flags": {
      "reviewed": {
        "title": {"en": "Reviewed by a person", "ja": "人によるレビュー済み", "zh": "已人工审核"},
        "filter": {"type": ["review_submitted"], "origin": ["owner"]}
      }
    },
    "stages": [
      {"name": "queued", "on": ["enqueued"]},
      {"name": "running", "on": ["started"]},
      {"name": "review", "on": ["review_ready"]},
      {"name": "merging", "on": ["merge_started"]}
    ],
    "done": {"succeeded": ["merged"], "failed": ["failed"], "parked": ["parked"]},
    "measures": {"tokens": "total"},
    "staleAfterMinutes": 30,
    "expireAfterMinutes": 180
  },
  "panels": [
    {"kind": "kpi", "tiles": [
      {"metric": "successRate", "by": "flag:reviewed"},
      {"metric": "closed"},
      {"metric": "medianDuration", "better": "lower"},
      {"metric": "measurePerSuccess", "measure": "tokens", "filter": {"flag:reviewed": [true]}},
      {"metric": "eventCount", "filter": {"type": ["review_submitted"]}}
    ]},
    {"kind": "active", "columns": ["label", "stage", "repo", "pr", "flags", "elapsed", "total", "tokens"], "sort": "elapsed"},
    {"kind": "stages"},
    {"kind": "timeline", "laneBy": "repo", "hours": 6, "versionMarks": true},
    {"kind": "outcomes", "by": "flag:reviewed", "measure": "tokens"},
    {"kind": "versions", "title": {"en": "Versions", "ja": "バージョンの歴史", "zh": "版本历史"},
     "field": "version", "short": 7, "measure": "tokens", "failureBy": "error.category",
     "marks": {"filter": {"file": ["changes"]}, "by": "action", "note": "reason"},
     "notes": {"filter": {"type": ["version_note"]}, "text": "subject"}},
    {"kind": "rate", "by": "type", "bucketMinutes": 5},
    {"kind": "breakdown", "by": "error.category", "filter": {"type": ["failed"]}, "top": 10},
    {"kind": "breakdown", "by": "tool", "filter": {"type": ["usage"]}, "sum": "total"},
    {"kind": "latest", "columns": ["at", "type", "repo", "family", "model", "effort", "title", "pr"]}
  ]
}
'''
```

### Dashboard view (schema v2)

`view` is a JSON object in a TOML string. The panels appear in array order. Each panel accepts a string `title` or a locale map with `en`, `ja` and `zh` entries. A locale map uses the current language, then English, then any supplied translation. Omitted titles use translated defaults. The standard layout is used when no supported panels are configured. Legacy `groupBy`, `duration` and `failures` still supply defaults.

- `typeField` selects the event type and defaults to `type`. Give it a path or an ordered list of paths, such as `["type", "action"]`. The first present value wins, including an explicit JSON `null`. `time` optionally selects an RFC 3339 or Unix timestamp field. Missing or invalid values use the CLI's event timestamp.
- `window` sets the default dashboard time range. It accepts `5m`, `30m`, `1h`, `6h` or `24h` and defaults to `30m`. The browser remembers the user's selection and gives it priority over the view default.
- `entity.id` lists ID paths in priority order. The first present ID identifies a new job. A record with multiple IDs links those aliases, even when each previously identified a different job. IDs are scoped to their fields. A job appears in stage-based panels after its first stage entry. Its label and configured fields keep the latest non-empty scalar values.
- `entity.detail.fields` optionally selects and orders summary fields. It defaults to `entity.fields`. The drawer also shows aliases, measures, flags, stage timings, and linked events in timestamp order across all inputs, including their file tags and expandable JSON. Absolute HTTP and HTTPS values open in a new tab, and the drawer collects links from nested event data. Activate a job in Active, Timeline, or Latest events to open it. In Outcomes, choose an outcome count and then a job. In Versions, choose the started count and then a job. A URL ending in `#entity=job-012` opens the job when its records arrive. Use a job ID or a linked alias, percent-encoding reserved characters.
- `entity.flags` maps flag names to a localized `title` and an event `filter`. A flag is present when any linked event matches all the filter fields. The example marks a job reviewed when a `review_submitted` event from the owner links to it. Active, Timeline and the drawer show flags. Add `flags` to the active columns to give badges their own column.
- `entity.actor` lists the event paths to combine in the actor chip. Log `repo`, `family`, `model`, `effort` and `role` on a job event and include `repo` in the active columns to see which agent and model are building in each repository. The chip uses the latest non-empty value for each configured path and also appears in the drawer. To see the values on individual events, add those paths to the latest columns.
- `entity.stages` maps event types to visits. Each stage can have a `title` string or a locale map, just like a panel. A repeat of the current stage keeps its original entry time. `done` maps outcomes to terminal types and closes the current visit. A terminal type takes precedence over a stage match. Use unique IDs for separate runs. Transitions and metadata use event-time order, with arrival order breaking ties.
- `entity.measures` maps names to numeric event paths. For example, `{"tokens":"total"}` sums `total` across all records linked through an ID alias, including usage before and after the terminal event. Numeric strings and missing values are skipped.
- `entity.expireAfterMinutes` closes an open entity as `lost` at its inactivity deadline. Every linked event can refresh the deadline. If a terminal event subsequently arrives, it supplies the final outcome and end time. `staleAfterMinutes` controls the possibly-stuck highlight based on time spent in the current stage.
- `active` shows open jobs across retained history. Configure `columns` and the initial `sort` field. Built-ins include `id`, `label`, `stage`, `elapsed` (current stage), `total` (since the first stage) and `entered`. Measure names can also be columns and sort keys.
- `stages` shows current in-progress counts and oldest current-stage ages. Stage exits, the median and p90 use visits that ended in the selected window. The bottleneck is the stage with the largest in-progress count multiplied by its oldest current-stage age. The outcome summary shows entity counts and measure totals for outcomes that occur among open entities and entities closed in the window.
- `graph` shows the stages of open and recently closed jobs. For example, `{"kind":"graph","groupBy":"repo","recent":8}` shows each job's repository and up to eight closed jobs from the selected window. Both options are optional, and `recent` accepts 1–50.
- `timeline` uses its own `hours` window and groups bars by the entity field `laneBy`. Focus or hover on a segment for its timestamps, duration and measures. Set `measures` to a list of names to choose which totals appear. With `versionMarks: true`, the timeline marks first sightings and configured actions using the first Versions panel's settings, or the `version` field by default.
- `outcomes` uses one row per populated group and shows outcome columns only when they have a count somewhere in the table. It includes all open entities and entities closed in the selected window. Set `by` to group by an entity field or use `"by": "flag:reviewed"` to group by flag presence. Entities missing a grouping field appear in the last row. Filter jobs by flag with `"filter": {"flag:reviewed": [true]}` or use `[false]` for jobs without the flag. Each measure shows its total, the average among succeeded entities, and the sum for failed, parked and lost entities. Set `measure` to pick one measure or omit it to show all configured measures.
- `kpi` takes up to 16 `tiles` with an optional localized `title` each. Set `metric` to `successRate`, `closed`, `medianDuration`, `measurePerSuccess` (with a `measure` name), or `eventCount` (with an optional event `filter`). Job metrics use jobs closed in the window. Success rate defaults to succeeded divided by succeeded, failed and lost combined. Override those groups with `successOutcomes` and `failureOutcomes`. `measurePerSuccess` also accepts `successOutcomes`. Tiles compare against the immediately preceding equal-length window. Set `better` to `higher` or `lower`. The default is `lower` for duration and measure per success and `higher` for the other metrics. Set `by` to `flag:<name>` on the panel or a tile to compare jobs with and without a flag. Panel and tile filters both apply, and flag filters use the same boolean values as Outcomes.
- `versions` shows retained versions newest-first by first sighting. It merges identifiers when a prefix of at least seven characters identifies a single longer version, including for marks, notes and entity counts. `short` controls the displayed prefix. Notes annotate versions, and marks can contribute a first or last sighting. Focus or hover over a mark to read its truncated note. Entities are assigned using the version on their earliest linked event. Success rate divides succeeded entities by all closed entities, including lost. Median and p90 use closed entity durations. Measure per success averages the selected measure over succeeded entities, and `failureBy` ranks values captured at failed exits. Metrics compare with the next older version.
- `rate` shows event counts grouped by `by` in `bucketMinutes` buckets. `breakdown` ranks the `top` values of `by`. Both accept a numeric dotted `sum` path and use the current locale's compact number format for sums. `latest` provides event search and configured `columns`, including `at` for the effective timestamp, `type` for the configured event type and `data` for the full forwarded event.
- All three event panels use the selected window and accept `filter` as `{field: [allowed values]}`. Fields are ANDed. A field matches any of its listed values exactly, including their JSON types. Dotted paths work in event fields. Use `type` in an event panel to refer to `typeField`.

While serving, the CLI checks `config.toml` about every two seconds. A valid view change updates connected browsers, which reprocess their retained events. Invalid edits are logged and leave the last valid view in place. Other CLI settings take effect at restart.

Include the top-level keys for every ID, event type, timestamp, label, measure and displayed or filtered field when using `--fields`. For the view above, use `--fields timestamp,type,action,jobId,runId,title,repo,pipeline,pr,family,model,effort,role,origin,error,total,tool,version,reason,subject`. `history_hours` limits replay on initial connections and reconnects. Retain at least twice the dashboard window to compare consecutive periods. Set it to `0` to skip existing file contents on the initial read.

The dashboard displays a running event count during history replay with an updated CLI and applies the replayed events when the snapshot is complete.

The CLI and browser try any localhost relays in their configuration or relay list first. They fall back to public relays when no localhost relay is listed or reachable. Both endpoints use the public discovery values `tik-choco-v1` and `tik-choco-public-v1`.

## Dashboard development

```sh
npm ci
npm run dev
```

Open `http://localhost:5173/tc-livetail/?demo` to see a fictional job pipeline with actor chips, reviews, token usage and deployment changes. To open the sample pull request job directly, visit `http://localhost:5173/tc-livetail/?demo#entity=job-012`. Demo mode also accepts a local JSONL file via **Load JSONL** or drag and drop. Edits to the UI are served by Vite as you work. Open `http://localhost:5173/tc-livetail/` for a live connection. In **Settings**, choose English, Japanese or Simplified Chinese and a light or dark theme. The dashboard saves these choices and respects the system’s reduced-motion preference.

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
