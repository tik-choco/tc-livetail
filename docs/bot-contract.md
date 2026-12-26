# Review, organization, schedule and attention records v1

These optional JSONL snapshots extend the existing [Livetail stream and inbox](protocol.md). The Go bot owns state. Keep the existing CLI inputs and add `review,org,schedule,attention` to the comma-separated `--fields` allowlist when using field filtering, retaining `at,type` and all existing event, usage, quota, activity and plan fields. Emit into a tailed file or add a repeated `--file`. Keep routing fields such as `task` and `repo` inside the snapshot to avoid creating task events.

Use RFC 3339 UTC `at`. Emit complete snapshots at startup, periodically for replay and after handling commands. Each line including its envelope fits 7,900 UTF-8 bytes. Keep the CLI string limit at 8,192. Omit optional data to fit, never split a snapshot. Use a persistent, strictly increasing positive safe integer `rev` per repository for review and globally for org and schedule. Replays of a revision must be identical. The browser uses the highest valid revision in loaded history.

All fields in the examples are required unless marked optional below. Reject unknown or duplicate fields, nulls, invalid types, out-of-range values and duplicate choices. String limits count UTF-16 code units unless specified. Labels are nonblank, single-line strings without control characters, at most 160 units by default. Arrays may be empty unless otherwise specified. Treat all content as untrusted. Exclude credentials, API keys, auth headers, private conversations and sensitive screenshots from every field. Only publish data safe for every viewer of the stream.

## Review

```json
{"at":"2026-12-22T00:00:00Z","type":"review","review":{
  "rev":3,"repo":"example/site","task":"run-1","commands":["start","stop"],
  "preview":{"running":true,"url":"http://localhost:5173/"},
  "commits":[{"sha":"ac321ef","title":"Fix search"}],
  "checklist":["Search returns results"],
  "flows":[{"name":"Search","elapsedMs":310,"steps":[
    {"name":"Open","state":"done"},
    {"name":"Submit","state":"failed","expected":"One result","actual":"No results"}
  ]}]
}}
```

- `repo` matches `[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}` with neither `.` nor `..` as the name. `task` is the latest RunID matching `[A-Za-z0-9._-]{1,200}`. Commits, checks and flows apply only to that run.
- `preview`, `commits`, `checklist` and `flows` are optional. The develop server's `running` is boolean. Its optional `url` is a suggestion. Only offer configured, trusted destinations with no credentials, secrets, whitespace or backslashes. Maximum 2,048 units including after URL serialization. Allow HTTPS or HTTP on exactly localhost or 127.0.0.1. Do not redirect to the dashboard origin. Bind development servers to loopback unless explicitly configured otherwise.
- Up to 32 commits with 5–64 hexadecimal SHA digits and a label, 32 distinct checklist labels and 24 flows with 1–24 steps each. Flow and step names are labels. Optional `elapsedMs` is an integer from 0 through 86,400,000. Step states are `done`, `failed`, `running` and `skipped`. Optional `expected` and `actual` are labels up to 500 units each. Optional `thumbnail` is a sanitized PNG, JPEG or WebP data URL with standard base64, at most 4,096 units including the prefix.
- Selecting a repository shows its running `preview.url`, an address the user opened before, or its published GitHub Pages site. Other addresses load only after the user selects **Open**. The browser uses no referrer. On the dashboard's own origin it omits `allow-same-origin`, except for the selected repository's published Pages site, because apps need browser storage to render. That site can then access the dashboard, as any page on the same origin already can. The dashboard's own page stays isolated. Use separate origins for untrusted apps. Opening a new tab isolates the opener but does not partition same-origin storage.

## Organization

