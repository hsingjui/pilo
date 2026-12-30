# Remote WebUI & Event Hub

> Executable contracts for the Remote WebUI adapter, its auth model, and the
> multi-subscriber runtime event bus.

---

## 1. Scope / Trigger

Apply code-spec depth when a change touches:

- The HTTP/WebSocket Remote adapter and desktop LAN discovery (`runtime/remote/*`).
- The `RuntimeEventBus` broadcast/replay contract (`runtime/events.rs`).
- The sequence-pinned chat transcript snapshot and its turn projection.
- `remote_host_config` / `remote_pairing` / `remote_devices` SQLite tables.
- The transport-neutral `PiloClient` boundary (`shared/api/pilo-client.ts` + adapters).

The Remote adapter is a **transport adapter into the same Host** — it must not own
session state, and the runtime must not depend on desktop shell types.

---

## 2. Signatures

### Independent host event readers (`runtime/events/stream.rs`)

```rust
Runtime::subscribe_events(&self, limits: EventQueueLimits) -> EventStream
EventQueueLimits { pub max_events: usize, pub max_bytes: usize }
EventStream::start_sequence(&self) -> u64
EventStream::next_batch(&mut self, max: usize) -> impl Future<Output = EventBatch>
EventStream::try_next_batch(&mut self, max: usize) -> Option<EventBatch>
enum EventBatch {
    Events(Vec<Arc<SequencedRuntimeEvent>>),
    Gap { first_missed: u64, last_missed: u64 },
    Closed,
}
```

- Each `Send + 'static` stream owns an independent bounded queue, even when
  Remote WebUI is off. Subscription and publication use the same publish lock.
  `start_sequence` is the latest sequence at subscription; delivery starts at
  `start_sequence + 1` unless overflow is explicitly reported by a gap.
- Events in every batch are contiguous and ordered by sequence. Byte accounting
  sums serialized sequenced-envelope sizes; it excludes fixed queue/Arc metadata
  and batches already handed to the caller. `SequencedRuntimeEvent` keeps its
  existing flattened JSON representation.
- Overflow drops the queued events **and the overflowing event**, clears their
  byte accounting, and records an inclusive missed range. Later events remain
  readable behind the gap. Reading `Gap` does not clear these later events;
  publication while the client re-bootstraps keeps filling the same queue.
  Further overflow before reading coalesces the missed range. An event larger
  than `max_bytes` is dropped with a gap, never stalls the stream, and never
  bypasses the byte bound. Either zero queue limit reports gaps for every event.
- `try_next_batch` returns `None` only for an open, empty stream. A zero `max`
  returns an empty event batch without consuming events or a gap. A positive
  `max` caps the number of returned events; gaps do not count as events.
- Awaiting `next_batch` is cancel-safe: cancelling a pending read consumes
  nothing. Dropping a stream unsubscribes. No stream holds a strong Runtime
  reference. Runtime drop or shutdown clears pending data, wakes readers with
  `Closed`, and permanently closes existing and subsequent subscriptions.
- Desktop consumes an independent sequenced stream via `Pilo.nextEvents(max)`.
  WebUI keeps its separate live/replay queues and gap/replay behavior.

### Pending chat queues (`/api/v2/events`)

- `hello` and live-gap `resyncRequired` can carry `queueSnapshot?: PiloQueueUpdate[]`.
  It is the latest nonempty `queue_update` envelope observed by the Host for
  each live chat session, captured at `latestSequence`. `[]` is an empty
  snapshot, not an unsupported field. An initial replay-gap notice reuses the
  cut already sent in `hello` and does not repeat the snapshot.
