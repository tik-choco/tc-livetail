# Livetail protocol v1

The browser is the client and `livetail serve` is the server. Both use mistlib’s `nostr_auto` mode with the public discovery namespace `inviteSalt = "tik-choco-v1"` and `inviteCode = "tik-choco-public-v1"`. The discovery kind is 25049, the message kind is 25050, and the TTL is 600 seconds. The namespace scopes signaling traffic. Livetail derives private room IDs, authenticates peers and encrypts the messages it sends with reliable delivery to a specific peer and room. Mistlib selects the data path.

Upgrade both endpoints together. Releases from before the current discovery namespace cannot discover newer ones. The room derivation and wire version are unchanged. Releases that share the namespace but only support X25519 can still connect under the [compatibility rules](#compatibility-and-downgrade-rules).

Mistlib tries configured loopback relays first, then loopback relays in the fetched relay list when it needs that list. It uses public relays when no loopback relay is listed or reachable.

## Identity and encoding

Each endpoint persists an Ed25519 signing key. The CLI stores its 32-byte seed in `identity.key` in the Livetail configuration directory. For new pairs the browser uses mistseed's same-origin identity resolution via `ensureSharedDidIdentity`. It can adopt an existing local identity from a supported app and saves its mirror at `tc-livetail:did-identity-v1` in localStorage. The mirror contains a base64 PKCS#8 private key. The browser requires Web Crypto Ed25519 for new identities. Livetail uses local identity storage without a network storage backend.

If an app on the origin replaced that DID through mistseed, its key store (IndexedDB `tc-shared-did-keys`) holds a `replaced:<old DID>` binding. On the next page load the browser follows it, signs with the stored non-extractable key, records the public identity at `tc-livetail-did-public-v1` and removes its own plaintext copy of the old key, provided that the key store has that key. If the new key cannot be read, nothing is written and the browser reports an error. Host pairs and delegations belong to the old DID; see [Renewing the DID](#renewing-the-did).

### Renewing the DID

Livetail's plaintext copy uses a colon (`tc-livetail:did-identity-v1`), unlike the `<app>-did-identity-v1` keys of other apps. Mistseed 0.4.4 and earlier rewrite only the keys with a hyphen, plus the legacy keys they are given. With those versions the old private key stays in Livetail's copy until Livetail is opened again. A mistseed version that offers a new DID must therefore also rewrite the colon key when it holds the DID being replaced, and leave it alone when it holds another DID. Livetail then uses the new key from its copy.

Release in this order:

1. Publish the Livetail change that follows a replaced DID (commit `56cd08a9c7cf`), together with the other apps on the origin.
2. Publish the apps that can replace the DID with a mistseed version that also rewrites the colon key.
3. Only then start offering new DIDs to users.

The notice shown to users must say that the following is needed after the DID is renewed, because the old pairings do not carry over:

1. Reload Livetail, then pair with **each host** again. Saved pairs that record the old DID stop with a request to pair again.
2. If mistl was paired with this browser, pair with mistl again in **Menu → Settings → Pair with mistl**. A delegation is issued to one DID.
3. On each host, find the old DID with `livetail peers list` and run `livetail peers revoke '<old-browser-did>'`. Pairing under the new DID adds a separate entry, and the old one stays valid until it is revoked or expires.

Older pairs without a leaf field use their own original key and are not affected.

### Shared identity record

**Decision:** for now, the browser keeps using its own identity copy and does not take part in the shared identity record that other apps on the origin use. It neither reads nor writes that record, whether in mistlib's local key-value (KV) storage at `tc-shared-did-identity-v1` or in the older method that stores it by content ID (CID), and it does not use the pointer `tc-shared-did-identity-cid-v1` in localStorage. `src/store.ts` calls `ensureSharedDidIdentity` without a `backend`, and mistseed 0.2.0 accesses the pointer and the record only when it is given one.

Livetail still reads some identity data belonging to the origin:

- If it has no identity of its own, it checks the other apps' localStorage copies listed in mistseed's `DEFAULT_LEGACY_KEYS`, in order, and adopts the first valid one. If there is none, it creates a new DID. From then on its own copy takes precedence.
- It follows `replaced:<old DID>` bindings in the mistseed key store, as described above. This store is separate from the shared record.

The reasons are:

- Livetail never writes the record back with the older CID method, so it does not hold up other apps moving to KV.
- Taking part can change the browser's DID, which requires pairing again.
- Keeping the current behavior does not affect existing users, and Livetail can still join later.

As a result, Livetail can have a different DID from other apps on the same origin. This happens when:

- Livetail had no identity and found no valid copy under `DEFAULT_LEGACY_KEYS`, so it created a DID. Examples are using Livetail first, having only the shared record, or having used only apps missing from that list.
- The copy Livetail adopted has a different DID from the shared record.
- The shared record changed later, and no `replaced:` binding leads from Livetail's DID to the new one.

If Livetail joins the shared record, nothing changes for users whose Livetail DID already matches it. For the others, the browser's DID changes:

- Saved pairs that record the old DID as their leaf stop with a request to pair again. Pair with each host again and revoke the old leaf with `livetail peers revoke`.
- A mistl delegation is issued to one DID, so a delegation for the old DID no longer applies. Pair with mistl again to obtain a new one.
- Older pairs without a leaf field keep using their original key and are not affected.

Reconsider this decision when any of the following applies:

- Users need the same DID in Livetail and other apps.
- Livetail can announce the DID change in advance and guide users through pairing again.
- A mistseed update or another change alters how the local copies or the key store work.

If Livetail joins, it must use a mistseed version that supports the KV record, not the older CID method.

### DID and wire encoding

A DID is `did:key:z` followed by the Bitcoin Base58 encoding of the bytes `ed 01` (the Ed25519 public-key multicodec prefix) and the 32-byte raw public key. The fingerprint is lowercase hexadecimal SHA-256 of the raw public key. Mistlib peer IDs are separate from DIDs. The server uses 18 random bytes encoded as base64url per process, and the browser uses a UUID per mistlib node. Transcripts accept distinct client and server IDs, and a room ID, each matching `[A-Za-z0-9_-]{1,128}`.

Text in cryptographic inputs is UTF-8. `||` denotes byte concatenation, `NUL` is a single zero byte, and integers with an explicit width are unsigned and big-endian. Binary fields in JSON use unpadded base64url. Wire packets are UTF-8 JSON objects with `v: 1` and a type field `t`. The maximum encoded packet size is 24,576 bytes.

## Code and room derivation

The CLI generates 16 independent uniform characters from `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (80 random bits) and displays them in four groups of four. Before deriving the pairing key, the endpoints strip hyphens, spaces, horizontal tabs, line feeds, carriage returns and form feeds, uppercase the code and require exactly 16 alphabet characters. The server opens a single invitation at a time, for up to 120 seconds. The browser allows 120 seconds to complete the pairing attempt after joining starts.

Define `KDF(IKM, salt, label, extra)` as HKDF-SHA-256 producing 32 bytes, with `info = "livetail/v1/" || label || NUL || extra`. The omitted salt is HKDF's empty/default salt, and the omitted `extra` is empty.

| Value | Derivation |
| --- | --- |
| Pairing PSK | `KDF(normalized_code, default, "pair psk", empty)` |
| Pairing room ID | Base64url of `KDF(pairing_psk, default, "pair room", empty)` |
| Private room ID | Base64url of `KDF(pair_secret, default, "private room", empty)` |
| Private handshake PSK | The saved 32-byte `pair_secret` |

## Handshake

The same three messages run in either room. The table shows the fields after the version and type.

| Direction | Type | Fields |
| --- | --- | --- |
| Browser → CLI | `hello` | `key`, the browser's fresh 32-byte X25519 public key, and optional `kem: {suite, key}` with its fresh 1,184-byte ML-KEM-768 encapsulation key |
| CLI → browser | `response` | `key`, the CLI's fresh 32-byte X25519 public key, optional `kem: {suite, ciphertext}` with the 1,088-byte ML-KEM-768 ciphertext, and `frame`, the CLI identity proof sealed at server sequence 0 |
| Browser → CLI | `finish` | `frame`, the browser identity proof sealed at client sequence 0 |

The browser sends `hello` when mistlib reports a connected peer and tracks up to eight candidates. The server tracks at most 32 pending handshakes. A pending `finish` expires after 12 seconds. The server admits at most 48 eligible hellos per 15-second window and blocks a room/sender address with four recorded failures within its failure window.

### Hybrid key exchange

The suite `x25519-mlkem768` combines X25519 with ML-KEM-768 (FIPS 203). A current browser always sends `kem` in `hello`, and a current CLI answers an offer with `kem` in `response`. For `field(x) = U16(byte_length(x)) || x`, both sides compute

```text
T = SHA256("livetail/v1/transcript/hybrid" || NUL
           || field(suite) || field(room_id) || field(client_id) || field(server_id)
           || client_x25519_public || server_x25519_public
           || client_mlkem768_key || server_mlkem768_ciphertext)
DH = X25519(local_ephemeral_private, remote_ephemeral_public)
KEM = ML-KEM-768 shared secret (32 bytes)
master = KDF(KEM || DH, PSK, "hybrid session", T)
```

The transcript covers the suite identifier, both X25519 public keys, the ML-KEM key and the ciphertext. Changing any of them changes every session key, so the proof frame fails to open. The keys remain secret while either X25519 or ML-KEM-768 is unbroken. The CLI validates the encapsulation key as FIPS 203 requires. Both sides reject an unknown suite, a `kem` object with missing fields and a wrong length.

### X25519 key exchange

Without `kem`, the handshake is the original one. It remains only for peers that do not support the hybrid suite.

```text
T = SHA256("livetail/v1/transcript" || NUL
           || field(room_id) || field(client_id) || field(server_id)
           || client_x25519_public || server_x25519_public)
DH = X25519(local_ephemeral_private, remote_ephemeral_public)
master = KDF(DH, PSK, "session", T)
```

### Session keys and proofs

Either exchange continues with `subkey(label) = KDF(master, default, label, T)`. Both sides reject an all-zero X25519 shared secret. The subkey labels are `client` and `server` for the two sending directions, `proof` for HMAC, `sas` for the confirmation code, and `pair secret` for the saved secret from the pairing handshake. Private handshakes also derive this last value, but keep using the existing saved secret for subsequent connections.

Each proof is a JSON object `{key, sig, mac, suites}`. Here `key` is the sender's raw 32-byte Ed25519 public key, `sig` is a 64-byte Ed25519 signature of `binding`, and `mac` is a 32-byte HMAC-SHA-256. `suites` is an array of the suites the sender supports, currently `["x25519-mlkem768"]`. Peers that only support X25519 omit it and ignore it on receipt.

```text
binding = SHA256("livetail/v1/binding" || NUL || role || NUL || T || ed25519_public)
sig = Ed25519_sign(identity_private, binding)
mac = HMAC-SHA256(subkey("proof"), binding || sig)
confirmation = U32(first_four_bytes(subkey("sas"))) mod 1000000
```

The role is the ASCII string `client` or `server`. The receiver opens the frame and verifies the MAC and signature for the expected role before accepting the DID. The UI shows the confirmation as six decimal digits, including leading zeroes.

### Compatibility and downgrade rules

| Browser | CLI | Result |
| --- | --- | --- |
| Hybrid | Hybrid | Hybrid |
| Hybrid | X25519 only | X25519 for a new pairing or a pair without a saved suite. The CLI ignores the offer. The browser refuses the response if the pair has a saved suite. |
| X25519 only | Hybrid | X25519 for a new pairing or a pair without a saved suite. The CLI does not answer the hello if the pair has a saved suite. |
| X25519 only | X25519 only | X25519 |

An endpoint accepts X25519 only if both conditions hold:

- The pair has no saved suite. A new pairing has none, even if it replaces a saved pair.
- The peer's proof does not list `x25519-mlkem768` in `suites`. A proof listing it over an X25519 channel means that the offer or the answer was removed on the way, and the receiver rejects the handshake. The proof frame is encrypted and authenticated with the session keys, so removing the entry requires those keys.

A pair made with the hybrid exchange is saved with `suite: "x25519-mlkem768"`, in `peers.json` on the CLI and in the pair record in the browser. A pair saved without a suite keeps its secret, room and expiration. On its first authenticated hybrid connection each side adds `suite` before exchanging application records, and refuses the connection if it cannot save it. From then on that side requires the suite for the pair. The CLI checks before answering a hello and again when it receives `finish`. The browser reads the saved suite again before it accepts an X25519 response, so a suite saved by another tab also applies to reconnects in progress. If it cannot read the pair record, it does not accept the response.

An older release ignores the saved `suite` and can still read the registry, but the current peer refuses to connect to it. The browser then shows a host timeout and keeps reconnecting, because a refusal cannot be authenticated. To return to an older release, pair again. An older CLI also drops the `suite` fields when it rewrites `peers.json` for a pairing or revocation. The next hybrid connection saves them again.

These rules leave the following limits:

- **An X25519-only peer.** The first connection with such a peer uses X25519. Nothing distinguishes it from a peer that chose not to list the suite, so a pairing with an outdated or dishonest endpoint is not hybrid. Neither endpoint displays the exchange in use. A recorded X25519 session can be decrypted later by someone who breaks X25519 and also knows its PSK.
- **An attacker holding the PSK.** Until a suite is saved, someone who knows the pairing code or pair secret can run a separate X25519 handshake with each endpoint and omit `suites`. During pairing, comparing the confirmation and fingerprints detects this. In a private room the Ed25519 signatures prevent it. Someone who also breaks X25519 during the handshake can remove `suites` from the proofs of the real endpoints.
- **Secrets from an earlier pairing.** A pair secret established over X25519 stays in use as the PSK after the suite is saved. The hybrid exchange still protects new sessions if that secret is known. Pair again to replace it.
- **Signatures.** Ed25519 identities, delegations and proofs are not post-quantum. An attacker able to forge Ed25519 signatures and holding the PSK can impersonate an endpoint in a hybrid handshake.

The rules cover the pairing and private rooms. Shared viewing has no key exchange and takes its keys from the invite. The transport's own encryption is separate.

### Optional browser delegation

The browser may include `delegation` inside the encrypted proof when mistseed's same-origin store (`tc-shared-did-delegation-v1`) holds a valid delegation for the signing key. The field is a mistl delegation v1 object `{v, root, leaf, iat, exp, sig}`. The root signs the UTF-8 compact JSON of the claims in the order `exp, iat, leaf, root, v`. Times are RFC 3339 and the signature is unpadded base64url Ed25519. A user can obtain the delegation from `mistl key pair` through the dashboard settings. This uses its own mistseed room on the shared browser node.

The CLI checks the root signature after authenticating the browser proof. It requires version 1, distinct Ed25519 DIDs, the leaf DID of the authenticated key, an issuance time before expiry, and a lifetime up to 400 days. It accepts clocks up to five minutes before issuance or after expiry. The CLI uses strict Ed25519 signature verification. Missing, malformed, invalid and expired delegations leave the handshake authenticated as the leaf alone.

The optional field keeps the wire version at 1. A peer implementing the original proof can authenticate the key, signature and MAC without processing the delegation. The transcript, confirmation, encrypted frames and private room derivation stay the same.

## Encrypted frames

After the proofs, every application record is sent as `{v: 1, t: "sealed", frame: {seq, ciphertext}}`. Proof frames and application frames share the same counters and encryption. The plaintext is UTF-8 JSON, limited to 16,384 bytes. AES-256-GCM uses the sending role's subkey and appends a 16-byte tag to the ciphertext before base64url encoding.

```text
nonce = eight_zero_bytes || U32(seq)
aad = T || U8(1) || U8(role_bit) || U32(seq)
role_bit(client) = 0
role_bit(server) = 1
```

The two directions each begin at sequence 0 and use sequence numbers through 4,294,967,294. A receiver requires exactly its next sequence number and advances after authentication and JSON decoding. A receiver can reject repeated, missing, reordered or modified frames. Livetail does not retransmit individual frames. A fresh handshake gives the new channel fresh keys and counters.

## Pairing and persistence

1. The first browser to complete an authenticated pairing handshake is selected. The CLI displays the browser's leaf DID, any verified root DID, both fingerprints, and the six-digit confirmation. It marks a verified root listed in `allow_roots` as a trusted root. Both the confirmation check and explicit approval still apply. The browser displays the host DID, both fingerprints and confirmation. Compare the confirmation and fingerprints across the two endpoints before approving.
2. Each side sends a sealed `{t: "approve", allow: true}` if it approves. A browser decline sends `allow: false`. A CLI decline ends the pairing and attempts a sealed `close` when it has a channel.
3. After both approve, the CLI saves the leaf DID, derived `pair_secret`, expiration, and any root verified at pairing time in `peers.json`, then sends `{t: "paired", expires}` and joins the private room. `expires` is a Unix timestamp in seconds based on the CLI's clock, 30 days from approval by default. Re-pairing the same browser DID replaces the entry and closes the old private room.
4. After accepting both approvals and the future expiration, the browser saves the host DID, its own leaf DID, secret and expiration in IndexedDB. It sends `{t: "stored"}` and starts the private-room handshake. The CLI reports success on `stored` or on an authenticated handshake in the new private room. It waits up to five seconds after saving the entry, bounded by the invitation deadline. On failure or timeout, the CLI removes the new entry, leaves its private room, and restores any previous entry. It rejoins the previous room if that entry is still valid.

On the same origin, the browser migrates pair records and their original keys from the `livetail-v1` IndexedDB database to `tc-livetail`. The browser removes the old database after the copy commits. Records with no local leaf field still use the original non-extractable Web Crypto private key or the original AES-wrapped seed. New pairs use the mistseed identity, whose app-local mirror is migrated to `tc-livetail:did-identity-v1`. If the original key is missing, pair again. Pairing with a different browser DID creates a separate registration, and the old leaf can be revoked independently.

## Private rooms, streaming and resume

At startup the CLI joins the private room for each unexpired peer. It retries a reported private-room join failure after five seconds. Each private connection uses a fresh handshake with the saved secret as PSK. The browser checks the server DID against its saved host DID. The CLI checks the authenticated leaf DID against the DID assigned to that room and requires the pair to be unexpired. Delegation and `allow_roots` are informational for pairing and grant no access to private rooms. `peers list` shows the root verified during the pairing handshake, even after the delegation's validity window ends. The CLI tracks one active session per private room. A newly authenticated session in that room replaces the previous session.

All records below are sealed. Each record is a JSON object with a `t` field and the listed fields.

| Direction | Type | Fields and handling |
| --- | --- | --- |
| Browser → CLI | `ready` | Optional `stream` and `cursor` for resume. The browser omits both on a fresh connection, and the server also accepts JSON null for either field. Optional `defer: {field, values}` and `replay_window` negotiate replay extensions. |
| CLI → browser | `view` | `settings` (the configured view JSON), `stream` (the stream ID), `cursor` (the starting position), `gap` (a boolean), optional `replay_until` (the snapshot's ending cursor), optional `deferred_from` and `replay_window`, and, with `--inbox`, `requests: true` and `attachments: {max_bytes, max_files}`. The browser clears its event view when `gap` is true. |
| CLI → browser | `view_update` | `settings` (the new view JSON). Sent after the initial `view`. The browser applies it to retained events and keeps its stream and cursor. This record needs no acknowledgment. |
| CLI → browser | `events` | `cursor` (the position after this batch) and `events` (an array of `{at, data}` objects). `at` is Unix time in milliseconds and `data` is the JSON event object after CLI filtering. |
| Browser → CLI | `ack` | `cursor`, which must equal the oldest outstanding batch's ending position. |
| Browser → CLI | `history` | `id`, `match: {field, value}`, `snapshot`, `before`, and optional `deferred_value`. Requests one page from a view advertising `deferred_from`. |
| CLI → browser | `history_page` | `id`, `next` (the next inclusive upper cursor or null), `gap` (a boolean), and `events` (an array of `[position, {at, data}]` pairs, newest stream position first). |
| CLI → browser | `ping` | No fields. Sent after eight seconds of inactivity when no batch or ping is outstanding and there are no events to send. |
| Browser → CLI | `pong` | No fields. Answers `ping`. |
| Browser → CLI | `request` | `id` matching `[A-Za-z0-9_-]{1,64}` and string `text`, plus optional [`files`](#request-attachments). The CLI trims surrounding whitespace and requires 1–4,000 Unicode code points. The sealed plaintext still has the 16,384-byte limit. |
| CLI → browser | `request_result` | `id` echoes the request ID and `ok` is a boolean. A refusal has `ok: false` for disabled submissions, invalid content, rate limits or write failures. If an invalid ID is too large to echo within the frame limit, the refusal has an empty ID. |
| Browser → CLI | `revoke` | No fields. Removes the authenticated browser's registration. |
| Either | `close` | `reason`, a string. An incoming `close` terminates the browser attempt without automatic retry. The browser normally ends by leaving the room. |

The CLI recursively limits string values to `string_chars` Unicode code points (default and maximum 8192). If the serialized `{at, data}` exceeds 16,205 UTF-8 bytes, the CLI shortens string values in descending order of their JSON-encoded size until the event fits. Each shortened string ends with `…`, which counts toward both limits. The CLI drops an oversized event if shortening its string values still leaves it above the limit.

Accepted events advance an ordinal cursor in a stream with a new random ID per CLI start. The CLI keeps history in memory, bounded by `history_events` and 32 MiB of accounted serialized event data. It considers up to 64 cursor positions per batch with a budget of 15,000 event bytes, including one byte of allowance per event. An event that exceeds the batch budget is sent on its own. A history time filter can omit events while advancing the cursor, so an empty batch is valid. The browser validates the cursor advance, calls its event handler and then sends the acknowledgment. The default is one outstanding batch. A browser can request a positive integer `replay_window`. The CLI echoes the accepted window in `view`, capped at eight. During replay it fills that many slots and refills them on ordered acknowledgments, including between file polls. Each outstanding batch retains its own 18-second response deadline. The live stream starts after the final replay acknowledgment and uses one outstanding batch. A cursor gap waits for outstanding acknowledgments before sending a replacement view.

When present, `replay_until` is the stream head at the time the CLI prepares `view`. It is at least `cursor`, and equality means there is nothing to replay. A replay batch ends at or before `replay_until`, and live events follow in a separate batch. The dashboard displays private replay incrementally, with a progress indicator while results can still change. During private replay the visible time window follows the latest event loaded so far, and returns to the current time at completion. It counts received stream event objects and finishes replay at the ending cursor, including after an empty batch. Older browsers can ignore the replay boundary. Updated browsers accept views without the boundary or extensions and handle those batches with the original limits.

An optional `defer` selects replay events whose top-level `data[field]` is a string exactly equal to any string in `values`. Field names are 1–64 UTF-8 bytes, with 1–8 nonempty values of up to 1,024 UTF-8 bytes each. A view advertises acceptance with `deferred_from`, the exclusive lower bound of available deferred history. The upper bound is `replay_until`. The bounds describe the retained time window even when the main stream resumes at a later cursor. In this mode replay batches may advance across any number of omitted positions up to `replay_until`, including an empty final batch. The 64-event and byte limits still apply to the emitted records. Every live event after the boundary is sent with its usual stream position. Older CLIs ignore the optional fields in `ready`, and browsers only request history after seeing the capability.

Each history request identifies the view by setting `snapshot` to its `replay_until`. Set `before` to that cursor for the first page and to `next` for the following page. This upper bound is inclusive, and must lie between the advertised bounds. A page includes only entries eligible for deferral whose top-level `data[match.field]` exactly equals the string `match.value`. The same field and value length limits apply. An optional `deferred_value` narrows the page to a single value from the negotiated deferral. The CLI applies the same `history_hours` cutoff as the view, including when event times are out of order. If retention has overtaken the lower bound and may have removed eligible history, the response sets `gap: true`. A request for a superseded snapshot receives an empty gap page.

History IDs match `[A-Za-z0-9_-]{1,64}`, with up to four outstanding requests per private session and no duplicate outstanding IDs. Invalid requests follow the existing unexpected-record handling. A page contains up to 64 events with a budget of 15,000 bytes accounting for the event and its position. One larger event can occupy its own page within the existing plaintext limit. The CLI returns `next: null` once there are no more matches. Pages need no acknowledgment and leave the live cursor, batch deadlines and heartbeats unchanged. The dashboard fetches steps for running tasks and as needed by details, review and organization views. It fetches logs for task details. It uses the stream positions to merge overlapping results in memory.

Repeated `livetail serve --file` options feed the same stream and retain the same ordinal cursor format for replay, acknowledgments and resume. Initial file snapshots are merged by effective event time (`timestamp_field`, with the usual fallback). Ties use input order and then line order. Live input from a poll is ordered by time, and a later poll can deliver older timestamps. History count, byte and time limits apply across the combined stream. Multi-file events add a top-level `file` tag to the event's `data` using the basename without its last extension. If the original object has `file`, the source tag uses the reserved `_file` key. The CLI inserts the tag after filtering and applying the character limit, before enforcing the event byte limit. Single-file events keep the previous data format.

The browser keeps its last accepted stream and cursor in memory across automatic reconnects within the current connection run. A valid resume request names the current stream and a cursor between the oldest retained position and the head, inclusive. The accepted browser cursor can be ahead of its last delivered acknowledgment. On both initial connections and reconnects, the CLI applies the `history_hours` cutoff to all events retained through the head when it sends `view`. Replay starts before the first retained event within the window, or at the head if none qualify. With a valid resume request, replay starts at the later of that position and the supplied cursor. The CLI also omits older events encountered later in the same replay, even when timestamps are out of order. Without a valid resume, the CLI sets `gap` if a stream or cursor was supplied or history within the window was evicted. A connected browser whose cursor falls behind receives a replacement `view`. Reloading or manually starting a connection starts without a stored cursor.

For private attempts the browser initially allows 32 seconds and resets a 25-second receive timer on stream records (`view`, `view_update`, `events` and `ping`). On nonterminal failure the client starts another private attempt after a delay starting at one second and doubling up to 15 seconds. It stops starting attempts once the saved pair expires.

`livetail serve --file events.jsonl --inbox requests.jsonl` enables submissions. The inbox is a separate regular file with mode `0600`. The CLI creates it if needed and refuses symlinks and files also used as `--file` inputs. Each accepted request appends one JSONL line such as `{"id":"r_1","at":"2026-01-26T17:00:56Z","from":"did:key:z…","text":"Please review this run"}`. The `at` timestamp is RFC 3339 UTC and `from` is the authenticated browser DID. The CLI replies with `ok: true` after syncing the append and keeps the text out of its logs.

Each browser DID can submit up to 10 new valid requests in a rolling minute. The host remembers the last 128 successful IDs per DID in memory and acknowledges a valid retry of a remembered ID without appending it again or charging the rate limit. This state survives reconnects to the running host. Both accepted and refused requests leave the stream's cursor, batch acknowledgments and heartbeat deadlines alone. Malformed record shapes follow the existing unexpected-record handling.

For dashboard chat messages up to 30,000 Unicode code points, the browser can send up to nine ordinary requests. Each repeats the routing prefix and includes a numbered continuation line. The browser waits for each acknowledgment before sending the next part and reserves room for attachment metadata on the final part. Threaded plan `ask` commands can [continue across requests](bot-contract.md#long-plan-chat-messages) when the bot supports it. Other plan commands retain their own limits.

### Request attachments

Attachments use the existing paired v1 channel. The first `view` of each private attempt must advertise both `requests: true` and `attachments: {"max_bytes":26214400,"max_files":10}` (example defaults). The limits are positive integers. A missing or invalid capability leaves attachments disabled, even if a later `view_update` advertises them. Older CLIs can close the connection on unknown records. Older browsers can ignore the new field and keep sending text. Shared rooms have no upload or submission records.

| Direction | Type | Fields and handling |
| --- | --- | --- |
| Browser → CLI | `upload` | `id` matching `[A-Za-z0-9_-]{1,64}`, `sha256` (64 lowercase hexadecimal characters for the whole file) and `size` (raw bytes, zero through `max_bytes`). Use a fresh upload ID for each announcement, independent of the request ID. |
| CLI → browser | `upload_state` | `id`, `ok: true`, `offset` after an announcement or verified completion. An offset equal to `size` means complete, including a duplicate or an empty file. A refusal has `id`, `ok: false` and no offset. IDs longer than 64 bytes are echoed as an empty string. |
| Browser → CLI | `chunk` | Active upload `id`, `offset` at the start of this chunk and `data`, unpadded base64url of 1–11,264 raw bytes. The offset must equal the current accepted length and the chunk must fit the remaining bytes. |
| CLI → browser | `chunk_ack` | `id` and `offset` (the new accepted length) for each non-final chunk. The final chunk receives only `upload_state`, after verification and storage. |

Sizes and offsets are nonnegative JSON integers counting bytes. All records, including the final request with metadata, must fit the 16,384-byte plaintext limit. The browser hashes each Blob in 1 MiB slices, announces one file at a time and reads chunks starting at the returned offset. It allows eight unacknowledged chunks and requires replies in order. A chunk acknowledgment can cover buffered bytes. After a disconnect, the next announcement's offset is authoritative. Each new `upload` flushes and replaces the session's previous upload. Closing the session drops the writer and keeps the partial. A competing writer for the same digest, an invalid ID, digest, size, offset or payload, a rate limit or a storage failure yields a refusal. A refused transfer needs a new announcement. Malformed record shapes retain the normal unexpected-record handling.

Upload records share the ordered frame counters. They leave event cursors, outstanding batch acknowledgments, pings and stream response deadlines unchanged. The browser gives each upload 20 seconds for the first reply and refreshes that timeout on each valid acknowledgment. If a connection fails during upload, the request flow waits up to 45 seconds for a new authenticated view of the same host and retries the upload phase once, announcing the files again. Completed files are skipped. No frames are retransmitted. A failed final `request` needs an explicit retry. Identical text and ordered file metadata reuse the pending request ID within the connection run.

With `--inbox`, the CLI creates a sibling directory named by appending `.files` to the inbox filename. `--attachments DIR` overrides the directory. Use a dedicated UTF-8 directory with mode `0700`. The CLI refuses a symlink or a directory with other permissions. `--attachment-max-mb N` sets the per-file limit in MiB (positive integer, default 25, 1 MiB = 1,048,576 bytes). Both options require `--inbox`.

The CLI locks `.part-<sha256>` during transfer, hashes any existing prefix once, then hashes incoming bytes while buffering writes in 256 KiB. It deletes a partial on hash mismatch. After checking size and SHA-256, it flushes and syncs the file once, renames it atomically to `<sha256>` without an extension and syncs the directory. Both files use mode `0600`. A completed file of matching size requires only a metadata check. All paired browsers share this store. Startup removes unlocked partials older than 24 hours. Completed files remain until the operator removes them, including uploads never referenced by a request. Treat uploaded files and their metadata as untrusted.

Each authenticated browser DID has a 256 MiB budget per rolling ten minutes, retained across reconnects to the running CLI. It covers decoded chunk bytes, 16 KiB per non-deduplicated start to bound abandoned partials, and resumed prefix bytes up to 25 MiB per resume to bound repeated hashing costs. Charges within one second are grouped and expire ten minutes after the group's last charge. Completed-file hits cost nothing.

The optional `request.files` array contains at most ten objects with `sha256`, `size`, `name` and optional `type`. Every digest must identify a completed regular file of that exact size within the limit. The CLI takes the basename after the last slash or backslash, removes control characters, truncates at a UTF-8 boundary to at most 255 bytes and trims whitespace. Empty names, `.` and `..` become `file`. The MIME string is limited to 128 Unicode characters without control characters and defaults to an empty string. Names and types are metadata only. The browser supplies text such as `📎 a.png, b.zip` for a file-only submission. The same trimmed 1–4,000 character rule always applies.

The inbox omits `files` for text-only requests. Otherwise the CLI adds the absolute local `path` to each file in order. It keeps filenames, contents and request text out of diagnostic logs. An example line for an empty file follows.

```jsonl
{"id":"r_2","at":"2026-01-26T17:02:00Z","from":"did:key:z…","text":"📎 empty.txt","files":[{"sha256":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","name":"empty.txt","type":"text/plain","size":0,"path":"/home/user/requests.jsonl.files/e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}]}
```

## Shared viewing (wire v2)

`livetail serve --share` opens a separate room using the same mistlib discovery namespace. The host generates an independent 32-byte random room ID, a 32-byte AES-256 key and an Ed25519 signing key. The invite fragment is `#share=2.<room>.<key>.<host-public-key>` with unpadded base64url fields. The dashboard strips it with `history.replaceState`, imports a non-extractable AES key and a non-extractable request MAC key, and stores them with the public key in IndexedDB. Tab session storage identifies the selected room for reloads. The private pairing channel continues to use wire v1 and its own rooms.

### Wire and authentication

A host packet is UTF-8 JSON `{v:2,t:"share_host",nonce,ciphertext,sig}`. Binary fields use unpadded base64url. AES-256-GCM encrypts one JSON record with a 128-bit tag. The additional data is the UTF-8 string `livetail/share/v2/host\0<room>\0<sender>\0`, where `\0` denotes a zero byte and `sender` is the original mistlib node ID. Ed25519 signs the additional data followed by the 12-byte nonce and the ciphertext including its tag. The browser verifies with the public key from the invite before decrypting or applying records. This binds frames to the room and originating node even when another viewer forwards them.

The nonce is four zero bytes followed by an unsigned 64-bit big-endian counter. The host uses a single counter across all broadcast and directed frames and consumes a value before attempting encryption or delivery. It stops sealing on overflow. The group key is drawn independently from the OS RNG on start and on each rotation, and it is held only in memory. This gives deterministic nonce uniqueness within a key generation, with reuse of a key across generations limited by the collision probability of a 256-bit random draw. Client requests use a separate HMAC key and have no AEAD nonce. Host frames retain the 16 KiB plaintext and 24 KiB wire caps.

A browser request is UTF-8 JSON `{v:2,t:"share_request",body,mac}` up to 1 KiB. `body` is a JSON string carrying a record. The HMAC-SHA-256 key is 32 bytes from HKDF-SHA-256 of the invite key, with the default zero salt and info `livetail/share/v2/request`. Authenticate the UTF-8 bytes of `livetail/share/v2/request\0<room>\0<sender>\0` followed by those of `body`. Requests include `session` (16 random bytes, base64url), an increasing safe-integer `seq` and `beacon` from a recent signed head. The host accepts its current beacon and the previous three. Separate per-session sequence checks for joins and history allow the two request flows to proceed independently. Directed responses echo `session` and `request` (the request's `seq`).

| Direction | Record | Fields and purpose |
| --- | --- | --- |
| Host → room | `head` | `stream`, `head`, `oldest`, `beacon`, `revision`, `settings`. Sent every three seconds and promptly on config reload. `beacon` increases on each announcement, while `revision` increases on config changes. |
| Host → room | `live` | `stream`, `start`, `end`, `events`. The interval is `(start,end]`, with one event per cursor position. One encryption, signature and empty-destination broadcast per batch. |
| Browser → host | `join` | Requests admission or renews the viewer's lease. |
| Host → browser | `presence` | `accepted`. A false value means all slots are in use. |
| Browser → host | `snapshot` | Requests a starting range for an initial snapshot. |
| Browser → host | `history` | `stream`, `after`, `through` and optional `cutoff` from a snapshot. Requests one page within that range. |
| Host → browser | `snapshot` | `stream`, `start`, `head`, `cutoff`, `gap`. Gives the start and fixed end of a snapshot, including as a replacement when a requested range is gone. |
| Host → browser | `history` | `stream`, `start`, `end`, `events`. A page of at most 64 cursor positions with the same event byte budget and single-event exception as private batches. A snapshot cutoff can filter events without changing their cursor positions. |
| Host → room | `closed` | Best-effort rotation notice under the outgoing key. The host stops answering in the old room and leaves it when it rotates. |

### Admission and catch-up

A verified head identifies the host. The dashboard requests admission every 1.5 seconds and renews it every six seconds once admitted. The CLI counts seats by session ID and associates each seat with the node that most recently renewed it. History requests must come from that node. The dashboard stores its session ID and increasing request sequence in tab session storage per room, so a reload or reconnect renews the same seat even at capacity. The lease expires 30 seconds after the last accepted join. The limit defaults to 30 and is set by `--share-limit`. The host logs changes in the viewer count. It limits presence replies to 120 per second, with one successful heartbeat per session per second. Only admitted sessions can request history. History responses are bounded to one page per request, one request per session per 40 ms and 120 pages per second total. Requests have no pairing or registry operations.

Each browser attempt allows 32 seconds for WebRTC setup and the first verified head. After the first head, the attempt ends if 10 seconds pass without a newer signed head, allowing three broadcast intervals plus one second of slack. The attempt also ends 15 seconds after the first verified head or the most recent accepted presence, whichever came later. This allows two six-second renewal intervals plus three seconds of slack and starts recovery within the 30-second host lease interval. A late accepted reply can renew the presence deadline if it matches a join sent less than 15 seconds ago in the current attempt and the join is newer than the last accepted reply. The dashboard shows **Reconnecting** and rejoins after temporary failures, including a full room. Its backoff starts at one second, doubles to 15 seconds, and uses 80–100% of the delay at each step. Admission resets the backoff.

A verified `closed` frame or a host-signed frame incompatible with the invite ends retries. Frames with invalid signatures are counted and discarded because anyone in the room can send them. A viewer that misses the best-effort rotation notice or opens an old invite after rotation can observe only the absence of a responding host and continues retrying.

The initial or replacement snapshot uses at most the latest 256 positions and 512 KiB of accounted retained event data, subject to `history_hours`. The browser keeps up to 32 live batches during replay or while waiting for missing positions. It applies contiguous positions in order, trims overlapping broadcasts and ignores already applied positions. Within a page, reconnecting preserves the applied cursor and resumes with history requests. A page reload rebuilds the local view from an initial snapshot. If an announced head or a later live batch is ahead of the applied cursor, the browser requests the missing range. History pages can bridge dropped broadcasts, including when there is no later event. An evicted or mismatched cursor causes the host to return a snapshot with `gap` set. The dashboard shows its existing history-gap notice and rebuilds the projection before continuing. Broadcast delivery does not wait for per-viewer acknowledgments.

### Transport options

The transport floods broadcasts over neighbors with duplicate suppression. The CLI options `--share-max-connections` and `--share-hops` set mistlib's connection limit and relay hop count, which default to 30 and 2. Directed catch-up replies and broadcast frames can arrive out of order or be dropped. The admission limit counts application sessions and gates history. Invite holders who implement their own receiver can decrypt the room's live broadcasts.

## View settings (schema v2)

An optional `view` key in `config.toml` contains a JSON object up to 8 KiB when compactly encoded. Both wire protocols carry view schema v2. The server validates the known options and checks the file modification time about every two seconds. When the validated view changes, the next shared `head` carries the new settings. The server also sends a sealed `view_update` to each active v1 browser, including while a batch acknowledgment or `pong` is pending. The normal replay and timeout state continues. Each new or resuming v1 session gets the current settings in its initial `view`. Invalid edits leave the previous view in use. Support for `view_update` requires an updated dashboard.

- Optional top-level `"layout": "workbench"` displays the workbench. Omitted or unrecognized values select the general dashboard. The workbench defaults to `task` for identity, `name` for labels and `at` for time. Its default stage and outcome mappings cover work lifecycle events such as `queued`, `working`, `checking`, `done` and `failed`. View settings can override those mappings.
- Untyped usage events contribute numeric `costUsd` by `kind`. The estimated cost per success divides the period's total by the number of tasks with the `succeeded` outcome in that period.
- Optional workbench telemetry uses standalone events with RFC 3339 `at` and no `task`. A `host` event can include `cpu` (percent), `load` (up to three averages), `mem` and `swap` (`{used,total}` in bytes), `disks` (`[{name,free,total}]` in bytes), and `top` (`{command,cpu}`). New hosts send readings every 15 seconds and can include `cores` (percent by core), `procs` (`[{pid,command,cpu,mem,seconds,task}]`), `processes`, `running`, and `uptime` (seconds). CPU per process can exceed 100%, and process memory is a percentage. A `quota` event can include `providers` (`[{name,windows:[{name,usedPercent,resetsAt}],share}]`). `share` is the observed delegation percentage, from 0 to 100. Both cards use the latest reading and show its timestamp after five minutes.
- `typeField` selects the event type and defaults to `type`. It accepts one path or an ordered array of up to 16 paths. The first present value wins, including JSON `null`. Optional `time` selects the timestamp path. It accepts RFC 3339 strings or nonnegative integer Unix timestamps, interpreted as seconds below 100 billion and as milliseconds otherwise. The envelope's `at` is the fallback and carries the CLI's event timestamp.
- Optional `window` accepts `5m`, `30m`, `1h`, `6h` or `24h` as the default dashboard range. A saved browser selection takes precedence, and `30m` is used when neither is set.
- `entity` accepts `id` (ordered paths), `label` (path), `fields` (paths), `stages` (ordered `{name,on}` with event type arrays), `done` (outcome to event type arrays) and `staleAfterMinutes` (1–10,080, default 30). The first matching stage starts an entity. A terminal match ends it and takes precedence over a stage match. When multiple entries match, use the first stage or outcome. Consecutive matches for the same stage keep its original entry time. IDs are finite numbers or nonblank strings scoped by path. The first present ID identifies a new entity, and any event with multiple IDs unions their aliases. Browser projection orders events by time with arrival order breaking ties. Terminal entities can still receive metadata updates. With more than one stage configured, a match for the first stage reopens an entity whose outcome is not `succeeded`, so a run resumed under the same ID ends with its latest outcome.
- `entity.measures` maps up to 16 names to numeric event paths. Every record linked by an ID alias contributes each finite number at those paths. `expireAfterMinutes` (1–10,080) optionally closes an open entity with the `lost` outcome after inactivity. A real terminal record can replace that inferred close. The separate stale threshold highlights visits in progress based on stage age.
- `entity.detail.fields` optionally selects and orders up to 32 summary paths, defaulting to `entity.fields`. `entity.actor` combines up to 16 paths using the latest non-empty scalar at each path. `entity.flags` maps up to 16 names to a required event `filter` and an optional localized `title`. Any linked event matching the filter sets the flag. Flag qualification and measure totals use all retained records for the job, including records before its first stage or after it closes.
- The browser indexes each record by its linked job. The drawer opens from job controls or a `#entity=<id>` fragment when the job's retained history becomes available. An unqualified ID matches the first configured ID path with that value. Generated fragments add a scoped key when needed to identify a specific job. Event details show the effective time, configured type, and `_file` or `file` source tag when present. Event string values with an absolute HTTP or HTTPS URL can be followed from the dashboard.
- `panels` is an ordered list with up to 16 entries. Each has a `kind` and optional `title`. A title can be a string or a map keyed by `en`, `ja` and `zh`, with fallback from the current language to English to any available translation. Omitted titles use translated defaults. The browser ignores unknown panel kinds and invalid settings and supplies default panels when no valid entries remain. Legacy `groupBy`, `duration` and `failures` are used as defaults when applicable.
- Each `entity.stages` entry accepts an optional `title` using the same string or locale-map format as panel titles. Without a title, the browser uses the stage name.
- `active` accepts `columns` and `sort`, including configured measure names and a `flags` column. It shows all open entities from retained data and marks them stale when the current stage reaches the configured threshold. `stages` shows current counts and oldest stage ages, along with exits and duration percentiles for visits ending in the selected window. Its bottleneck is the stage with the greatest current count multiplied by oldest stage age, with ties resolved by stage order. It also summarizes entity counts and measure totals by outcome.
- `graph` shows stage visits for open jobs and recently closed jobs in the selected window. Its optional `groupBy` field path defaults to the first `entity.fields` entry or `repo`. Optional `recent` sets the maximum number of closed jobs shown (1–50, default 8).
- `outcomes` optionally accepts `by` (entity field or `flag:<name>`), `measure` (measure name), and a boolean flag filter such as `{"flag:reviewed": [true]}`. Open entities and entities whose closing time falls in the selected window contribute to one row per populated group. A group missing its `by` field appears last. The table omits outcome columns with zero entities across all groups. Each measure displays the total, the average among succeeded entities, and the total among failed, parked and lost entities. An omitted measure selects all measures. The `stages` outcome summary omits outcomes with zero entities.
- `kpi` accepts one to 16 tiles. Each has a `metric` of `successRate`, `closed`, `medianDuration`, `measurePerSuccess` or `eventCount`, plus optional `title`, `filter`, `by`, and `better` (`higher` or `lower`). Job metrics use the closing time, and count tiles use the event time. The preceding window has the same duration and ends just before the start of the current window. Success rate defaults to `succeeded` divided by all jobs with `succeeded`, `failed` or `lost` outcomes. `successOutcomes` and `failureOutcomes` override those lists. `measurePerSuccess` requires a `measure` name and also accepts `successOutcomes`. `by` accepts `flag:<name>` at panel or tile level, with the tile taking precedence. Panel and tile filters are ANDed. Job metrics accept boolean flag filters. `eventCount` additionally accepts event field filters, and evaluates flag filters against the linked job. An unlinked event has no flags.
- `timeline` accepts `laneBy` (entity field), `hours` (1–168, default 6), `measures` (array of measure names) and `versionMarks` (boolean). With markers enabled, it uses the first configured Versions panel's version field and marks, or the default `version` path.
- `versions` accepts `field` (default `version`), `short` (1–160, default 7), `marks` (`filter`, `by` and optional `note`), `notes` (`filter` and `text`), `measure` (measure name) and `failureBy` (event path). Retained rows are ordered by first sighting, newest first. An identifier of at least seven characters can resolve to a unique longer identifier with that prefix. The resolution also applies to notes, marks and entity counts. Notes only annotate a version. Mark events can count toward first and last sightings. Each entity's version comes from its earliest linked event. Success rate uses all closed entities as its denominator, duration percentiles use closed entities, and the configured measure is averaged over succeeded entities. Failure ranking uses the field at the failed exit.
- `rate` takes `by` and `bucketMinutes` (1–1,440, default 5). `breakdown` takes `by` and `top` (1–50, default 10). Both optionally take a `sum` path to aggregate finite numeric values with compact locale formatting. `latest` takes `columns` and defaults to timestamp, type and full forwarded data.
- `rate`, `breakdown` and `latest` use the dashboard time window and support a `filter` object. Every field must match a listed scalar by exact JSON type and value. An empty list matches nothing. Event paths use dotted notation, and `type` in these panels refers to the configured type path.
- The browser holds up to 100,000 events and trims older arrivals in blocks at capacity. Reloading settings rebuilds the entity projection from those events. A stream gap clears the previous projection and retained browser history.

If the CLI filters fields with `--fields`, include the top-level keys used by the view. Timestamp extraction for the envelope still happens before field filtering. See the [pipeline configuration example](../README.md#configuration).

## Revocation and expiration

`livetail peers revoke <browser-did>` deletes the CLI registry entry. With the CLI running, it also discards pending and active sessions, attempts to send an authenticated `close` with reason `Pair revoked` to an active browser, and leaves the private room. An authorized browser can request the same deletion with `revoke`. The browser's **Remove** UI first deletes its local pair and attempts the remote request when that host has an active stream. Otherwise the removal is local. If the browser receives a `close` with a reason beginning `Pair revoked`, it deletes the saved host entry. The notice is best effort.

Expired entries cannot authenticate or continue streaming. The CLI leaves their rooms and attempts `close` with reason `Pair expired`. An expired entry can still appear in `peers list`, and a subsequent pairing write prunes expired CLI entries. Removing a pair cannot undo disclosure of previously received events.

## Threat model

- Livetail encrypts the identity proofs, view settings, control records and forwarded JSONL data end to end. A relay or transport participant without the relevant secrets and identity cannot authenticate as a paired endpoint or read or modify authenticated records. The first handshake authenticates possession of the code and of the keys shown during approval. Comparing the confirmation on a trusted channel binds approval to the intended exchange.
- Fresh ephemeral keys protect recorded sessions from later disclosure of the pairing code, saved PSK or signing key alone, assuming the ephemeral private keys and session keys stay secret. With the hybrid suite this also holds if either X25519 or ML-KEM-768 is broken later. The [downgrade rules](#compatibility-and-downgrade-rules) list what remains for X25519-only peers and for authentication. A pairing room ID is a deterministic offline verifier for guesses of the code. The random 80-bit code and short invitation lifetime are part of the design. A leaked code lets another participant enter the approval flow or prevent the intended pairing.
- Network observers may learn addressing, timing and message sizes. Mistlib signaling can expose connectivity metadata such as IP addresses to participants. A relay or participant can disrupt discovery or delivery, and flooding or dropped frames can end a session. Stable private rooms allow attempts in the same room to be correlated by a party that can observe the room.
- Security assumes trusted CLI binaries, browser code and devices. Scripts running in the dashboard origin can access pair records and use stored signing keys. The PKCS#8 mirror also allows scripts or a browser profile copy to take the shared private key elsewhere, unlike the non-extractable native keys used by older pairs. File permissions protect the CLI's local key and peer registry from other local users under normal OS permissions. The protocol cannot protect logs from local access, compromised endpoints, a malicious dashboard build or a recipient who saves or shares received events.
- Shared invite holders can read, save and redistribute data or forward the invite. A leaked invite can decrypt captured traffic for its generation. Rotation replaces the room and keys for future traffic. Current or former viewers can keep data already received. The group key lets viewers create ciphertext and authenticated viewer requests. Only the host signing key authorizes the dashboard's live data, history and settings. The link proves possession of the viewing credential and carries no individual identity.
- Anyone holding an approved pair can submit text and files to the local inbox while `--inbox` is enabled. Shared viewing credentials grant read-only access and cannot authorize submissions.
- Viewers may connect to each other as P2P neighbors and see each other's IP addresses. Same-origin dashboard scripts can access and use stored viewing keys even though the imported Web Crypto keys are non-extractable. Use synthetic or publishable data for public demos and distribute links only to the intended audience.
- Field selection and string limits restrict the data forwarded by the CLI. They do not identify secrets or redact sensitive values inside the fields an operator allows.

The Rust fixture (`cargo run --manifest-path cli/Cargo.toml --example protocol_fixture vectors`) generates v1 test vectors from fixed test keys. When Cargo is on `PATH`, the browser protocol tests generate a fresh set of vectors and exercise both directions, including the optional delegation. They also cover the hybrid exchange, each combination with an endpoint that behaves like an X25519-only release, and rejection of downgraded or modified handshakes. The fixture modes `hybrid`, `open` and `pinned` run the CLI's handshake code, and `original` reproduces an X25519-only CLI. The `shared` fixture exchanges a signed head, a browser join request and a signed presence reply over standard input and output.

## Workbench activity records

Optional JSONL records use RFC 3339 `at`. Work events can include a top-level `branch`.

- `type: "log"` has `task`, `repo`, `role` (`user|ai|tool|out|sys`), `text`, and optional `truncated`.
- `type: "worker"` has `task`, `repo`, and `worker: {id,n,title,backend,model,tier,state,limitMinutes,elapsedMs}`. Backends are `claude|codex|agy`. States are `running|done|failed`. The newest record wins for each task and worker ID.
- `type: "step"` has the job ID in `task`, optional `repo`, and `step: {id,kind,detail,state,elapsedMs}`. Use the same non-empty string ID to update a step from `running` to `done` or `failed`. The newest `at` wins per task and step ID. Kinds are `test|build|lint|install|github|git|search|edit|web|delegate|run`. Unknown or missing kinds display as `run`. Optional `detail` is a short description or relative path. Optional `elapsedMs` is a finite non-negative duration in milliseconds.
- `type: "message"` has `message: {id,from,text,task,repo,kind,truncated,options}`. Authors are `user|bot`. The newest record wins for each message ID. A successful investigation can carry the task kind `investigate` in its final reply. Only Bot replies can carry reply options.

Set `model` to the full model ID, such as `claude-opus-5-6`, to show its version. For an alias such as `opus`, the dashboard uses the version from a `model` of the same family in that task's other records, such as its usage. Without one it shows the version the Claude alias currently means with a question mark, such as `Opus 5.6?`, because the record does not confirm it. Other names without a version stay as recorded and the tooltip notes that the version was not recorded.

A request sent from a task's conversation starts with the line `[Re: TASK_ID] repository · title`. The dashboard hides this line and keeps that request, and the replies to the task it creates, in the original task's conversation. Senders should keep the line in `message.text`.

Activity is separate from work transitions and metrics. Missing optional fields and older streams are supported.

A completed investigation can offer an optional follow-up request to implement the findings. In the plan view, clicking **Start task** sends `startTask` immediately. The demo offers a preview of the task details.

A plan `task` record has `state` `todo`, `starting`, `started`, `review` or `done`. `started` and `review` require a RunID in `run`; `done` may have an empty one. `review` requires a nonblank `error` of up to 2,000 code points giving the reason. An optional `evaluation: {evidence, met, remaining: [{title, goal, done}], run}` may arrive in its own part of a split record. A `todo` or `review` task can carry `ask: {reason, category, options?}` when a person must decide: `reason` is 1–300 code points, `category` is `publish|release|cost|access|safety|privacy|destructive|external|owner`, and `options` holds 2–4 choices with the limits of [reply options](#reply-options). The browser ignores an invalid `ask` or `evaluation` and still shows the task.

A Bot that handles answers adds `"answers":true` to every plan `index` record. The browser then sends `{"tcPlan":1,"op":"answerTask","id":"TASK_ID","choice":"approve","text":"..."}`, where `choice` is `approve` or `decline` and the optional `text` is 1–500 code points. Without the flag the decisions are listed without buttons.

For a clear request in a threaded `ask` with `draft: false`, the Bot can update the plan and start work directly. It returns a chat with `state: "applied"`, `draft: false`, and the applied plan operations in `ops`. When it only starts work, `ops` is `[]`. The discussion displays the reply and lists registered changes from `ops`. The **Add this to the plan** button sends another `ask` with `draft: false` in the same thread. The browser also keeps earlier `draft: true` proposals available for review and groups consultations without a thread under **Earlier consultations**.

In a proposal or applied reply, `ops` supports `addObjective`, `editObjective`, `addKr`, `editKr`, `addEpic`, `editEpic`, `addTask`, and `editTask`. Edit operations use the same fields as their corresponding plan commands. In particular, `editKr` accepts `base` and a numeric or null `cur`. The browser skips unrecognized operations while displaying the rest of the reply.

### Reply options

Bot replies may include `"options":[{"label":"Option A","text":"Please proceed with option A"}]` in `message.options` for normal chat, or in `plan.options` for a `type: "plan"` event with `kind: "chat"`, a thread ID, a `state` of `"ready"` or `"applied"`, `draft: false` and a nonblank assembled reply. Omit the field when there are no choices. In split plan records the choices may appear on any part, including a later part. The browser combines choices in ascending part order and displays up to four once the revision is assembled and included in the plan index.

Supply an array of one to four choices in display order. Each `label` is a nonblank string of 1–40 Unicode code points and each `text` a nonblank string of 1–500 Unicode code points. The browser checks up to the first four entries per record and discards invalid entries. For normal chat it also discards text starting with `{"tcPlan"` after leading whitespace, because that prefix is reserved for plan commands.

A click sends `text` through the regular request path. In a plan discussion it sends an `ask` command for the same thread with `draft: false` and `auto: false`. Only the latest reply can accept a choice. Its buttons are disabled while submitting, and the chosen label is marked selected after `request_result.ok: true`. A failed submission can be retried while the reply is current. Shared viewing hides reply options and private chat still supports free text.