```json
{"at":"2026-12-22T00:00:00Z","type":"org","org":{
  "rev":8,"commands":["save","apply","testGuru"],
  "settings":{
    "autoUpdate":false,
    "tools":[{"name":"Codex","enabled":true,"loggedIn":true,"version":"1","latest":"2",
      "plan":"basic","plans":["basic","plus"],"efforts":["low","high"],
      "models":[{"name":"example-mini","enabled":true,"premium":false}],
      "routes":[{"tier":"normal","model":"example-mini","effort":"low"}]}],
    "roles":{"intake":"example-mini","work":"example-mini","judge":"example-mini"},
    "guru":{"endpoint":"http://127.0.0.1:11434/v1",
      "endpoints":[{"url":"http://127.0.0.1:11434/v1","models":["example:9b"]}],
      "model":"example:9b","reasoning":"none","language":"ja","mode":"normal","remote":false,"connected":true},
    "run":{"parallel":4,"minutes":30,"adaptive":true,"sync":false}
  },
  "issues":[{"key":"step:test","title":"Tests failed","cause":"Checks timed out",
    "effect":"Fewer retries","state":"open",
    "proposals":[{"id":"extend","title":"Extend worker limit","path":"run.minutes","value":45}]}],
  "notice":"worker の制限時間が、作業全体の上限を超えています"
}}
```

Include `settings`, `issues` or both. Proposals require settings. Booleans in the example are JSON booleans. A model name matches `[A-Za-z0-9][A-Za-z0-9:_.+ /-]{0,79}`, with no outer spaces or key prefixes (`sk-`, `gh[pousr]_`, `github_pat_`, `AIza`, `AKIA`, case insensitive). Versions, plans and efforts follow the same syntax with a 32-unit limit.

- Optional `notice` gives the reason the last `save`, `apply` or `testGuru` operation could not be completed. It is a single-line Japanese label of 1–300 UTF-16 code units without control characters. If any change is rejected, roll back the entire batch. Omit `notice` after the next successful operation. Deploy the updated dashboard before the bot emits `notice`, because older dashboards ignore records with unknown fields.
- Include 1–3 tools with distinct names from `Claude`, `Codex`, `Antigravity`. Use 1–16 distinct plans, 1–12 distinct efforts, 1–32 uniquely named models and up to five routes with distinct tiers from `lead`, `simple`, `normal`, `hard`, `expert`. Selected values must exist in their tool's lists. Each bot role selects a model from any tool.
- Guru advertises 1–8 distinct endpoint URLs with up to 32 distinct model names each. URLs follow preview restrictions and match `https?://[A-Za-z0-9_.:-]+(/v1)?/?` up to 256 units. Choose an advertised endpoint. The model can also be entered manually. Reasoning is `none|low|medium|high`, language `ja|en|zh` and mode `normal|strict`. Optional `connected` reports the last connection test. Omit the whole `settings.guru` field, never sending null, when the host cannot represent its guru connection within these rules, for example a plain HTTP LAN address. In that case do not advertise `testGuru`, and treat every `guru.*` change as invalid, including in proposals. The bot fetches model lists and enforces endpoint allowlists, remote permission and mandatory LLM checks. Keep authentication and interactive sign-in on the host.
- Run parallelism and worker minutes are integers from 1 through 1,440. The bot must also enforce its operational limits.
- Up to 32 issues in descending impact order. Each matches a recorded group by unique `key` (label up to 256). Use `task:` followed by nonempty failure class and code joined with ` · `, falling back to `lost`, `blocked` or `failed`. Use `step:<kind>` or `worker:<backend>` (fallback `worker:worker`) for failed activity. The dashboard groups `test`, `build` and `lint` steps only, and leaves out a failure when the run succeeded or a later step of the same kind in that run is `done`. A `task:` failure is also left out once the run is queued again under the same ID, unless it fails again. Titles are labels, cause up to 500, optional effect up to 80. State is `open` or `watch`. Up to eight proposals per issue with globally unique IDs matching `[A-Za-z0-9_-]{1,64}`, a label and one permitted change each.

## Schedule