- Subscribe before capturing the cut. Keep the latest queue independently of
  replay eviction, and remove it when the queue drains or the process closes.
  Replace the observed queue state at the cut; ignore `queue_update` and
  `process_state` events at or below it **for queue state only**, not for the
  transcript or other consumers. This snapshot does not query Pi directly. On
  SSH reattach the Host publishes the queue from [the Server's attach cut](./runtime-lifecycle.md#2-signatures)
  as a fresh `queue_update`, replacing the pre-disconnect projection.
- WebUI keeps the owner and matching submissions in `sessionStorage`, scoped to
  the Host and paired device. Storage alone does not prove tab identity: a new
  document can reclaim the owner only from a `resume:` marker written by the
  hosting page's non-persisted `pagehide`. A duplicate of a live page receives
  a new owner and discards the copied submissions. Missing storage or a missed
  handoff must not grant editing rights. Restored entries stay hidden until
  matched to a Host queue. The existing server-side `clear_queue` owner check
  remains mandatory. If the Host omits the snapshot, keep the legacy replay path.
- Treat a dispatched enqueue with a lost reply as queued only if its local
  entry is still confirmed by `queue_update` or a Host snapshot. Settle that
  entry without restoring a duplicate draft. Rejection, a command not sent,
  and an unconfirmed enqueue without queue evidence keep their failure paths.
- Regression scenarios when authorized: reload with two queued messages and
  cancel one without submitting again; duplicate the live tab and confirm it
  can see but cannot cancel the original queue, including after reloading the
  duplicate. Lose the RPC reply after `queue_update` and check that the payload
  remains editable with no duplicate draft. Repeat with an explicit rejection
  and no observed entry. Reattach after SSH has consumed all or part of a queue
  and check both connected and freshly loaded clients, even if Pi is still
  active. Do not substitute the bootstrap or transcript cursor for the queue cut.

### Host-owned WebUI queue (`chat.queue.enqueue`)

- **Scope:** Host admission and the optional WebUI preview for steer/follow-up input.
- **Signatures:** `chat.queue.enqueue({ sessionKey, kind, submission,
  clientRequestId })` returns `{ entryId, version }`. The session key is a JSON
  pair of project ID and session identity. `hello.capabilities.chatQueueRequestIdEcho?:
  boolean` advertises that the Host copies `clientRequestId` into
  `submission.clientRequestId` in the first queue patch.
- **Admission contract:** Commit the entry in SQLite, then publish the queue
  patch and return its version. The receipt does not wait for Pi. Keep the
  session queue lock across forwarding; direct user sends wait for earlier queue
  work before acquiring policy/config locks, and edits and interrupts use the
  same queue lock.
- **Preview contract:** Show a non-editable local row only when the capability
  is `true`. Replace it when its Host entry is observed, even if the patch
  precedes the receipt. If the receipt arrives first, keep the row until the
  corresponding queue version is available. Without the capability, use only
  authoritative queue patches, snapshots, and `chat.queue.get`.
- **Errors:** A validation or SQLite admission error rejects the request without
  publishing or forwarding the entry. A definite rejection restores the draft;
  an unknown outcome does not. A Pi rejection after admission remains a failed
  Host entry.
- **Examples:** On an older Host a patch arriving ahead of the receipt still
  displays one authoritative row. On a capable Host two equal messages with
  distinct request IDs remain separate. Retry with the same `clientRequestId`;
  edit, remove, and resend only by Host entry ID.
- **Checks when authorized:** Delay SQLite and verify no row or receipt until
  commit; fail the write and verify no Pi send. Delay Pi after the receipt and
  verify a later direct prompt waits while a restart restores the durable entry
  without sending it automatically. Delay patch and receipt independently and
  verify the preview neither duplicates nor resurrects a consumed entry.
- **Wrong / correct:** Do not infer echo support from method presence or match
  by message text. Check the explicit capability and match the request ID.

### Interrupt and send from the Host queue (`chat.interrupt`)

- **Scope:** A WebUI user chooses one queued message to send after stopping Pi.
- **Signature:** `chat.interrupt({ sessionKey, entryId? })` returns optional
  `selected: ChatQueueSubmission`, `restored: ChatQueueSubmission[]`, and `error`.
- **Contract:** Under the session queue lock, interrupt Pi and take out the
  selection by entry ID. It must either still be local or be confirmed in Pi's
  cleared entries. `selected` is never included in `restored`.
- **Validation:** Reject `entryId` with legacy `queueOwner`, or a missing or
  foreign entry before interrupting. If Pi already consumed the entry, do not
  send a duplicate. Restore any returned drafts even when the result has an error.
- **Cases and checks when authorized:** With A and B queued, select A: A is sent
  once and B becomes a draft without being replayed. If A has already run, it
  is not sent again. Without `entryId`, ordinary Stop restores all cleared entries.
- **Wrong vs. correct:** Do not call `chat.queue.remove` before interrupting:
  removal replays other entries and can start the wrong turn. Send only the
  `selected` submission confirmed by `chat.interrupt`.

### Chat transcript snapshots (`runtime/transcript.rs`)

```rust
Runtime::chat_transcript_snapshot(
    &self, session_key: &str, window: TranscriptWindow,
) -> impl Future<Output = Result<TranscriptSnapshot, String>>
TranscriptWindow { start_message: Option<usize>, message_limit: Option<usize>, include_message_index: bool }
TranscriptSnapshot { event_sequence: u64, session_key: String, generation: u64, history: Value, live: TurnLive, live_started_at_ms: Option<i64> }
```

JSON fields are camelCase. `live` is tagged by `type`: `{"type":"idle"}`,
`{"type":"active","events":[...]}`, or `{"type":"truncated"}`. `history`
uses the existing history DTO, window selection and fingerprint; a missing
`messageLimit` requests all messages, otherwise the reader's 1–256 limit applies.
The native `Pilo` bridge and WebUI's `POST /api/v2/call/chat.transcript` expose the same
snapshot.

Subscribe first and keep the stream while awaiting the snapshot. For the selected
session/generation, replaying **history + live + matching events strictly above
`eventSequence` gives the exact transcript**, within the requested history window,
provided the snapshot is not truncated, subsequent delivery has no gap, and Pi
only appends to the captured JSONL prefix. Replace that session's transcript;
do not append the snapshot to its previous contents. Discard buffered events at
or below this transcript cut for that transcript only, not other sessions or
global state. Continue normal session/generation routing above the cut. A gap or
generation change requires a fresh cut rather than guessing missing deltas.

The projection/base Arcs, generation, sequence and the segment's start clocks
are captured under the same publish lock that sequences events. JSONL I/O and
parsing happen outside it; events published during the read remain above the cut.
Idle captures retry if their generation/revision changed during the read.

Active cuts can include two independent values:

- `liveStartedAtMs`: the original Host Unix timestamp in milliseconds. Use it
  with the Host's end timestamp to calculate the completed segment duration.
- `liveElapsedMs`: elapsed milliseconds on the Host's monotonic clock, sampled
  after the history read for the captured segment. Resume the live UI clock with
  `performance.now() - liveElapsedMs` as the client start, never with
  `Date.now() - liveStartedAtMs`. A truncated cut may also include
  `liveElapsedMs` when the Host observed the user start (including a queued
  follow-up). This only times the waiting indicator; it does not make the
  truncated transcript replayable. If the start is unknown, omit the clock.

Apply the timing after replaying `live.events` and before buffered stream events.
A later user echo can begin a new segment. A confirmed local submission keeps its
own monotonic start, including on a matching snapshot; queued messages start at
their runtime echo. Without either elapsed data (e.g. an older snapshot) or a local
start, show untimed activity. Validate by reopening a running session with skewed
Host and client wall clocks and checking that its timer resumes; a cold start
must not restart the displayed timer at the local prompt echo.

- **Idle**: no live turn is retained. Read the full current JSONL source and
  serialize the requested history window; there are no live events to replay.
- **Active**: Pilo recorded a safe idle boundary before sending the prompt.
  History ends at that `base_size`; `events` contains the ordered runtime-event
  payloads since the recorded start, including accepted mid-turn steers. Adjacent
  text/thinking deltas merge only when replay semantics are preserved. Retention
  is bounded to 2,048 merged events and 16 MiB serialized event payload bytes.
- **Truncated**: the runtime cannot establish exact reconstruction. Causes include
  missing/unsafe starts, attachment mid-turn, autonomous Pi turns (queued
  follow-ups, compaction retries or extensions), overflow, invalidated prefixes,
  or unavailable history. Do not apply its empty history as authoritative,
  append suspect live data, or resume deltas onto an uncertain transcript. **Hold
  off until Host activity confirms idle/settle, then refetch authoritative
  history/a fresh snapshot.** Do not repeatedly splice snapshots during the
  unsafe turn.

Settling resets the projection and releases its base; the next prompt records
a new boundary. A generation bump resets ownership. Unknown or closing sessions
return `Err`; this API does not start or resurrect a Pi process.

#### Projection event coverage

`ChatEventSink` observes events under the publication lock. Only an active,
recorded turn in the current generation retains events; idle-time metadata leaves
`Idle`, and truncated turns retain no events. Unsolicited content or raw
`agent_start` signals an unrecorded turn, not idle metadata.

- **Retained while Active**: expected prompt/steer `UserMessageStart` echoes;
  assistant start, usage, text delta/snapshot and thinking start/delta/end; tool
  execution start/update/end in order; queue updates, runtime logs, extension UI
  requests, auto-retry end, summarization-retry events and non-retrying compaction
  end; RPC messages except lifecycle responses below; and same-generation
  starting/running/stopping process events. Other events forwarded through this
  sink are retained while Active unless explicitly excluded below.
- **Lifecycle, not retained**: runtime `AssistantMessageEnd` means
  `agent_settled` and resets to Idle. Raw Pi assistant `message_end` does **not**
  settle a turn: both assistant messages and intervening tool events stay Active.
  `PiReattached` resets, then truncates an active attachment. Raw `agent_start`
  consumes recorded-start permission or truncates an autonomous run, without
  emitting a new runtime payload.
- **Invalidate, not retained**: auto-retry start; and, while a turn is active,
  compaction start/retry, runtime errors and failed/stopped process events. These truncate unsafe
  live reconstruction rather than claiming a clean settle.
- **Prompt responses**: owning rejection/handled-without-turn resets to Idle if
  no run started, otherwise truncates; an owning queued disposition truncates.
  Failed, handled or queued prompt/steer responses cancel the corresponding
  expected user echo. A failed steer must not authorize a future follow-up.
  Responses that leave the projection Active follow the ordinary RPC retention
  rule; lifecycle early returns are not pushed.
- **Outside the projection**: stale-generation events, events outside a recorded
  active turn, internally consumed initialization responses, and global events
  published outside `ChatEventSink`. The global stream still delivers them by
  its existing rules; projection retention never suppresses transport delivery.

#### Bounded prefix seal

Before sending a local prompt from idle (`send_rpc`), the blocking capture worker
records file identity (dev/inode on Unix), size, mtime, boundary newline and
SHA-256 of the last **64 KiB before
`base_size`**, or the whole file if smaller. Empty files are valid boundaries.
Capture rejects changing metadata; it never reads/hashes a whole large history.
The existing non-Unix identity fallback uses creation time, not a strong file ID.

Snapshot reads require the same identity, size at least `base_size`, the same hash
over `[max(0, base_size - 64 KiB), base_size)`, and a newline at the boundary.
Identity/size/mtime stability and the tail are checked around the history read;
mtime change without growth conservatively truncates, including an mtime-only
touch. Growth may change mtime because appends are expected. Failure returns
`Truncated`. Only the snapshot path reads the full prefix needed for history.

For SSH/WSL, the same turn projection uses `session.read` on the running Pi
process's pilo-server client. Capture checks size and mtime across the bounded
tail read; it times out after two seconds without rejecting the prompt. Snapshot
reads are capped at the recorded size, validate the tail before cache reuse
and after a cold read, and use the same history cache. The current protocol
has no file identity for remote reads; a replacement with a matching tail and
compatible metadata can go undetected. A Pi reattachment is a fresh cut, even
if the Host event stream itself did not report a gap.

This is an **append-only assumption, not a full-prefix integrity proof**. Two
known blind spots, covered by tests, are an earlier-prefix rewrite outside the
tail followed by an append, and a same-size earlier rewrite with restored mtime
(or indistinguishable mtime due to timestamp resolution). Both can preserve the
inode, tail and boundary checks while changing earlier history. Do not claim that
this bounded seal detects every external rewrite.

### Re-bootstrap event classes

`Runtime::bootstrap_snapshot(&self) -> Result<BootstrapSnapshot, String>` is async.
The public `runtime::bootstrap::BootstrapSnapshot` contains `event_sequence`,
`projects`, `chat_sessions`, and `preferences`, serialized in camelCase. It reads
`event_sequence` under the publication lock **before any snapshot state**.
Remote WebUI `/bootstrap` makes the same early cut but retains its existing
`latestSequence` JSON field and other response fields.

Snapshot state is not read while holding the publication lock: SQLite and async
session state have their own synchronization, and writers are not all serialized
by the event lock. This is an early cut, **not an atomic snapshot**. A change
committed before the cut is visible to later state reads; a change after the cut
still has its event after the cut, even if an earlier snapshot read missed it.
Subscribe before bootstrapping and keep that stream alive while reading state.
After a gap, keep reading the same stream; events queued while re-bootstrapping
must remain readable. A further overflow reports another gap, not silent loss.
The bootstrap cut is not a transcript watermark: do not use it to discard queued
session deltas, including events already queued at or below the new cut.

Legacy bootstrap-only clients may see a session event already reflected in state
when re-bootstrapping mid-stream. There is no session metadata cursor or automatic
transport delta suppression. A client using a valid transcript snapshot replaces
that session's transcript and applies only events above its `eventSequence`, so
it no longer repeats transcript content after re-bootstrap. This stronger cut
does not upgrade `bootstrap_snapshot` itself or change legacy clients. For a chat
session created after the bootstrap cut and absent from the snapshot, every event
applies unless a separate transcript snapshot covers it. Do not discard such
events merely because the bootstrap lacks a row.
Pi session-family events in the legacy project-Pi lane may omit `sessionKey`;
preserve that lane's generation/routing rules rather than discarding its events.

- **A: full value** — safe to apply twice (replace the relevant value), or refetch.
- **B: invalidate only** — refetch the authoritative value; never increment a
  counter or append state based on the notification. Completion IDs identify
  receipts; `SessionTurnCompleted` is not an increment instruction.
- **C: chat-session-scoped** — legacy bootstrap-only replay may repeat. Transcript
  snapshot clients avoid transcript repeats with the per-session cut above;
  `Truncated` requires waiting for idle and refetching, not delta replay.

The exhaustive match in `events/recovery_tests.rs` must classify every variant;
adding a variant without classifying it fails test compilation. Update this table
with that match. No non-session append/counter event currently needs conversion.

| RuntimeEvent variant | Class |
| --- | --- |
| `PreferencesChanged` | A |
| `ConfigurationChanged` | B |
| `ThemeSettingsChanged` | A |
| `SessionTurnCompleted` | B |
| `SessionsIndexed` | B |
| `SessionIndexError` | B |
| `ExternalSessionActivityChanged` | A |
| `SessionReadStateChanged` | A |
| `CacheKeepAliveSettingsChanged` | A |
| `NextPromptSettingsChanged` | A |
| `PromptEnhancementSettingsChanged` | A |
| `ProjectModelScopeChanged` | A |
| `ProcessState` | C |
| `RpcMessage` | C |
| `UserMessageStart` | C |
| `AssistantMessageStart` | C |
| `AssistantUsageUpdate` | C |
| `AssistantTextDelta` | C |
| `AssistantTextSnapshot` | C |
| `AssistantThinkingStart` | C |
| `AssistantThinkingDelta` | C |
| `AssistantThinkingEnd` | C |
| `ToolExecutionStart` | C |
| `ToolExecutionUpdate` | C |
| `ToolExecutionEnd` | C |
| `PiReattached` | C |
| `AssistantMessageEnd` | C |
| `QueueUpdate` | C |
| `CompactionStart` | C |
| `CompactionEnd` | C |
| `AutoRetryStart` | C |
| `AutoRetryEnd` | C |
| `SummarizationRetryScheduled` | C |
| `SummarizationRetryAttemptStart` | C |
| `SummarizationRetryFinished` | C |
| `ExtensionUiRequest` | C |
| `RuntimeLog` | C |
| `RuntimeError` | C |

### Host operations (desktop transport)

`crates/pilo-desktop/src/pilo/mod.rs` exposes these operations through `app/native`:

```rust
remote_host_state()                       -> RemoteHostState
remote_lan_addresses()                    -> string[] // host IPv4 literals, no port
remote_set_enabled(enabled: bool)         -> RemoteHostState
remote_set_port(port: u16)                -> RemoteHostState
remote_set_addresses(addresses: Vec<RemoteAccessAddress>, entryAddressId: String) -> RemoteHostState
remote_pairing_regenerate()               -> RemoteHostState
remote_device_revoke(deviceId: String)    -> RemoteHostState
remote_device_rename(deviceId: String, name: String) -> RemoteHostState
```

`RemoteAccessAddress` (`camelCase`): `{ id: string, name: string, baseUrl: string }`.
`name` may be empty. `RemoteAccessConfig`: `{ addresses, entryAddressId }`.
The admin Host method `remote.addresses.set` also accepts `{ entryAddressId }`
for an entry-only write while the listener is running. Unknown entries or an
invalid target list are rejected; an empty `addresses` list is not an entry-only
request and is rejected by the normal list validation.

`RemoteHostState` (`camelCase`): `enabled`, `running`, `port`, `baseUrl?`,
`publicBaseUrl`, `addresses[]`, `entryAddressId`, `addressConfigError?`,
`pairingUrl?`, `pairingExpiresAtMs?`, `pairingRemainingUses`, `pairingTotalUses`,
`lastError?`, `devices[]`. Desktop alone receives the active pairing URL.

### Desktop runtime subscriptions

- `Pilo` subscribes to the Host before taking the first bootstrap snapshot.
  `NshPiloClient` polls `nextEvents(max)` with one call in flight and retains the
  stream through re-bootstrap after a gap. Follow the recovery contract in
  [the desktop bridge README](../../../desktop/README.md).
- Desktop and WebUI share the Arc-backed `Runtime`. The shell sets up
  `HostPaths`, `HostEvents` and `WebAssets`; WebUI request state holds a clone.
  Desktop runtime delivery uses `EventStream` only. Background index completion
  and failure use the sequenced `SessionsIndexed` and `SessionIndexError` events
  for both clients. `HostEvents` remains a separate port for shell-specific
  capabilities such as terminals; nsh's `ShellEvents` is a no-op.
- The first session reconciliation registers a Host-owned watcher for the
  resolved project scope before scanning. Later reconciliations reuse a live
  watcher for that scope. A watch setup failure does not fail the scan. Watch
  changes index the affected files; a directory-wide change or recovery triggers
  a full reconciliation. Serialize project scans through commit, then publish
  `sessions_indexed { projectId }` on the runtime bus. Do not rely on the legacy
  `pilo://sessions` shell event.
- On `sessions_indexed`, desktop reads `listSessions(projectId, true)` and WebUI
  posts `{ projectId, cached: true }` to `/api/v2/call/session.list`. These are cache reads,
  not new scans. User refresh and resync still reconcile. The external Pi
  activity push updates running indicators, not index membership.
- While an active Pilo draft has no bound file, Host activity probes send
  `skipFallback: true` to avoid guessing which file belongs to the draft. Merge
  the partial result into tracked activity: keep previously open paths that are
  absent and not Host-owned, and still process explicit completions. Both the
  activity response and event use the merged state. Binding drops only the
  claimed path without recording a completion, then refreshes activity.

### HTTP routes (`runtime/remote/api/mod.rs`)

Public:

```text
GET  /api/v2/health         -> { ok, service }
POST /api/v1/auth/pairing    -> { addresses: [{ id, name, baseUrl, issued }], expiresAtMs, remainingUses }
                              body: { secret }
POST /api/v1/auth/pair       -> { token, device }
                              body: { secret, addressId, requestId, deviceName? }
```

Authenticated (`require_auth` middleware):

```text
GET  /api/v1/auth/device     -> { expiresAtMs }          (current device only)
POST /api/v1/auth/device/renew -> { expiresAtMs }        (resets current device to full TTL)
POST /api/v2/call/{method}   -> Host API envelope; JSON params in the body
POST /api/v2/upload/{method} -> Host API envelope; octet-stream body, params in the query
GET  /api/v2/blob/{method}   -> binary bytes on success; params in the query
GET  /api/v2/events          -> WebSocket upgrade
```

The envelope is `{ ok: true, result }` or `{ ok: false, error: { code, message, retryable } }`.
The method registry defines params, kind and scope; see `shared/api/host-methods.ts`.
For example, `host.bootstrap` returns projects, chat sessions and the event cut.
It also reads preferences unless `includePreferences` is false, and reads theme
and session read state after the same cut if `includeUiState` is true.
Only auth routes remain under v1; `/pair` still serves the pairing page.

`fallback` serves Mobile WebUI files through the injected `WebAssets` trait.
The desktop `ShellWebAssets` adapter serves from its configured WebUI root;
headless hosts can inject their own asset resolver. Missing assets retain the existing 404,
SPA fallback, content-type and cache-control behavior. Tests serve an in-memory
index file through the same response path.

- **Scope:** The index document (including SPA fallback) and `.wasm`, `.js`,
  `.css` and `.bin` assets with a fingerprint in a path segment negotiate
  compression. The Vite build of the React WebUI ships no sidecars, so its
  assets are served as the original files.
  The index and web manifest revalidate with representation-specific ETags.
  API routes are not part of this negotiation.
- **Signature:** `WebAssets::get_precompressed(path, extension)` is optional;
  it returns sidecar bytes with the original asset's MIME type.
- **Contract:** Use the `Accept-Encoding` weights to select the `.br` or `.gz`
  sidecar, preferring Brotli on ties. Keep the original URL and cache policy;
  set `Content-Encoding` for the sidecar and `Vary: Accept-Encoding` for either
  successful representation.
- **Fallback:** A missing sidecar falls back to the next accepted encoding or the
  original file. A missing asset stays 404; an existing asset with no acceptable
  representation returns 406.
- **Examples:** `br, gzip` prefers Brotli; `br;q=0, gzip` can use gzip; a request
  without `Accept-Encoding` receives the original file.
- **Verification:** Request the same fingerprinted asset URL with Brotli, gzip
  and identity. Check `Content-Encoding`, `Vary`, the asset's MIME type, and that
  decoding either sidecar yields the original bytes.
- **Do not** rewrite the browser URL to the sidecar. Serve precompressed
  bytes only for the matching static asset.
- **API JSON compression (`POST /api/v2/call/{method}`):** JSON envelopes of at
  least 1 KiB negotiate `gzip` via `Accept-Encoding`, setting
  `Content-Encoding: gzip` and `Vary: Accept-Encoding` when smaller than the
  uncompressed payload (running compression on the blocking pool at ≥ 16 KiB).
  Auth/pairing routes (`/api/v1/auth/*`) and binary blobs (`/api/v2/blob/*`)
  remain uncompressed.

### WebSocket protocol

- Subprotocols: `pilo`, `pilo-token.<token>`.
- Client may pass `?after=<sequence>` for replay.
- Server frames: `{ type: "hello", hostId, hostName, deviceId, protocolVersion,
  capabilities, latestSequence }`,
  `{ type: "events", events: SequencedRuntimeEvent[] }`,
  `{ type: "resyncRequired", latestSequence }`.
- Transport-only heartbeat: client `{ type: "ping" }`, server `{ type: "pong" }`.
  The Web adapter consumes pong; it is not a sequenced runtime event or a resync.
- Business requests wait at most 15 seconds for the current socket's compatible
  hello, including after reconnect. The method list governs capability checks.
  The desktop additionally hides workspace actions if an older Host sends
  `scopes: "chat"`: those Hosts advertised methods even when the device could
  not use them. New Hosts omit `scopes`.
  Aborting the request also cancels the hello wait. The client bounds ordinary
  JSON requests at 50 seconds and binary transfers at 60 seconds; the long-running
  chat start, prompt enhancement and title generation use the Gateway's deadline
  without an additional client timer. The WebSocket is not subject to these timers.
- Workspace terminal client sends `{ type: "terminal.subscribe", terminalId, ack: true }`.
  The Gateway registers it before replying with `{ type: "terminal.subscribed",
  terminalId, offset }` (or an `error` payload). The client waits for the ACK
  before attaching and snapshotting, buffers intervening live frames, and merges
  them with the snapshot using `startOffset` and `endOffset`. The snapshot covers
  at most the most recent 64 KiB; terminal frames are not part of event replay.
- `SequencedRuntimeEvent` = `{ sequence, ...RuntimeEventEnvelope }` (flattened).
- Background index events are global, without Pi generation/session keys:
  `sessions_indexed { projectId }` once after the background worker finishes and
  `session_index_error { projectId, message }` on worker failure. They bypass
  conversation reducers; indexed notifications read `cached=true`, not rescan.
- Token is read from `Authorization: Bearer` **or** the `pilo-token.` subprotocol
  — never from the URL query.

### Storage (`runtime/storage/remote.rs`)

```text
remote_host_config(id=1, enabled, port, public_base_url, addresses_json NULL, entry_address_id, managed_lan_ip NULL)
remote_pairing(id=1, secret_hash, expires_at_ms, consumed_at_ms)
remote_devices(id, name, pair_ip, token_hash, created_at_ms, last_seen_at_ms, expires_at_ms, revoked_at_ms, display_name NULL)
```

---

## 3. Contracts

- **Secrets**: pairing secret and device token are 32 random bytes, URL-safe
  base64. Only SHA-256 hashes are persisted. Plaintext never reaches the DB or logs.
- **Address configuration**: 1–32 distinct normalized HTTP(S) origins, root
  URLs only; reject credentials, query, fragment and subpath mounts. IDs are
  unique ASCII alphanumeric/hyphen strings (1–80 bytes); optional names are
  trimmed and bounded to 80 characters. Entry ID must exist in the list.
  `addresses_json IS NULL` projects runtime LAN plus the legacy public address
  and deduplicates origins. Use the saved entry ID if present in that projection,
  otherwise use `lan`. Once saved, the explicit list is authoritative. Invalid
  legacy URLs remain editable with an error but are excluded from pairing targets.
  Editing targets renews the pairing batch without clearing devices. The desktop
  shows an entry selector when multiple valid targets are configured. Switching
  entry changes only `entry_address_id`, not `addresses_json`, origins, the batch
  secret, or remaining uses. Do not send the projected list for an entry-only
  change: that would pin a detected IP as an explicit address. Address edits
  keep the selected entry if it remains in the list; otherwise use `lan` or the
  first saved address. Legacy address `name` values are retained but not shown or
  edited in the desktop settings.
  The saved-address editor and WebUI pairing choices share
  `sortRemoteAddresses` from `shared/remote-addresses.ts`: RFC1918 IPv4 origins
  appear before public/custom origins, preserving order within each group.
  This is display ordering, not default-entry selection or a persistence migration.
  Sort saved editor rows, not the live draft, so typing does not move the focused
  row. Compare `sortRemoteAddresses(config.addresses)` against the sorted saved
  projection, not an unsorted draft against a sorted list. Enter can preserve
  `[public, LAN, empty]` after a save; unchanged blur must not write again just
  because the saved display projection is `[LAN, public]`.
- **Remote settings surface**: the desktop-only dialog in `sidebar-footer.tsx`
  uses the shared Radix `ScrollArea`, not an `overflow-y-auto` dialog. Keep the
  heading/close control outside the scroll viewport and use a `minmax(0, 1fr)`
  content row, `min-h-0`, and `overscroll-contain`. Reuse theme scrollbar tokens;
  do not add a Host-management dialog or native APIs to WebUI.
- **LAN discovery**: the desktop picker discovers current addresses. Listener
  startup uses the saved address list without discovery except to classify an
  older direct `lan` entry with missing provenance. An unsaved configuration
  needs a fresh LAN IP for its default address. State snapshots
  use the saved list, the running listener's default address, or the last
  detected IP with the configured port. Only a cold snapshot with neither a
  saved list nor a known IP needs discovery. Do not enumerate interfaces on
  shutdown, each state poll, or an HTTP route. `remote/lan.rs` reads Up
  interfaces through Windows PowerShell/.NET, macOS `ifconfig -u`, or Linux
  `ip -o -4 addr show up`, with a 5-second timeout and child cleanup.
  Return deduplicated IPv4 literals, preferring
  Windows physical adapters identified by `Get-NetAdapter -Physical`, then RFC1918
  addresses, then numeric IP order. If adapter classification is unavailable,
  retain all candidates and fall back to RFC1918-first sorting; other platforms
  also use this fallback. Keep virtual/VPN addresses selectable. Exclude loopback,
  unspecified, link-local, multicast and broadcast.
  The listener is IPv4-only. The address-header icon picker combines each IP with
  the saved listener port, disables already-configured origins, and reuses the existing
  draft/save flow (including empty rows and the 32-address limit). Disable picks
  during address saves; preserve drafts and report save failures normally. Do not
  probe reachability or silently add every interface. WebUI pairing stays unchanged.
  Quick-added entries use `lan-<IPv4 with dots replaced by hyphens>-<32 hex UUID>`
  IDs, including when filling an empty row. The IP records the original direct
  host; the UUID prevents ID collisions if an older entry was manually edited.
- **LAN access**: the WebUI master switch is the only listener toggle. When
  enabled, the Host binds `0.0.0.0:<port>` and accepts both LAN and loopback
  connections; when disabled, it does not listen. Saved access addresses control
  pairing destinations, not the listener bind address.
- **Port edits**: `remote_set_port` follows a saved `lan` entry only when its
  URL exactly matches `http://<managed_lan_ip>:<old listener port>`. Record the
  IP when the projected LAN URL is saved unchanged; clear it when that URL is
  edited or removed. A NULL value denotes a legacy list: infer the IP only if
  its direct `lan` URL matches the detected primary IP and listener port. Do not
  replace known provenance with a newly preferred IP. Quick-added entries still
  follow only if their URLs match `http://<IP encoded in ID>:<old listener port>`.
  Manually edited and unmarked custom/proxy URLs do not follow.
  Validate the resulting list before stopping; a duplicate origin rejects the
  change. Persist the port, updated LAN URL and the existing device-clearing
  policy in one transaction, then restart so links use the new targets.
- **Pairing TTL / quota**: 10 minutes absolute with a fixed address snapshot and
  one slot per origin. `PairingSession` in `remote/pairing.rs` owns serialized
  exchange and in-memory receipts; `remote/access.rs` owns URL normalization.
  POSTing `/auth/pairing` only validates the secret and consumes nothing.
  Multi-address `/pair` waits for explicit selection; single-address `/pair`
  automatically exchanges for that origin before opening the workspace.
  Neither flow mounts chat connection hooks before authorization.
  No per-device automatic rotation. Exhaustion sets `consumed_at_ms` and hides
  the desktop QR; descriptions and original-proof retries remain available
  within the original TTL, but no new authorization can be issued.
- **Atomic / idempotent exchange**: `requestId` is a 32-byte CSPRNG proof encoded
  as 64 hex characters. Before POST, WebUI stores it in target-origin `sessionStorage`;
  the desktop pairing dialog keeps one proof per address in memory until the link
  is edited or the dialog closes. Manual retry after an exchange or `hello` timeout
  must reuse that proof, not generate another one.
  Never use `utils.randomId` / its `Math.random` fallback for this proof.
  The batch mutex covers an immediate SQLite transaction, device insertion,
  exhaustion update and receipt recording, all inside `spawn_blocking` with no
  await between commit and receipt. TTL is checked after acquiring the SQLite
  transaction lock, not against an earlier device creation timestamp. Failures
  roll back without losing slots. Matching secret/address/proof returns the
  same original token only while the device is valid; another proof gets 409.
  Retries do not create records or extend device expiry.
- **Pairing invalidation / ownership**: restart, stop and manual regeneration
  discard receipts and plaintext secrets, never valid device tokens. Receipts
  are bounded by address count, process-local and never Debug/logged/persisted.
  Every operation enforces TTL; a listener-owned 15 s tick also clears expired
  idle receipts. Manager serializes configuration/regeneration using its Tokio
  mutex while awaiting blocking work; HTTP only takes the batch mutex, never
  the manager mutex. Snapshot clones running references before blocking work.
- **Browser pairing lifecycle**: new links use `/pair#pair=<secret>`; selection
  links use `/pair/complete#pair=<secret>&address=<id>&entry=<entryId>`. A single
  parser accepts fragment and legacy query links, saves temporary context to
  sessionStorage and immediately replaces the URL with a clean pairing path.
  Expiry, request proof and entry ID are temporary, never stored in localStorage.
  Target pages validate origin against server metadata, reuse a valid local token
  or explicitly exchange, then save the token origin-locally. With exactly one
  configured address, selection is automatic and successful authorization replaces
  the page with `/`, without selection/completion UI. Keep origin validation,
  persisted retry proof and error/retry UI; never bypass authentication. Ordinary links
  `/` and return links `/pair` have no credentials. The same-tab selection page
  resumes from its own origin storage; closing the tab need not resume pairing.
  Foreground/retry revalidates; expiry/401 clears temporary context. `issued`
  means server issuance, not proof another origin persisted the token.
  Do not introduce popup batches, cross-origin fetch/iframes or arbitrary
  fragment return URLs. Fragment is not a substitute for HTTPS.
- **Pairing cache boundary**: both auth POST routes apply `Cache-Control:
  no-store`, including rate-limit and JSON rejection responses. Never cache a
  pairing response, a full pairing URL, or a token.
- **Device token TTL**: 30 days absolute. Revoked or expired tokens fail auth
  immediately; live WebSockets re-check every 15 s and on `auth_generation` change.
  Renewal is explicit only: `POST /auth/device/renew` resets the authenticated
  device's expiry to now + 30 days, keeps the same token, and fails with 401 if
  the device was revoked/expired meanwhile. Sample the time after acquiring the
  SQLite write lock so a device that expires while waiting cannot be renewed.
  It never renews other devices. WebUI checks `/auth/device` once per page load
  (per token) and, when ≤ 7 days remain, shows a persistent toast on wide screens
  or an inline reminder with visible close and renew buttons above the composer
  on narrow screens. Keep the reminder on non-401 renewal failures so the user
  can retry; do not let Sonner's action dismiss it before the request succeeds.
  Lookup failures stay silent except 401, which follows the normal expired-auth
  path.
  Each newly paired origin gets an independent device record/token, individually
  revocable but not strictly origin-bound. Existing valid tokens survive address
  migration and restart; the pre-existing port-change clearing policy is separate.
- **Device identity**: `deviceName` is an optional, client-supplied label. The
  Remote WebUI sends `describeDevice(navigator.userAgent)`
  (`web/lib/device-name.ts`) — `机型/系统 · 浏览器` — because a raw UA is
  unreadable in the device list. New labels append the pairing address name/URL,
  using bounded portions (40 device-name + 36 address characters). New pairings
  also store the unsuffixed `display_name` (optional `displayName` on the wire)
  for the device list. Use the full stored `name` if that field is absent; do
  not infer the suffix from legacy or user-entered names. `pair_ip` is the pairing
  request's peer IP from `ConnectInfo<SocketAddr>`, not client-supplied.
- **Device rename**: `remote_device_rename` reuses `auth::normalize_device_name`,
  so the same 80-char bound applies. Renaming requires the device to exist and
  not be revoked and clears `display_name` in the same update.
- Native adapters use `host_api::Principal::Local`. Remote middleware inserts
  `Principal::Device { id }` from the authenticated device. `HostRequest`
  passes this extension to the registry for JSON and binary operations. All
  paired devices may use chat and workspace methods. Admin methods still
  require Local, including connection configuration, device management and
  pairing regeneration. They return `forbidden` (HTTP 403) for remote devices.
  The SQLite migration preserves tokens already authorized for workspace access,
  revokes legacy chat-only tokens before dropping the old scopes columns, and
  clears pending legacy pairing secrets. Those devices must pair again.
  WebSocket reauthentication closes the connection if its token is no longer valid.
- **Auth rate limiting**: pairing and device-token failures have separate
  per-IP budgets (5 failures / 60 s). Authenticate a presented device token
  before consulting the budget: valid credentials pass regardless of the IP's
  budget, missing credentials return `401` without spending it, and invalid
  credentials return `429` only after the budget is exhausted. Check and record
  each failure atomically. The table holds up to 4096 IPs, prunes expired
  failures when accessing an IP, and evicts the oldest tracked IP on overflow.
- **Stale auth responses**: HTTP JSON/image helpers clear localStorage on 401
  only if its token still equals the token sent by that request. Pairing pages
  do not clear it again; the workspace error handler adopts the current stored
  token instead of discarding a newer authorization. Effect cancellation alone
  cannot prevent a late response from deleting credentials.
- **RPC allowlist**: only chat-mutating/querying commands are forwarded (see
  `host_api/validation.rs`). The registry validates the command before calling the same
  `runtime_api::chat_session_send_rpc` operation as the desktop bridge. Chat stop and
  state use the corresponding Runtime operations too; HTTP owns status/JSON mapping.
  There is no generic command proxy. Paired devices can use the directory browser,
  file preview, Git and terminal methods.
- **Files surfaces**: `POST /api/v2/call/files.search` forwards host `fs.search`
  and returns paths only. `GET /api/v2/blob/files.image` reads project images
  for Markdown replies (see below).
- **Model and command catalog**: `POST /api/v2/call/models.get` returns the shared
  `project_model_cache` snapshot (or `null`). Complete caches have no TTL or
  periodic refresh. On missing/incomplete caches or explicit refresh, WebUI
  reuses the same TypeScript probe logic as Desktop through the existing socket
  and chat transport, then persists via authenticated `POST /api/v2/call/models.set`.
  `builtinExtensions: [{ id: "model-catalog" }]` on `chat.start` is allowed only
  with `noSession: true` and no sessionPath; other client-selected extensions
  are rejected. This path calls `chat_service::prepare`, not `start`, to avoid
  creating an empty persisted session. Normal chats retain their existing path.
  See [Project Model Scope](./project-model-scope.md#project-catalog-and-slash-commands).
- **Attachments**: images (`png/jpeg/webp/gif`) reuse the inline chat image contract,
  ≤ 10 MB each, ≤ 20 MB total, ≤ `MAX_CHAT_IMAGES`. Other files use the scoped
  server-runtime upload/cleanup described in "External Files in the Composer".
- **Envelope timestamp**: `RuntimeEventEnvelope` carries an optional `timestampMs`
  (epoch ms). `RuntimeEventBus::send` stamps it once, before the event enters both
  the live queue and the replay buffer, for `assistant_thinking_start/delta/end`;
  a value already set by the producer is preserved. Clients therefore read the
  same value live and after reconnect replay, so a duration derived from it never
  mixes the Host clock with client processing time. Other event kinds stay
  unstamped: an absent timestamp means "unknown", never "now".
- **Replay gap semantics**: for `seq > 0`, `replay_after(seq)` returns `None`
  (resync from snapshot) if the oldest buffered sequence is greater than
  `seq + 1`, or if the buffer is empty and the Host has advanced past `seq`.
  `seq == 0` always replays the whole buffer.
- **WebSocket auth expiry**: the upgrade is rejected with a plain `401` before
  the handshake, which browsers surface as an opaque `1006` close — identical to
  a network drop. `event_socket` also closes the socket when `auth_tick` (15 s)
  finds the token revoked/expired. The signal is therefore **lossy on the socket
  path**: `remote-app.tsx` re-probes `bootstrap` on every socket disconnect so the
  `401 → REMOTE_AUTH_EXPIRED → clear token → pairing screen` chain still runs.
- **Desktop delivery**: Desktop and WebUI consume independent queues. Preserve
  caller-correlated RPC IDs (`pilo-<randomId()>`), not timestamps with a local
  counter that can collide across clients.
- **Backpressure**: Web subscribers share a 512-event / 64 MiB serialized-payload
  ring, with independent sequence cursors and payload-free watch notifications.
  A lagging subscriber receives `Lagged` and is told to `resyncRequired` instead
  of blocking the runtime. Events exceeding the live byte limit also create a
  gap. Desktop event readers remain independent. See
  [Runtime Resource Lifecycle](./runtime-lifecycle.md) for replay/stream limits.
- **Browser recovery**: Remote Browser owns `online/offline` and foreground
  lifecycle recovery. `navigator.onLine` is advisory only: an already-live
  WebSocket remains authoritative, while an offline hint may slow background
  polling/retry but must not hard-disable LAN HTTP/WS access. Returning online
  recreates the WebSocket. Returning from at least 1.5 seconds in the background
  instead probes an open socket with an application-level ping (browser APIs
  cannot send native Ping frames). Any received server frame clears the 5-second
  deadline; failure/timeout closes the socket and uses ordinary reconnect. Clear
  the deadline on hide, disconnect and disposal. Healthy foreground return must
  not emit disconnected, hello or snapshot-refresh transitions: these discard
  pending/completed input assistance even when the Session has not changed.
  Ordinary reconnects consume sequence replay and refresh bootstrap/session
  metadata; only an explicit `resyncRequired` frame may trigger full history
  resync.
- **Cached session-list recovery**: `cached=true` reads the Host SQLite index
  through `session_list`, without requiring a live server. WebUI loads it before
  normal reconciliation and retains it on scan failure. Normal requests reuse
  `session_reconcile`, including deferred background indexing. Initial imports
  synchronously summarize the latest 10 files; ordinary refreshes use the same
  10-summary budget so fork/rename flows can immediately observe new metadata.
  Remaining files are indexed in background batches of 64, with one desktop/WebUI
  notification after the worker finishes, not after each batch, to avoid repeated
  sidebar reordering. Cached event reads wait for queued reconciles to settle;
  WebUI discards superseded event reads and disposed effects. Foreground cache
  reads and scan attempts advance a shared per-project session revision; removing
  an indexed session advances it too. Every list response checks its captured
  revision before replacing that project's rows, so a late response cannot undo
  a newer refresh or deletion. Background reads capture the revision after waiting.
  Refreshes for one project are serialized and overlapping requests queue a rerun,
  even when the current scan fails. Authentication expiry stops the queue;
  otherwise report a scan failure only when no rerun is pending. Per-project
  refresh errors stay visible independently of successful bootstrap responses;
  success clears only that project's error. Server capability mismatches remain
  fatal: rebuild the matching dev runtime in the checkout running Pilo and restart,
  or update the release bundle; never remove required capabilities as a workaround.
- **Remote session-list refresh**: stable project IDs prevent activity-only
  bootstrap updates from restarting every project scan or external-activity
  poll. `scheduleRuntimeActivityRefresh(projectId?: string)` batches affected
  project IDs for 120 ms and refreshes their session indexes alongside bootstrap.
  Creation, completion, compaction, process-state and `set_session_name` response
  events supply their project ID before filtering for the visible session;
  activity-only events refresh bootstrap without scanning all projects. Verify
  that a desktop-created background chat appears in WebUI without manual refresh.
- **Online WebUI**: the React WebUI registers no Service Worker; every load
  fetches `index.html` from the Host. A new deployment can remove the hashed
  chunks referenced by an already open page.
- **Web startup**: `web/src/main.tsx` dynamically imports the matching route.
  Only a non-pairing initial load with a device token may prewarm the workspace
  runtime. The workspace claims that connection once and disposes it on
  unmount or token change. Never prewarm another runtime from URL-change
  effects: a same-token hash or history change must not open a second Host
  WebSocket. Check that cold `/pair` and signed-out `/` request no workspace
  chunks and pairing into `/` connects.
- **Chunk failures**: `Suspense` handles pending imports, not rejected ones. A
  failed workspace, runtime, pairing, or signed-out route import offers a page
  reload. A failed optional sidebar, lightbox, or extension prompt import offers
  reload in that feature without unmounting the workspace. Inspect the full
  static import declarations in `tests/unit/webui-build.spec.mjs`; Vite may put
  its dynamic preload table before the first static import.
- **Sidebar loading**: mount `SidebarDrawerShell` outside `Suspense` so a mobile
  edge swipe moves the drawer before the `WorkspaceSidebar` content arrives.
  Keep only the content lazy, with a placeholder inside the drawer.

---

## 4. Validation & Error Matrix

| Condition                                   | Result                                          |
| ------------------------------------------- | ----------------------------------------------- |
| Missing/invalid Bearer or `pilo-token`      | `401 authentication required`                   |
| Unknown/expired/revoked token               | `401 invalid or expired device token`           |
| Invalid or expired pairing secret           | `401 invalid or expired pairing link`           |
| Unknown pairing address / malformed proof   | `400` (missing old-client fields fail explicitly) |
| Slot claimed with a different request proof | `409 pairing address already used`              |
| Original receipt's device revoked/expired   | `401`; receipt cannot restore authorization     |
| SQLite insert/commit fails                  | `500`; no receipt or quota consumed             |
| LAN discovery timeout / process failure      | picker error with retry; keep configured addresses |
| LAN discovery returns no usable IPv4         | picker empty state; manual entry remains available |
| Invalid access config / duplicate origin    | desktop command error; keep draft for correction |
| Too many pairing failures from one IP       | `429 too many authentication attempts`          |
| Device token revoked while WS open          | socket closed; client must re-probe for `401`   |
| RPC `type` not in allowlist                 | `400 chat command '<type>' is not available…`   |
| Non-image attachment / wrong mime / too big | `400 …` (see `validate_remote_images`)          |
| Unknown project/session                     | `404`                                           |
| Session scan fails (including stale server)  | `500`; WebUI retains the Host index and displays the error |
| Handler `Result::Err(String)`               | `400` for chat start/rpc, `500` for internal    |
| Request body over `MAX_REQUEST_BYTES`       | rejected by `DefaultBodyLimit`                  |
| Handler over 45 s                           | `408` (Tower timeout)                           |
| WS buffer lag                               | `resyncRequired`, connection kept               |
| Healthy foreground socket probe             | Pong consumed locally; no reconnect or prediction invalidation |
| Foreground probe timeout/send failure        | Socket closes; existing auth probe/reconnect/replay runs |
| Another desktop window subscribes/reloads   | Existing windows retain completion/RPC delivery |
| Desktop window destroyed                   | Remove only that window's channel               |
| Transcript snapshot: unknown/closing session | Rust `Err`; never spawn a process              |
| Transcript snapshot: repeated idle read races | Retryable `Err` after bounded retries          |
| Transcript snapshot: unsafe start, seal failure or overflow | `live: Truncated`; wait for idle, then refetch |
| Transcript snapshot: Remote/SSH/WSL         | Always `Truncated`; settled-history fallback    |

---

## 5. Good / Base / Bad Cases

- **Good transcript recovery**: subscribe, load a non-truncated transcript cut,
  replace history + live, then apply buffered matching events above its sequence.
- **Bad transcript recovery**: use the generic bootstrap cut as a transcript
  watermark, or append deltas after `Truncated` without waiting/refetching.
- **Good LAN picker**: multiple host IPv4s appear with the saved port; selecting
  one saves only that origin, while existing origins are marked Added. No suitable
  interface leaves manual entry unchanged; discovery failure offers retry.
- **Good desktop**: main and session windows both receive completion; reloading
  or closing the session window does not strand the main window in processing.
- **Good**: Desktop + two Web clients observe the same session; each subscriber
  gets ordered identical sequences; a brief disconnect replays from `after`.
- **Good pairing**: scan once → selection (zero consumption) → manually open
  three origins → three independent tokens; plain bookmarks subsequently work.
  Lost response + the original proof returns exactly the original authorization.
- **Good foreground**: hide a WebUI with a pending/completed suggestion for more
  than 1.5 seconds, return with its socket intact, and retain the suggestion
  without a new prediction call. A stale socket still reconnects after probe failure.
- **Good session recovery**: reloading WebUI with an unavailable/stale server
  still displays previously indexed sessions and reports the scan error.
- **Base**: Remote disabled → no listener, no port, Desktop path unchanged.
- **Bad pairing**: an unreachable target is not authenticated. Retry before TTL
  or obtain a fresh scan after expiry. Another proof cannot retrieve an issued
  token; regeneration/restart rejects all previous-batch requests, while valid
  device tokens remain usable.
- **Bad**: A Web client that stops reading must **not** stall Pi streaming; it is
  dropped to `resyncRequired` after its cursor falls behind the live ring.

---

## 6. Tests Required

Transcript snapshot assertions (`chat_sessions/transcript_proof.rs`,
`chat_sessions/turn_projection.rs`, `events/turn_projection.rs` and
`session_history/transcript.rs`):

- Merged replay equals raw replay; preserve steers and tool ordering, trip both
  bounds, keep idle metadata Idle, and reset only on settle/generation lifecycle.
  Capture before sending; concurrent publication and publication during history
  I/O must preserve the cut. Host/WebUI serialized payloads stay unchanged.
- Reject tail mismatch with append, shrink, same-bytes identity replacement and
  a non-newline boundary even when the current file ends in a newline. Read at
  most 64 KiB at capture; cover mtime-only invalidation and both known blind spots.
- Replay fake-Pi snapshots with messages persisted after publication. The ignored
  `real_pi_transcript_snapshot_proof` checks right after prompt, mid-text,
  mid-tool, turn ending and idle against fresh settled history; queued follow-up
  is Truncated and verifies fresh-history resync. Preserve its semantic comparison
  scope: ordered content/tool/completion data, excluding entry IDs, timestamps
  and transport-only tool metadata. The ignored `prompt_capture_benchmark`
  compares old full hashing with bounded capture on small and large JSONL files.

Session recovery assertions, pending explicit authorization (no tests added or
run): cached reads do not contact the server; unknown projects remain 404;
scan failures retain cached sessions; bootstrap success cannot clear scan errors;
successful retry clears only its project's error; overlapping refreshes rerun
serially after either success or failure, but stop on authentication expiry;
late background-cache and foreground-scan responses cannot overwrite a newer
refresh or restore a removed session; initial import returns the latest 10
summaries and defers the rest.
Verify one desktop/WebSocket update after background work finishes (no per-batch
sidebar reordering), cached-only notification reads, visible background errors,
and a late reconcile response not overwriting the completed index. Fork navigation must still observe
its new indexed session before switching.

Foreground recovery assertions, pending explicit authorization (not run): healthy
socket ping/pong or intervening events preserves input assistance; silent socket
closes after 5 seconds; repeated hide/resume and disposal leave no probe timers or
visibility listeners; real reconnect still invalidates predictions and replays
without creating a new model call; auth expiry still reaches pairing.

LAN picker assertions, pending explicit authorization (no tests added or run):
multiple/duplicate interfaces, excluded IP classes, timeout/failed command, empty
result, already-added origins (including default ports/trailing slash), empty-row
reuse, save overlap/failure, 32-origin cap, Windows PowerShell enumeration and
narrow-screen keyboard/touch menu behavior. Saved-editor and pairing-list order
must put RFC1918 hosts above public/custom origins regardless of address IDs,
retain same-group order, keep live draft rows fixed, and avoid writes on unchanged
blur. No tests were added or run for saved-list sorting.

Assertion points (inline `#[cfg(test)] mod tests`):

Existing assertions (not changed for multi-address pairing):

- `storage/remote.rs`: legacy config round-trip; test-only one-time consume helper
  expires; authenticate rejects revoked and expired devices; `pair_ip` round-trips
  and `rename_remote_device` updates only existing, non-revoked devices.
- `remote/auth.rs`: hashes are 64-char hex and never equal the plaintext;
  device names are bounded to 81 chars with `…`.
- `remote/api.rs`: `validate_remote_rpc` rejects `terminal_write`/`fs_read_file`
  and non-image attachments; `token_from_headers` reads `pilo-token.` from the
  subprotocol.
- `runtime/events.rs`: web subscribers share one ordered stream with matching
  sequences; `replay_after` reports a gap only after the buffer has evicted
  `seq + 1`; replay slice after eviction returns exactly the latest event.

---

Desktop multi-window assertion points, pending explicit test authorization:

- Two window labels both receive the same runtime event; resubscribing one label
  replaces only its old channel. Unsubscribing one label preserves the other.
- A failed desktop send does not skip another desktop or Web subscriber.
- Concurrent same-session desktop RPCs use distinct IDs even with identical
  timestamps/counters; a reply resolves only its own pending request.
- Windows manual regression: open a session window during a reply, finish/stop
  from each window, reload/close the extra window, and confirm completion plus
  correlated RPC replies still reach the main window. No tests were added or run
  for this fix; source review alone does not establish native delivery behavior.

Additional multi-address assertion points, pending explicit test authorization
(no new tests added or run during this implementation):

- Config NULL migration, explicit list persistence, duplicate-origin rejection,
  and invalid legacy URL correction. An entry-only write leaves NULL addresses
  implicit even across startup with a new LAN IP and leaves the current batch's
  TTL and uses intact. The device list shows the stored short label only for
  generated names; a rename containing ` · ` or a URL displays verbatim.
- Saved default and multiple quick-added LAN entries follow repeated listener
  port edits, including stopped/restarted hosts and entries filling empty rows.
  Manually edited hosts/schemes/ports and unmarked custom/proxy URLs stay unchanged;
  quick-adding an IP again after editing its old entry retains unique IDs.
  Duplicate target rejection precedes stop; port/address writes roll
  back together on failure. Device clearing on port edits remains unchanged.
- Late 401 from an old token after successful pairing preserves the new token
  for JSON and image requests and through workspace error handling.
- Concurrent same-proof exchange returns one device; different proofs cannot
  retrieve its token; DB failures roll back; TTL checked after DB lock waits.
- Last slot blocks new issuance but allows original-proof retries until expiry;
  revoke/regenerate/stop/restart cannot restore old receipt authorization.
- Multi-address `/pair` makes no exchange or chat connection; single-address scans
  automatically authorize then open `/`, including reuse of a valid local token.
  StrictMode retries use one proof,
  blocked storage fails before issuance, URLs/return/bookmarks contain no token.
- Windows desktop and actual mobile browsers: single QR entry,
  cross-origin same-tab return, offline recovery, HTTPS→HTTP top-level navigation.

---

## 7. Wrong vs Correct

Transcript recovery: wrong — discard chat deltas using a generic bootstrap cut,
or splice more live events onto a Truncated transcript. Correct — replace from a
valid transcript snapshot and replay only above its cut; if Truncated, hold off
until idle and refetch. Never describe the bounded tail seal as proof against
arbitrary prefix rewrites.

Session recovery: wrong — block cached session access on a successful remote scan
or swallow scan errors into console-only output. Correct — read the Host index
first, reconcile separately, and keep the refresh error visible until retry or
dismissal. Cached rows do not imply a working server connection.

#### Wrong

```rust
// Gap detection off-by-one: seq 1 with buffer starting at 2 is still contiguous.
if replay.front().is_some_and(|first| first.sequence > sequence) {
    return None;
}
// Tests that send only CAPACITY + 1 events never create a real gap.
```

#### Correct

```rust
if sequence > 0
    && replay
        .front()
        .is_some_and(|first| first.sequence > sequence.saturating_add(1))
{
    return None;
}
// Evict at least two events (CAPACITY + 2 sends) before asserting a gap for seq 1.
```

---

LAN discovery: wrong — enumerate interfaces in every `remote_host_state` poll
or advertise IPv6 against the IPv4 listener. Correct — enumerate on picker open
through `remote_lan_addresses`, then save one selected IPv4 origin through
`remote_set_addresses`.

#### Wrong: consuming before persisting a device

```rust
consume_remote_pairing(&mut db, hash, now)?;
insert_remote_device(&db, &device, token_hash)?; // failure loses authorization
```

#### Correct: atomic issuance and proof-gated receipts

```text
batch mutex → immediate transaction → validate hash/TTL/unconsumed
→ insert device + mark exhausted if last slot → commit
→ record original token + request proof hash before any await
retry → verify original proof AND unrevoked/unexpired device → same response
```

Do not return a receipt based on only the reusable secret + address ID.

---

## Design Decisions

- **No daemon / no new crate (Phase 1).** Axum + Tower-HTTP live inside
  `crates/pilo-runtime`; Application logic is `runtime/chat_service.rs`, not a God service.
- **Manager owns the listener.** `RemoteServerManager` is the single place that
  starts/stops the listener, persists `enabled`, and restores on app start.
  Remote OFF means the listener does not exist.
- **Independent event readers.** `RuntimeEventBus` fans sequenced envelopes out
  to bounded native readers and the Web live/replay queues. A lagging reader must
  not block the Host or prevent delivery to other readers.
- **Transport-neutral client.** Both clients use `HostClient`, with
  `NativeTransport` for the embedded host and `HttpTransport` for WebUI.
  Keep data contracts in `shared/api/` and OS shell operations outside the Host API.
  Project image reads are shared through `readProjectImage`.

## Removed Screen Viewing

The former `/api/v1/screen` WebSocket route returns `404` and does not
upgrade. The desktop screen-sharing command and UI are gone. Existing SQLite
databases can retain the unused `remote_host_config.screen_sharing` column;
new databases do not create it. Keep other Remote WebUI settings and device
pairings intact.

## Project Images in Markdown Replies

### 1. Scope / Trigger

Apply when changing Markdown image rendering, project image transport, or its
security boundary. This uses plain Pi reply text; it does not extend Pi RPC.

### 2. Signatures

- `project_fs_read_image(id: String, path: String) -> Result<Vec<u8>, String>`
- Authenticated `GET /api/v2/blob/files.image?projectId=&path=` -> binary bytes
- `PiloClient.readProjectImage(projectId, path) -> Promise<Uint8Array<ArrayBuffer>>`
- `remote_fs::read_image(servers, project, path)` owns both transport validations.

### 3. Contracts

- `![caption](./screenshots/page.png)` resolves relative to the original project
  in its connection environment, not the browser origin or the Pi session file.
- Frontend decodes URL escaping once and normalizes separators. Backend accepts
  relative paths only; rejects parent components, control characters and URL syntax.
- PNG/JPEG/WebP/GIF only, regular files only, at most 10 MB. Check metadata before
  reading and length/signature afterward. Server canonicalization prevents symlink
  escapes; no generic filesystem API is exposed to WebUI.
- HTTP uses Bearer auth and returns `application/octet-stream`, `no-store`,
  `nosniff`. Tokens must never appear in Markdown, image URLs or query parameters.
- Desktop and WebUI inject project scope into the shared Markdown image component,
  including temporary chats. Project reads deduplicate only in flight by project +
  session + path; new references reread live files instead of reusing completed
  reads. Each resolved Blob has its own entry in the bounded URL LRU, so rereading
  a path does not revoke an earlier reply's URL. History images still reuse URLs
  keyed by session fingerprint.
- Blob images offer Save image. HTTP(S) images offer Open original image (new tab)
  with `target="_blank"` and `rel="noopener noreferrer"`, not `download`: browsers
  ignore that attribute on ordinary cross-origin URLs and otherwise navigate away.
- `MARKDOWN_REHYPE_PLUGINS` keeps raw/sanitize/harden protections. Between sanitize
  and harden, `rehypeProjectImages` preserves non-external `src` in the internal
  `data-pilo-image-src` prop and replaces it with a non-fetchable-by-our-component
  sentinel. The custom image component validates the preserved path. Do not rely
  on harden's rewritten URL: it rebases `./` and silently consumes `../`.
- Images reference live project files, not historical snapshots. No automatic
  prompt injection, screenshot capture, Pi extension or duplicate session store.

### 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| Invalid/revoked token | Existing 401 auth handling |
| Unknown project | HTTP 404 |
| Absolute/traversal path, unsupported type, non-regular file, >10 MB, signature mismatch | Command error / HTTP 400, no image bytes returned |
| Missing file / image decode failure | Inline failure with retry |
| No project scope / invalid Markdown source | Unavailable placeholder; never fetch a browser-relative path |

### 5. Good / Base / Bad Cases

- Good: a project screenshot is interleaved with reply text, previewable and savable.
- Base: HTTP(S) images and user/tool image display remain supported.
- Bad: `../private.png`, `/tmp/a.png`, `file://`, data URLs or SVG must not read files.

### 6. Tests Required

- `tests/unit/chat-markdown-images.test.ts`: path decoding/rejection, real Markdown
  plugin order, surrounding text, HTTPS images, in-flight deduplication, rereading
  overwritten files without revoking previous URLs, bounded URL retention, retry
  and history cache regression.
- `remote_fs::tests`: extension/path, matching signatures and post-read size cap.
- Existing server filesystem tests: canonical paths and symlink escape rejection.
- `/tests/browser/chat-markdown-images.html` under Vite: require body
  `data-test-status="passed"`; checks desktop/mobile layout, inline images,
  lightbox/save actions, retry, overwritten screenshots in new replies, external
  action label/target/no-download and no unsafe reader calls. Reader is injected;
  this does not replace Windows desktop and real Local/WSL/SSH end-to-end checks.

### 7. Wrong vs Correct

- Wrong: render a relative `<img src>` directly, infer safety from harden's rebased
  URL, use unauthenticated file URLs, or serve arbitrary project bytes to WebUI.
- Correct: preserve and validate the original source, use the image-only scoped
  host read, and display Blob URLs through the shared preview component.

## External Files in the Composer

### 1. Scope / Trigger

External file drops and attachment picking share `ChatComposer` on desktop and
WebUI. This adds scoped attachment upload/cleanup, not generic Web filesystem
access.

### 2. Signatures

- `project_chat_file_upload(id, name, data: Vec<u8>) -> Result<String, String>`
- Authenticated `POST /api/v2/upload/chat.files.upload?projectId=&name=`:
  octet-stream body; the result is the absolute path in the selected environment.
- `project_chat_file_remove(id, path) -> Result<(), String>` and authenticated
  `POST /api/v2/call/chat.files.remove` with `{ projectId, path }` remove one
  attachment directory, subject to server-side validation.
- Server transport: `chat.file_upload({ id, name }, binary: [bytes]) -> string`
  and `chat.file_remove({ path }) -> null`. The Host generates the canonical
  16-byte base64url ID; only the server resolves its runtime root. Both methods
  are required server capabilities. `MAX_CHAT_FILE_BYTES` lives in `pilo-protocol`.
- Shared `ChatComposer.onUploadFile(file: File) -> Promise<string>` is supplied
  by the shared `HostClient.uploadChatFile` method.
- `chat-file-lifecycle.ts` registers an upload's transport-bound cleanup callback,
  discards removed/late uploads and retains submitted references.

### 3. Contracts

- PNG/JPEG/WebP/GIF remain inline Pi image attachments. Other files are copied
  into `<server-runtime>/attachments/<host-generated-random-id>/<name>` in the
  selected project's Local/WSL/SSH environment. The existing `runtime_directory()`
  resolves `PILO_SERVER_RUNTIME_DIR`, or the platform's `pilo[-dev]/server` cache.
  Do not write new uploads into the project or migrate/delete old `.pilo/` files.
- The caller never chooses a destination. Names are trimmed, nonempty, at most
  240 UTF-8 bytes, and reject dot/parent names, separators, control characters,
  Windows-invalid punctuation and trailing dots. The server validates names,
  canonical 16-byte base64url IDs and the 10 MB cap; an `attachments` symlink is
  rejected. Create each random directory exclusively, never overwrite/reuse it.
- Append ordinary quoted absolute file mentions only after successful writes.
  Return paths usable by Pi in that same environment, with Windows forward
  slashes and no verbatim `//?/` prefix. The shared mention parser recognizes
  absolute `attachments/<canonical-id>/<name>` references; unrelated absolute
  session paths stay literal. Existing project-relative mentions remain valid.
  File-only messages work without new Pi RPC fields or a duplicate conversation store.
- One batch is limited to eight files / 20 MB, each at most 10 MB; existing image
  count/total limits still apply. HTTP and shared backend enforce the per-file cap.
- Pending reads/uploads block sending and further attachment additions, not text
  editing. Merge paths into the latest draft. Scope identity changes on session,
  project or disabled-state transitions; late results cannot modify another draft.
  Show preparation with a same-size spinner in the existing attachment button and
  a screen-reader status, not an extra in-flow notice row. Pass `submitBlocked`
  to the input hook rather than toggling `disabled`: upload completion must not
  invoke its disabled-to-enabled autofocus or move the composer before attachment
  contents themselves change.
- In the WebUI, visible composers accept drops only inside their closest
  `[data-chat-panel]` (including new-chat
  landing pages), falling back to the composer itself. Leaving that panel clears
  the hint; sidebars, headers and settings cannot add attachments. Window-level
  handlers still prevent file navigation everywhere and ignore modal/disabled
  targets.
- Failed writes trigger server-side best-effort directory cleanup, preserving the
  original upload error. A directory-creation failure must not delete an existing
  directory. Late successful uploads that cannot enter their original composer
  are cleaned up too.
- Only newly uploaded files are registered for frontend cleanup. Removing their
  file mention through composer edits deletes their generated directory. Cleanup
  accepts only `<this-server-runtime>/attachments/<canonical-id>/<valid-name>`;
  validate the exact server-side root, ID and filename before deleting the one
  generated directory. Reject traversal, alternate roots and nested paths; never
  broaden the project filesystem APIs to permit arbitrary absolute writes/deletes.
- Protect referenced files before invoking any submit/steer/follow-up/send-now
  callback, not after RPC success: async commands, queues and failure recovery may
  already own them. This deliberately retains attempted submissions even if a
  downstream guard/command consumes them without sending a normal prompt.
- Drafts survive project/session switches and composer remounts, so switching or
  unmounting alone must not delete their uploaded files. The in-memory ownership
  registry survives remounts; it does not adopt history/existing filesystem files.
  Folder uploads, crash/restart garbage collection and sweeping old attachments
  are not provided. Submitted files are retained to keep history/retries usable.

### 4. Validation & Error Matrix

- Invalid/revoked token: existing 401 handling; unknown project: HTTP 404.
- Oversized HTTP body: 413; invalid filename/backend size check/write failure:
  command error / HTTP 400, no draft reference for the failed file.
- Folder drop: localized notice. Successful files in a mixed batch are retained.
- Scope change/unmount: ignore late UI results and clean up their successful uploads.
- Cleanup failure (including disconnected transport/revoked token): log the failure;
  do not break drafting, sending or hide the original upload error. Cleanup is
  best-effort and may leave files behind; no automatic retry/sweep is scheduled.
- Invalid cleanup path: command error / HTTP 400; no generic project deletion.

### 5. Good / Base / Bad Cases

- Good: a Windows file is copied into the SSH server's runtime attachments folder
  and Pi receives its SSH-side absolute path. Duplicate basenames use separate
  directories; the Git working tree remains unchanged.
- Base: image thumbnails, clipboard images, ordinary text and session drags work.
- Bad: send a Windows path to WSL/SSH, expose arbitrary write/delete destinations,
  insert a completed upload into a newly selected session, or delete an attachment
  just because its composer unmounted or its submitted draft was cleared.

### 6. Tests Required

No permanent attachment regression test files were added. Verification in WSL
passed 211 Node unit tests, 19 Node integration tests, 174 Rust workspace tests,
frontend format/lint and the frontend build. `cargo fmt --all --check`,
`cargo check` and `cargo clippy --all-targets --all-features -- -D warnings` also
passed. An ad-hoc source check passed
POSIX/Windows/UNC and legacy mention round-trips, invalid references, cleanup and
submitted-file retention. Against the rebuilt Linux server, 33 real stdio RPC
checks passed runtime storage, exact bytes, Unicode names, duplicate isolation,
exclusive directory creation, the 10 MB boundary, empty files, invalid names/IDs,
cleanup path rejection, symlink safety and scoped deletion. Fixtures and runtime
files stayed under the ignored `target/attachment-verification/` directory.
Windows native behavior, real WSL/SSH connections, browser interaction and
write-failure cleanup remain unverified. Dedicated attachment coverage should also assert
filename/traversal/size rejection, duplicate names, auth/body limits, failed and
mixed batches, file-only sends, pending-send blocking, edits during upload,
A → B → A switching, hidden composers, modal drops and navigation prevention.
Verify drops on messages, conversation whitespace and the composer succeed; drops
on sidebars/headers/settings do not upload or highlight, and leaving the panel
clears its hint, on desktop, new-chat landing pages and WebUI. During preparation,
assert unchanged composer height/focus/viewport position, blocked normal and
follow-up sends, editable draft text and an accessible same-size spinner.
Cleanup-specific regression tests were not added. When authorized, assert failed
writes/late results are removed, removing an owned unsent mention cleans up,
remounting/switching preserves cached draft files, all submission modes retain
files before clearing the draft, and history references are never adopted for
cleanup. Check cleanup prefix/id/filename rejection and disconnected cleanup
failure without disturbing drafting or recovery.
Verify actual Windows main/session windows and wide/mobile WebUI, with Local,
WSL and SSH projects; lint/source review does not establish native drag behavior.

### 7. Wrong vs Correct

Wrong: store uploads in the Git working tree, insert a Host-side Windows path
into an SSH prompt, or forward a client-selected filesystem destination.
Correct: upload bytes into the selected environment's server-runtime attachment
folder and insert the returned absolute file mention.