```json
{"at":"2026-12-24T03:30:00Z","type":"schedule","schedule":{
  "rev":12,"commands":["save","run","accept","dismiss"],"timeZone":"Asia/Tokyo","limit":"deploy",
  "repos":["example/site","example/app"],"custom":[1],"models":["example-large","example-small"],
  "jobs":[{
    "id":"bug","kind":"bug","name":"Fix bugs","on":true,"custom":false,
    "frequency":{"every":1,"unit":"day","time":"03:00"},"goal":"develop",
    "next":"2026-12-24T18:00:00Z","live":"test",
    "last":{"state":"failed","text":"E2E failed"},"runs":["done","unchanged","failed"],
    "projects":[
      {"repo":0,"next":"2026-12-24T18:00:00Z","last":{"state":"failed","text":"E2E failed"},"runs":["failed"]},
      {"repo":1,"on":false,"frequency":{"every":2,"unit":"week","time":"04:00","days":[1,4]},"goal":"test",
        "details":{"model":"example-small","max":5,"floor":40,"note":"Always add tests"}}]
  }],
  "proposals":[
    {"id":"e2e-fix","kind":"test","name":"Fix failing E2E","repo":0,"reason":"The same E2E failed 5 times","total":"5 failures",
      "series":[0,0,1,0,0,0,1,0,0,1,0,0,1,1],"events":[{"at":"2026-12-23T20:10:00Z","text":"Reconnect failed"}],
      "frequency":{"every":1,"unit":"day","time":"06:00"},"goal":"develop"},
    {"id":"stop-bug","kind":"bug","name":"Stop bug fixes","repo":0,"reason":"14 runs without changes","total":"0 PRs",
      "series":[1,1,1,1,1,1,1,1,1,1,1,1,1,1],"stop":"bug"}]
}}
```

`custom`, `models`, `limit` and `proposals` are optional at the top level. In a job or project, `custom`, `next`, `live`, `last` and `runs` are optional, as are `on`, `frequency`, `goal` and `details` in a project and `events` in a proposal. All other fields are required.

- List up to 64 distinct repositories as `owner/name`. `custom` and every `repo` in the record are zero-based indexes into this list. Commands use the repository name instead.
- Up to 16 jobs have unique IDs matching `[A-Za-z0-9_-]{1,64}`, a name of up to 80 units and a kind from `pr`, `bug`, `deps`, `docs`, `test`, `refactor`, `other`.
- A frequency is an integer `every` from 1 through 99 and a unit. `hour` has no other field, `day` requires `time` as `HH:MM`, and `week` requires `time` and 1–7 distinct `days` from 1 (Monday) through 7. Times are wall-clock times in `timeZone`, an IANA name.
- Goals, in order, are `review`, `work`, `test`, `develop`, `main` and `deploy`. A run continues automatically through its goal. `limit` is the furthest goal the bot permits, `deploy` when omitted.
- `projects` lists the repositories a job covers, once each. `on: false` excludes one and keeps its other values. A project's `frequency` and `goal` override those of the job.
- `details` apply only while the repository is in the top-level `custom` list. Keep them when it leaves the list. `model` is a label of up to 80 units, `max` limits items per run (1–99, default 3), `floor` stops runs at that remaining quota percentage (0–100, default 20) and `note` holds up to 500 units. All are optional.
- Job `custom` is true when a person changed its frequency or goal from the automatic values.
- `next` is the next planned UTC time. Omit it while the job is off. `live` is the running stage. `last.state` and up to ten `runs`, oldest first, use `done|failed|waiting|unchanged`. `last.text` holds up to 80 units. Results in a job summarize all its projects.
- Up to 16 proposals have unique IDs. `series` counts events on each of the last 14 days, oldest first, up to 9,999 each. `reason` and each of up to five event texts hold up to 120 units, `total` up to 40. A proposal has either `frequency` and a `goal` no further than `develop`, or `stop` naming a job to turn off for that repository.

To fit the line limit, omit proposal events first, then project `runs` and `last`.

### Schedule commands

```jsonl
{"tcSchedule":1,"op":"save","rev":12,"changes":[{"job":"bug","repo":"example/site","frequency":{"every":1,"unit":"hour"}}]}
{"tcSchedule":1,"op":"save","rev":12,"changes":[{"job":"bug","goal":"main","approved":true}]}
{"tcSchedule":1,"op":"save","rev":12,"changes":[{"repo":"example/site","mode":"custom"}]}
{"tcSchedule":1,"op":"run","rev":12,"job":"bug","repo":"example/site"}
{"tcSchedule":1,"op":"accept","rev":12,"id":"e2e-fix"}
{"tcSchedule":1,"op":"dismiss","rev":12,"id":"stop-bug"}
```

- A change without `repo` sets the job's default for every project. With `repo` it applies to that project only. It has one or more of `on`, `frequency`, `goal` and, with `repo`, `details`. `details` replaces the whole object. Null returns `frequency`, `goal` or `details` to the inherited or automatic value. An automatic goal never passes `develop`.
- `mode` moves a repository in or out of the `custom` list.
- Turning on a job without `repo` when it covers no project covers all of them. Turning on a job that is off with `repo` starts it for that project only. Turning on an unlisted repository adds it.
- `run` starts the job now without moving its planned times, for one project it covers or for all of them. Refuse it while the job is off there. It may carry `changes`, to apply atomically before the run.
- `accept` adds the proposed job for its repository or stops the named one there. If a job with the proposal's ID exists, turn it on for that repository and override only its frequency. Do not suggest a dismissed proposal again on the same evidence.
- A run or its results alone raise `rev`. Therefore, accept a command based on an older revision unless the settings or proposals it touches changed after it. Refuse it otherwise.
- The browser asks before a change newly permits `main` or `deploy` and then sends `approved: true`. The bot must repeat this check: refuse such a change without `approved`, beyond `limit`, or from a sender or repository that is not authorized to release. This includes null values that fall back to a further goal. Check the stored goal and authorization again immediately before merging to main and before deploying.

### Schedule execution

- Plan the first run at the first matching time after the frequency is saved: the next full hour, or the next `time` on a permitted day. Later runs follow every `every` units. Count weeks from the Monday of the first run's week. Persist the plan.
- After downtime, run a job at most once for all its missed times, then continue with the plan. Skip a time while the previous run of the same job and repository is active. Claim each planned time durably by job, repository and time, so that a restart cannot run it twice.
- Run a skipped local time at a daylight saving change at the first valid time after it, and a repeated one once.
- Stop the run when review or tests fail and never continue to a merge. Publish each run as an ordinary task with its own ID and the usual events, and end a stopped one with `failure`. It then appears among the dashboard's issues.
- Build proposals from the bot's own task history of the last 14 days. Initial rules, to be tuned: the same E2E failed at least 3 times, suggest a daily fix; the same file was fixed at least 8 times, suggest a weekly refactor; 14 consecutive scheduled runs without changes, suggest stopping; reviews waited at least 6 hours on average, suggest a more frequent PR job. For the last case use the ID of the existing PR job.

## Attention

Append one event per line to `data/attention.jsonl` and include `--file data/attention.jsonl` alongside the existing inputs. The event has `type: "attention"` with its payload under `attention`. The dashboard also reads the same records from an already tailed file. The CLI forwards them through the existing stream based on the configured files and fields.

```jsonl
{"at":"2026-12-24T03:30:00Z","type":"attention","attention":{"kind":"index","rev":12,"items":["npm-release"],"bot":{"state":"paused","reason":"Waiting for npm approval","until":"2026-12-24T04:30:00Z"},"answers":true}}
{"at":"2026-12-24T03:30:00Z","type":"attention","attention":{"kind":"item","rev":12,"id":"npm-release","action":"npm","repo":"example/site","title":"Approve the npm release","why":"The package registry needs an account owner to approve publication.","steps":["Open the approval page and approve the pending release."],"url":"https://example.com/approvals","blocks":["Publish the package"],"since":"2026-12-24T03:00:00Z","auto":true}}
```

- `index.items` is the ordered list of distinct active item IDs. Use persistent, increasing positive safe integer revisions for the index and for each item ID independently. The browser keeps the highest valid revision of each and displays only items named by the index with a valid item record. Item and index revisions need not match. A malformed line leaves other records in effect. Without a valid index the dashboard uses its legacy view. Emit the active item records and index together at startup and periodically so bounded history can recover both.
- `bot.state` is `running`, `idle` or `paused`. `reason` (up to 200 units) and the RFC 3339 `until` estimate are optional. The paused status displays the supplied reason as written. `answers` is a required boolean. Set it to `true` once the inbox handler accepts the commands below.
- Item `id` matches `[A-Za-z0-9_-]{1,64}`. Use a stable ID for an outstanding action. `action` is `npm`, `login`, `setting`, `device` or `other`. `repo` follows the `owner/name` rule in Review. `title` is up to 160 units, `why` up to 300, and `steps` holds up to six strings of 200 units each. `reason`, `why` and each step may include newlines and tabs. Contents are plain text.
- Optional `url` is an absolute HTTPS URL, up to 2,048 units before and after browser serialization, without credentials, whitespace or backslashes. Use a trusted destination. Optional `blocks` holds up to five titles of 160 units each. `since` is RFC 3339. `auto: true` means the bot will check completion on its own and remove the ID from the index once confirmed.

### Attention commands

```jsonl
{"tcAttention":1,"op":"done","id":"npm-release"}
{"tcAttention":1,"op":"dismiss","id":"npm-release"}
```

Send one plain inbox `text` string of at most 500 characters using the same transport as `tcPlan`. The body `id` is the item ID, as in `tcPlan`'s `answerTask`. The transport supplies the separate inbox entry ID. Dispatch the `tcAttention` discriminator before chat, validate the command, authorize the authenticated sender for the active item and its repository, and deduplicate by sender and inbox ID. The browser confirms `dismiss` before submitting it.

An inbox acknowledgment confirms delivery. The browser keeps the item until the bot removes its ID from a newer index. If the item still needs attention after handling a command, emit it again with a higher item revision so the UI can accept another response. Keep the index authoritative for automatic completion as well.

## Commands and confirmation

Each `commands` array is a distinct subset of the operations for that record, possibly empty. Advertise an operation only after deploying its inbox handler. An unaware bot could forward raw JSON to Discord. Like plan operations, each command occupies one inbox `text` string beginning with the discriminator shown, without a repo header, continuation or attachments. Limit to 4,000 Unicode code points and the existing request frame size.

```jsonl
{"tcReview":1,"op":"start","repo":"example/site","rev":3}
{"tcReview":1,"op":"stop","repo":"example/site","rev":3}
{"tcOrg":1,"op":"save","rev":8,"changes":[{"path":"run.minutes","value":45}]}
{"tcOrg":1,"op":"testGuru","rev":8}
{"tcOrg":1,"op":"apply","rev":8,"ids":["extend"]}
```

Dispatch these prefixes before ordinary chat, including malformed or unsupported commands. Reject invalid input privately. Authorize the authenticated sender and repository, deduplicate by sender and inbox ID, and require the current revision and advertised operation. Start or stop only the configured develop server for that repository. Never execute browser-provided shell text. Test only the saved guru connection. Schedule commands follow the revision rule in their own section.

Saving and applying require user confirmation of old and new values. Validate the entire nonempty batch atomically. For apply, resolve distinct IDs against open issues in that revision. Reject repeated paths, unchanged values and invalid combinations. Treat paths as exact allowlisted strings. Use only these paths and the value types and ranges above.

| Path | Meaning |
| --- | --- |
| `autoUpdate`, `roles.{intake,work,judge}` | Automatic updates and bot role selections |
| `<tool>.enabled`, `<tool>.plan`, `<tool>.models.<index>` | Tool switch, plan, zero-based model switch |
| `<tool>.<tier>.model`, `<tool>.<tier>.effort` | Existing route selections |
| `<tool>.version`, `<tool>.login` | Request the advertised latest version or request host sign-in with `true` when signed out |
| `guru.{endpoint,model,reasoning,language,mode,remote}` | Guru choices, only when `settings.guru` is present |
| `run.{parallel,minutes,adaptive,sync}` | Execution limits and flags |

An inbox acknowledgment confirms delivery only. The UI waits for a higher revision. Emit the resulting authoritative snapshot even on refusal or failure, retaining unchanged values as appropriate. Mark applied issues `watch` only after applying their changes. A new revision invalidates drafts based on the old settings. Release approval remains a separate, confirmed chat request to merge develop into main and deploy. Continue publishing actual delivery milestones.

## Existing browser features requiring bot support

- Run a CLI build supporting `--inbox` and `--attachments DIR` as described in [Request attachments](protocol.md#request-attachments). Read optional ordered `files` entries with `sha256,size,name,type,path`. Validate regular files, digest, size and containment in the private attachment directory. Pass the verified absolute paths to the worker as untrusted inputs, never as shell syntax. Do not post local paths to Discord.
- Route a leading `[repo: owner/name]\n` to an authorized repository. Preserve any following `[Re: RunID] title\n` reply routing. Reassemble long messages before dispatch. Match only the exact initial marker line after routing headers from [requestParts.ts](../src/requestParts.ts) and the three catalogs' `requests.partMore` and `requests.partLast`. Substitute 1-based decimal `{part}` and `{total}` (2–9 parts). Group by sender, routing and total, require consecutive indices and a final marker, and concatenate bodies without extra separators. Retain final-part attachments. Accept a routing header at the beginning of the reconstructed body as well. Reject ambiguous, expired or incomplete groups. Limit the assembled message to 30,000 code points. Submit one task.
- Attachments in the plan chat: once the handler for plan `ask` commands reads `files` on its inbox entry, add `"files":true` to every plan `index` record. The browser then enables the attach button. It never attaches files to other plan operations. Apply the same file validation as for chat requests and give the verified files to the consultation that answers the `ask`. Without the flag the button stays disabled with an explanation.
- Manual balancer weights require host and scheduler support. Persist automatic/manual mode and validated nonnegative tool and per-model weights. Normalize over eligible, enabled choices with remaining capacity and enforce concurrency limits. Define the all-zero fallback on the host. Publish effective shares through quota records. This version advertises no weight command.

## Long plan chat messages

Once the handler accepts the format below, add `"long":true` to every plan `index` record. The dashboard then raises the plan chat limit from 2,000 to 30,000 Unicode code points. Without the flag it keeps the 2,000 limit and never sends `part` or `parts`.

A threaded `ask` whose encoded command fits one inbox entry has no part fields, even when its `text` exceeds 2,000 code points. Otherwise the browser sends 2–9 commands, each at most 4,000 code points of JSON:

```jsonl
{"tcPlan":1,"op":"ask","id":"q1","thread":"t1","draft":false,"text":"First piece","auto":false,"part":1,"parts":2}
{"tcPlan":1,"op":"ask","id":"q1","thread":"t1","draft":false,"text":" and the rest","auto":false,"part":2,"parts":2}
```

- `part` is 1-based and `parts` is the total. All other fields except `text` are identical across parts. Accept these fields only on a threaded `ask`, and only together.
- Group by sender and `id`. Require consecutive parts and concatenate `text` without separators or trimming. A single piece may be blank. Validate the assembled text as nonblank and at most 30,000 code points, then register one consultation under `id`.
- Each part has its own inbox ID. Only the last part carries `files`.
- After a failed send, the browser resumes at the failed part with the same `id`. Ignore an identical part that was already received, and all parts of an `id` that is already registered. Keep incomplete groups across bot restarts and discard them after an hour.
- Publish the full `text` in the resulting `chat` record, using the existing plan part format to stay within the line limit. The browser reads up to 30,000 code points and 240 parts per record.
