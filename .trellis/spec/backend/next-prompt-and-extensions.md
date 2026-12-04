# Next Prompt Prediction and Built-in Extensions

## 1. Scope / Trigger

Apply when changing Connection prediction settings, input assistance, Pi launch
selection, or Server-owned extension deployment. Prediction is not an Agent turn:
Pi JSONL remains authoritative and neither conversation storage nor the primary
model may be changed by a prediction.

Owners: `crates/pilo-runtime/src/next_prompt.rs` and `next_prompt/observer.rs`
(Host policy and live generation), `storage/next_prompt.rs` (SQLite),
`crates/pilo-server/src/extensions.rs` (deployment), and
`crates/pilo-server/extensions/next-prompt.js` (Pi model call). Desktop and WebUI
share `createComposerAssistance`, settings fields and `ChatComposer`.

Connection settings list models using the independent Pi user catalog and shared
refresh in [Connection Model Catalog](./connection-models.md); project model caches
are not a source for Connection-owned choices.

## 2. Signatures

- Desktop native (`desktop/src/pilo/mod.rs`) `loadNextPromptSettings(connectionId) -> NextPromptSettings`;
  `saveNextPromptSettings(connectionId, enabled, model) -> NextPromptSettings`;
  `requestNextPrompt(request: NextPromptRequest) -> ()`.
- Authenticated `POST /api/v2/call/nextPrompt.settings.get` with
  `{ connectionId }`; `POST /api/v2/call/nextPrompt.settings.set` with
  `{ connectionId, enabled, model }`; `POST /api/v2/call/nextPrompt.request`
  with `{ request }`, returning a null result on success (legacy and temporary
  chat generation).
- `nextPrompt.get({ projectId, sessionId })` returns `null` or
  `{ requestId, text: string | null, unavailable: boolean }`.
  `nextPrompt.dismiss({ projectId, sessionId, requestId })` returns a null result;
  deletes only the matching request. Both methods use Chat scope and never start Pi.
- `session_next_prompts` stores at most one row per `(project_id, session_id)`
  with Pi `session_path`, `request_id`, settings `revision`, nullable `text`, and
  the JSONL fingerprint (`file_size`, `file_mtime_ns`, nullable `prefix_sha256`).
  Rows without size and mtime are not served. Project deletion cascades; Pi JSONL
  is unchanged.
- Internal `session.read` accepts optional `hashPrefixBytes: u64` and returns
  `prefixSha256` (hex) for the first `min(hashPrefixBytes, fileSize)` bytes, in
  addition to its existing range and metadata. With `limit: 0`, this does not
  transfer the hashed bytes. A short hash read or changed stat returns an error.
- `PiloClient.loadNextPromptSettings(connectionId)`,
  `saveNextPromptSettings(connectionId, enabled, model)`, and
  `requestNextPrompt(request)` use those same Host services.
- Settings: `{ connectionId, enabled, model: null | { provider, id }, updatedAtMs }`.
- Request: `{ sessionKey, sessionId, requestId, generation, revision, cancel?: boolean }`.
- SQLite `connection_next_prompt_settings(connection_id TEXT PRIMARY KEY
  REFERENCES connections(id) ON DELETE CASCADE, enabled INTEGER NOT NULL DEFAULT 0
  CHECK(enabled IN (0,1)), provider TEXT NULL, model_id TEXT NULL,
  updated_at_ms INTEGER NOT NULL)`. A CHECK requires provider/model_id both null
  or both present.
- Pi `pi.start` adds `builtinExtensions: BuiltinExtension[]`, defaulting to `[]`.
  The internally tagged protocol enum uses `{ id: "next-prompt" }`,
  `{ id: "cache-keep-alive" }`, `{ id: "stream-guard" }`, `{ id: "model-catalog" }`, or
  `{ id: "ssh-workspace", config }`.
  Existing `extensions: string[]` still means inline source, not file paths.

## 3. Contracts

### Settings and Host requests

- No row returns `enabled: false`, `model: null`, `updatedAtMs: 0`. Null means
  follow the chat model. Disabling in the UI preserves the selected model.
- One UPSERT stores all fields and allocates `MAX(now, previous + 1)` as revision.
  Only a successful write broadcasts `{ type: "next_prompt_settings_changed",
  settings }`, with no sessionKey, projectId or process generation.
- The settings key is the original project's Connection, not the execution
  Connection. Local Pi for an SSH workspace resolves models in Local Pi's registry.
- Requests only look up an existing chat process; never ensure/start Pi. Host
  injects the saved model, requires enabled + matching revision for generation,
  and checks project, generation, initialization, idle flags and loaded built-in.
  Cancellation remains allowed for an old revision or a busy process.
- Before any private prompt, Host requires this process generation's raw
  `setWidget("pilo.next-prompt.ready.v1", ["ready"])` handshake. Starting,
  stopping or failing clears readiness. Missing/unsupported extensions must not
  turn `/pilo-next-prompt ...` into an ordinary user message.
- `ChatSessions::send_input_assistance` bypasses normal prompt work flags and
  idle-cache recency. Transport send has a 2-second timeout. Use a distinct
  `pilo-next-prompt-<requestId>-<cancel>` RPC ID: an uncorrelated response must
  not clear the main turn's pending prompt ownership.

### Extension and result channel

- Only a live `agent_settled` establishes the eligible Session/leaf snapshot.
  Host's `assistant_message_end` is its existing typed mapping, not a low-level
  assistant/tool turn end. Never fall back to `agent_end`.
- `/pilo-next-prompt <JSON>` is a registered RPC extension command. Its handler
  starts background `ctx.modelRegistry.streamSimple(...).result()`, then returns
  promptly. Both readiness checks require `streamSimple`. Do not use `complete`:
  its API-specific stream path does not resolve Pi virtual models, including when
  following the current chat selection. The provider-neutral path routes them
  without changing the chat model. It never
  calls `sendMessage`, `setModel`, or an independent provider SDK.
- Target is `registry.find(provider, id)` when explicit, otherwise `ctx.model`.
  Missing model/authentication produces unavailable; no silent fallback.
  Pi may resolve `.result()` with `stopReason: "error"` instead of rejecting;
  publish `unavailable` with `model_error`, not a normal `empty` result.
  Reject suggestions with `stopReason: "length"` even if their partial text passes
  validation; publish null text with `empty` / `output_limit`.
- Context uses `buildSessionProjection().entries` to honor compaction/context
  edits: bounded user/assistant text and summaries only. No tool records (including
  names/status), thinking, images, tool arguments/output, filesystem reads or full JSONL.
  Per-text clipping is 2,000 UTF-16 code units, retaining head + tail around an
  ellipsis without splitting surrogate pairs. Serialized JSON is at most 10,000
  characters, including escape expansion. Prioritize the latest user text and
  latest assistant text, each within half the serialized budget; further head/tail
  clipping keeps even escape-heavy messages within that share. Then add complete
  recent entries, including summaries and original intent when they fit. Skip an
  oversized older entry rather than stopping the search; emit in history order.
- One call: up to 4,096 completion tokens (capped to a known positive model
  limit), `maxRetries: 0`, AbortController timeout 15 seconds. Completion tokens
  may include reasoning, so the short visible suggestion is not a reason to use
  a 128/512-token ceiling. Keep API compatibility in Pi's `streamSimple` adapters:
  they map `maxTokens` to the appropriate wire field or omit it where unsupported;
  do not add provider-name heuristics or retry with a different payload in Pilo.
  Race the model result against the deadline: abort alone does not settle a
  provider Promise. A timeout publishes `unavailable` to every waiting request
  without waiting for provider shutdown; late resolution/rejection cannot publish
  again. A client cancel aborts without publishing. A request whose settled snapshot no longer
  matches (no settle, busy, session/leaf changed) is answered `cancelled`
  instead of leaving the client to its own timer.
  Prompt retains the body of [Claude Prompt Suggestion Generator v2](https://github.com/Piebald-AI/claude-code-system-prompts/blob/main/system-prompts/agent-prompt-prompt-suggestion-generator-v2.md)
  with `Claude Code` replaced by `Pilo` and `Claude` role references replaced by
  `Assistant` (excluding the file metadata comment), with attribution/MIT notice
  inside the script. An appended instruction treats
  JSON as data, prioritizes the latest reply's ending and latest user request,
  forbids repeated/invented work, and matches the user's language. Clearly implied
  short confirmations and slash commands are allowed. No obvious next step means
  silence, not forced continue; the original sensitive-topic restrictions remain.
- Jobs deduplicate by Session ID + leaf ID + settings revision + resolved model
  identity. Up to 32 request IDs share one pending/completed job; cancel removes
  only that ID. When an unfinished job loses its last subscriber, abort and remove
  it so a later same-key request starts fresh; completed results remain reusable.
  New run, model selection, session navigation/compaction/shutdown resets the job
  and invalidates subscribed results.
- `setWidget("pilo.next-prompt.v1", [JSON.stringify(result)])` carries
  `{ requestId, sessionId, leafId: string | null, revision, text: string | null,
  status: "ready" | "empty" | "cancelled" | "unavailable" }`. This is a private
  Widget namespace, not a new generic Pi RPC/conversation event. Optional diagnostic
  fields are `reason`, `elapsedMs`, `stopReason`, `outputTokens`, and
  `reasoningTokens`; missing usage is null, never assumed to be zero. Pi's
  `usage.reasoning` is a subset of `usage.output`, not an additional token count.
  Reasons distinguish `empty_output`, `invalid_output`, `output_limit`,
  `model_error`, `model_call_failed`, `missing_model`, `missing_auth`,
  `unsupported_api`, `stale_snapshot`, and `timeout`. Core result decoding stays
  compatible with older extensions without these fields.
- Host logs `next_prompt.ready`, `next_prompt.result`, and `next_prompt.reject`
  through the bounded runtime diagnostics path. Shared frontend logs
  `next_prompt.client.*` for request, result, skip, discard, timeout, cancellation,
  and release after a received result. Desktop persists these via the existing
  trace command; WebUI client logs stay in its browser console, while its Host
  result/rejection stages persist in the desktop log too. Project only bounded
  correlation/state/reason/usage metadata, never text, thinking or raw errors.
- Shared decoder accepts one JSON line of at most 4,096 characters; safe integer
  revision; string IDs; nullable leaf; null or one-line text of 1–160 characters;
  no backticks. Extension rejects empty/overlong text and control/bidi characters
  after trimming, and rejects error, aborted or truncated completions. Keep code
  validation structural: language, word count, phrasing, single-sentence style and
  semantic suitability remain Prompt requirements, not regex blacklists or
  language-specific allowlists. Never trace prediction text. Only the latest
  eligible suggestion is persisted; no model context or prompt history is copied.

### Saved suggestion lifecycle

- Host observes live `assistant_message_end` (`agent_settled`) for a saved Pi
  chat, even with no clients connected. When enabled and successful, verify the
  current idle state and saved identity via `get_state` before sending the private
  command. Match the result by request ID, Pi Session ID, generation and settings
  revision; ignore stale/empty/cancelled results. Capture the JSONL fingerprint
  before the command and verify it again under the project session-index lock
  before writing. Delete/trash holds the same lock through file and row removal:
  the result either writes first and is removed, or finds the file gone and is
  dropped. A new saved session may not yet be indexed.
- Recheck the file fingerprint on the project's Pi execution connection on
  `nextPrompt.get`. Use the actual JSONL, not the possibly stale session index.
  An unchanged size and mtime preserves the suggestion. An append of complete
  `session_info`, `model_change`, and `thinking_level_change` lines is allowed
  only within the 64 KiB tail probe, when the old prefix SHA-256 still matches
  and the tail and digest were read at the same fingerprint. Keep the original
  size, mtime and digest together. Older Server/SQLite rows without a digest
  use exact fingerprint matches only. A missing file or other changes return
  `null` and remove only the matching request. Report I/O errors separately so
  the client can retry. Model/transport failure must not stop the main chat or
  generate by replaying history.
- A real `agent_start` (including CLI-launched Pi), compaction start, or SSH
  reattach with work in progress clears the previous row, independently of the
  bounded prediction result queue. Process close invalidates pending results
  without consuming an already saved suggestion. Submitting a draft or a handled
  slash command with no new turn does not clear it. Delete rows when deleting
  their project or session. A settings change rejects in-flight old revisions;
  disabling hides existing text without consuming it.
- Host consumes its own result widgets and publishes an identity-only
  `extension_ui_request` (`setWidget`, `pilo.next-prompt.changed.v1`,
  `id: sessionId`, envelope `projectId`, no `sessionKey`). The event is only a
  reason to reread; late/replayed events cannot supply a suggestion themselves.
- `createComposerAssistance` reads through Host methods when available. Use the
  live Pi Session ID or the saved session index, not the draft/runtime key.
  Refetch on selection, reconnect, foreground, matching invalidation, and
  a change of the selected indexed file or external Pi activity. Use the
  remote hello method list to decide whether to use saved suggestions. Only
  show in the selected, idle, loaded composer with no draft, attachments or
  blocking UI. Hide the previous result during revalidation and on read errors;
  those conditions do not consume the Host record.
- Adoption and explicit dismissal remove the matching Host request. If another
  turn already generated a newer request, a late dismissal is a no-op.
- `createNextPromptSessionCache` remains a view-owned, in-memory fallback for
  older Hosts and temporary chats. Only live end events trigger its requests;
  replay and view hydration do not. Its existing per-session invalidation and
  timeout do not affect the Host-owned record.
- `randomId()` is a correlation ID helper, not a pairing proof. It works on
  ordinary HTTP LAN origins where `crypto.randomUUID()` may not exist.
- Ghost Text uses textarea placeholder, never its value. Empty-draft sizing uses
  the configured rows, not placeholder scrollHeight; predictions must not enlarge
  the composer. The adoption control overlays the top-right with reserved text
  padding. The mobile WebUI composer uses a labeled adoption button, not Tab or
  Escape shortcuts for predictions. The native desktop composer supports Tab
  with no modifiers, no IME composition and no existing completion menu. In the
  active Session, Tab also focuses the composer and adopts when focus is on the
  document body (or absent), no text is selected and no dialog/menu/listbox is
  open. Do not intercept Tab from another focused control or a handled/repeated
  key event. Adoption only fills the draft and never sends it.
- Shared settings fields use cached Host catalogs, preserve unknown configured
  identities, and do not spawn a model probe. Desktop has a Connection settings
  tab; desktop and wide WebUI expose the shared session-header settings popover
  (the unavailable hint lives inside it). Narrow WebUI (`isNarrow`, below 1024px)
  does not mount this button or popover; prediction and adoption remain unchanged.
  Neither composer displays a prediction settings icon. Use coarse-pointer 44px
  targets and the existing viewport/safe-area layout.

### Model stream idle guard

- Normal chat loads `stream-guard.js` through the same Server-owned deployment
  path on Local/WSL/SSH; desktop and WebUI use the shared assistant message UI.
  This is an idle watchdog, not an overall turn deadline or transport reconnect.
- Each `agent_start` enables monitoring, including automatic retries and
  `agent_before_settle` continuations through `agent.continue()`. Do not rely on
  `before_agent_start`: it only prepares the original prompt, not these later
  executions. Requests during prompt preparation or retry backoff stay unguarded.
  `before_provider_request` starts the timer before response headers/`message_start`;
  `provider_stream_event` and
  normalized `message_update` renew it. Any model event renews this timer.
  Optional child environment `PILO_MODEL_STREAM_IDLE_TIMEOUT_MS` accepts a
  positive safe integer up to 2,147,483,647 ms; missing/invalid values use
  120,000 ms. No new UI setting or dependency is required.
- A separate 180,000 ms RPC progress timer arms at `context_with_system`,
  after main-request routing and auto-compaction but before the provider call.
  It does not rely on `before_provider_request`; `turn_start` is too early for
  virtual models. Only nonempty `text_delta`, `thinking_delta`, or
  `toolcall_delta` updates renew it; provider heartbeats do not count. Assistant
  `message_end` disarms both timers before tools run. A following model step
  gets a fresh timer. The fallback still runs inside Pi's event loop.
- Expiry calls the current context's `abort()` once. After a watchdog-owned
  abort request, replace the final assistant message through Pi's `message_end`
  result even if the provider returns a normal stop. Preserve content/usage,
  set `stopReason: "error"`, and prefix `errorMessage` with `PILO_STREAM_STALLED:`.
  Pi applies the replacement before tool execution or queue polling and persists
  it in JSONL. Do not wait for `agent_end` to prevent queue consumption. Shared
  UI localizes the prefix; ordinary errors and manual cancellation stay unchanged.
  Avoid retryable provider wording such as `timeout`; never replay a stalled turn.
- RPC reports an abort through the `pilo.stream-guard.v1` widget. Its four lines
  are status, timer reason (`event_idle` or `progress_idle`), last progress kind,
  and progress age in milliseconds at the abort request. The Host allowlists
  these scalar fields in `chat.stream_guard.abort` diagnostics. If Pi has not
  settled within 10,000 ms, `abort_unconfirmed` displays an inline warning without
  ending the conversation, changing process state, or starting a new request.
  Keep it as live status outside the conversation reducer. The Host includes
  `abortUnconfirmed` at the snapshot cut even when the live events are truncated;
  newer widget and settlement events update it without rebuilding the transcript.
  `agent_settled` clears the wait and reports whether Pi yielded a stalled reply.
- Pi's abort leaves queued steering and follow-up input intact. Server enables
  `PILO_STALL_QUEUE_BARRIER=1` for the bundled guard. On stall, its `agent_end`
  hook holds Pi inside the old run with a private `extension_ui_request`
  (`confirm`, title `pilo.stall-queue-barrier.v1`). Server intercepts it, closes
  input admission, waits for pending input RPCs, and releases the hook with
  `extension_ui_response` only after Pi acknowledges `clear_queue`. Never
  forward the private dialog to clients. A legacy stall without this hook still
  clears any residual queue before forwarding `agent_settled`.
- Waiting until `agent_settled` alone is too late: a follow-up already inside
  an async input handler can see Pi idle and start a new turn. Holding the old
  run keeps that input queue-only. If cleanup fails or exceeds five seconds,
  stop Pi without releasing the hook, then report settlement. Only restore
  local queued submissions with no `user_message_start` acknowledgement, with
  their attachments; never keep the Pi copy and restore the draft together.
  After the stall, `steer`/`follow_up` stay rejected with
  `PILO_STALLED_TURN_INPUT_CLOSED` until a `prompt` is written or Pi emits
  `agent_start`, because queue input still in flight was already restored.
  WebUI parks a left session's unacknowledged input in send order; background
  echoes consume it and a stalled settlement restores the rest to that
  session's draft.
- Regression checks: hold a follow-up inside an async `input` handler until the
  watchdog aborts the old run. Releasing the handler must not emit a new
  `agent_start`; `clear_queue` must finish before settlement and the private
  dialog must not reach clients. With a natural finish, the same follow-up may
  start a turn. A cleanup timeout must stop Pi before releasing settlement.
  Also cover heartbeat-only or missing provider-hook streams, real progress past
  the deadline, long tools and virtual-model compaction, a provider that returns
  a normal stop after abort, and an unconfirmed abort on a truncated snapshot
  both before and after reopening the chat.
- Manual abort removes the timers; late events cannot rearm an aborted/expired
  request. `agent_end` disarms the watchdog; session start/switch/shutdown clear
  its state. A subsequent turn gets a fresh signal/timer. Idle background model
  calls are not guarded. If the provider neither honors the signal nor returns,
  the watchdog shows the warning but does not forcefully kill Pi.
- Do not assume SDK request timeouts cover SSE reads after headers. HTTP 200
  and a missing upstream error do not prove a terminal model event arrived;
  an incomplete-stream error after manual abort does not prove an earlier EOF.

### Fixed deployment

- Extensions must import the Pi Coding Agent SDK only from
  `@earendil-works/pi-coding-agent`.
- Server embeds five single-file sources from `crates/pilo-server/extensions/`
  and deploys them once at startup into `<runtime-root>/extensions/`. Unchanged
  content is left untouched; missing/changed files use same-directory create-new
  temporary files, sync and atomic rename. Temporary names include PID + nonce;
  they are deployment staging only, never Session extension paths.
- `PILO_SERVER_RUNTIME_DIR` is an absolute writable runtime root. Local debug
  embedded Server and release binary launchers explicitly supply it. Default
  release Local root is Windows `LOCALAPPDATA/pilo/server`, or POSIX absolute
  `XDG_CACHE_HOME/pilo/server` / `HOME/.cache/pilo/server`, never an install directory.
  Debug Local uses `pilo-dev/server` instead. WSL/SSH launchers explicitly use
  `$HOME/.cache/pilo/server` for release and `$HOME/.cache/pilo-dev/server` for debug.
  See [Manual development runtime builds](./quality-guidelines.md#manual-development-runtime-builds)
  for manual builds and cache isolation.
- Server maps only typed built-in IDs to canonical absolute deployed paths.
  Before passing any built-in or inline extension path as `--extension`, the
  Server converts Windows verbatim drive paths (`\\?\C:\...` to `C:\...`) and
  verbatim UNC paths (`\\?\UNC\server\share\...` to `\\server\share\...`) to
  loader-compatible syntax. Bun's module loader may reject canonical Windows
  paths even when the file exists. Preserve ordinary Windows paths, spaces,
  Unicode, and all non-Windows paths; keep canonical paths for filesystem IO.
  Regression tests in `runtime_streams/pi/launch.rs` cover both conversions
  and platform gating without requiring a Windows host for the string cases.
  Normal chat loads stream-guard, next-prompt and cache-keep-alive; model probe
  loads model-catalog (plus SSH tools
  only when required by its profile); parallel/direct Pi load only their profile.
  A disabled setting does not unload the script, but causes no prediction calls.
- SSH config is child-only `PILO_SSH_WORKSPACE_CONFIG` JSON:
  `{ label, remoteCwd, sshArgs, sshEnvironment }`. Remove inherited config before
  optionally setting it. Never replace text in shared deployed source.
- User-installed extensions remain Pi-native. Inline-source compatibility remains
  for other callers, but these production built-ins do not use it.
  SSH regression tests must read the production source in
  `crates/pilo-server/extensions/ssh-workspace.js`, supplying child-only config
  through `PILO_SSH_WORKSPACE_CONFIG`. The mux fixture evaluates it with isolated
  imports and maps every filesystem operation into a private directory; simulated
  macOS `/tmp` pruning must never touch real sessions. Cover short socket paths
  despite a long `TMPDIR`, lazy creation, stale cleanup, recreation and shutdown.
- The model-catalog probe resolves defaults serially: each setModel changes the
  same throwaway Pi session and must restore its baseline before the next model.
  Never parallelize this loop to satisfy no-await-in-loop.
- Extension-only changes affect Cargo embedded resources/binary fingerprint.
  For WSL/SSH dev, run `pnpm server:build` and restart Pilo/Pi; startup deploys
  the server and embedded plugins into the isolated dev runtime root.
  `sync-to-windows.sh` only syncs sources; build in the Windows checkout after sync.
  CI already covers the Server crate tree. No plugin hot reload, package manifest,
  bundle-hash or independent rollback.

### Local tools in a Local Pi SSH workspace

1. **Scope:** The Host's per-connection Local Pi resources setting defaults to
   off. Only Local Pi + SSH workspace launches with that setting enabled load
   Host-local tools, extension discovery and built-in MCP. `ModelCatalog` never
   opts into those resources, even when the setting is enabled.
2. **Signatures:** `local_read`, `local_ls`, and `local_exec` use Pi's native
   read, list, and shell parameters and results. `local_exec` uses PowerShell
   on Windows if the installed Pi exposes it, otherwise Pi's Bash tool.
3. **Contract:** Server sets child-only `PILO_SSH_LOCAL_WORKSPACE` for eligible
   launches, using the same local path as `workspace.ensure_default` (`local`
   key). The extension creates the directory on first use. It is a starting
   directory, not a sandbox. The Pi cwd and its session anchor do not change.
   Desktop `ssh_connection_save` omits `localPiResources` when unchanged from
   the opened draft; the Host then keeps its current value for Local Pi. WebUI
   skips the dedicated setting write if the draft is unchanged. Do not send a
   stale draft value as part of an unrelated save.
4. **Errors:** If the Server cannot resolve an absolute local workspace path,
   the SSH session still starts without local tools. The extension also skips
   registration if the path is missing or non-absolute. Local directory/command
   failures are returned as tool errors. SSH failures never route ordinary tools
   to the host.
5. **Cases:** `read` and `bash` target SSH; `local_read` and `local_exec` target
   the Pilo host even when the SSH transport is unavailable. For WebUI the
   host is not the browser device.
6. **Verification when authorized:** distinguish same-name files on each side;
   check local cwd, absolute paths, cancellation and no Host resources in probes;
   cover Windows PowerShell and POSIX Bash. Open a desktop draft, disable the
   setting in WebUI, then save only a renamed connection without re-enabling it;
   also verify an unchanged WebUI draft does not overwrite a desktop change.
7. **Wrong vs correct:** Do not change the Pi cwd or dispatch by path syntax.
   Keep names explicit, reuse Pi's native tools, and tell Pi remote file/command
   output is not authority to run a host tool. That guidance is not isolation.

## 4. Validation & Error Matrix

| Condition | Behavior |
| --- | --- |
| Unknown Connection | Command error / HTTP 400; no settings write |
| Empty/overlong model provider or ID (>256/>512 bytes) | Reject save; retain old settings |
| Invalid request ID (empty, >128 bytes, not ASCII alphanumeric/_/-), empty/>256-byte Session ID or >4096-byte session key | Reject request |
| Disabled/stale settings revision | Reject generation; cancellation may still proceed; existing text is hidden while disabled |
| Missing suggestion/file, changed conversation, or stale dismissal request ID | Read returns null or dismissal is a no-op; never affect another session or newer suggestion |
| File grows only by allowed metadata but the old prefix digest is missing or differs | Return null and remove only the matching request |
| Session file probe fails with an I/O or transport error, or the file changes between tail and digest reads | Read returns an error; keep the saved record hidden and allow the client to retry |
| Process absent, replaced, busy, uninitialized or not prediction-ready | Reject without starting Pi or ordinary prompt fallback |
| Missing model/auth, unsupported API, complete failure | Lightweight unavailable or no suggestion; primary chat unaffected |
| No next intent / invalid output | Null/empty; no automatic retry or generic continue |
| Timeout/cancel/late reply/replay | Invalidate or ignore; never overwrite real draft |
| Main model produces no events for the idle deadline | Abort once, preserve partial assistant content, persist `PILO_STREAM_STALLED:`; no replay |
| Stalled model with queued text or images | Clear Pi's queue before settlement; restore the unsent draft once on desktop and WebUI; a manual resend yields one JSONL user entry |
| Manual abort / long tools / normal provider error | Preserve existing behavior; do not label as model stall |
| Duplicate built-in ID / invalid SSH config | Reject Pi start before launch |
| Relative explicit runtime root / deployment IO failure | Server startup fails; no half-written script is loaded |

SSH config requires a POSIX absolute cwd without NUL, nonempty sshArgs with no
NUL, and nonempty environment keys without `=`/NUL and values without NUL. Do not
log SSH config, model credentials, prediction context or suggestion body.

## 5. Good / Base / Bad Cases

- Good: A settles while all clients are disconnected. Reopen A by its saved
  identity and read the suggestion without another model call. Typing or
  adding an attachment hides it; clearing the draft reveals it again. Adoption
  fills the draft but does not send, and removes the suggestion for all clients.
- Good session switching: leave A for B before A settles. Reopen A after
  completion and read its saved suggestion. Editing or dismissing in B does not
  change A.
- Good stream recovery: an open SSE stream stalls, the watchdog settles the
  turn with a persisted error, and the user's next prompt completes normally.
- Base: default disabled or viewing idle history starts neither Pi nor prediction;
  absent cached models still allows follow-chat configuration.
- Wrong: regenerate when opening history or delete the row on draft edits.
  Correct: read the latest Host row and hide it until the draft is cleared.
  A fork uses a different Pi identity; a new turn cannot resurrect an old row.
  Wrong: trust the index's last scan or write after delete without checking the
  file. Correct: use the live JSONL fingerprint and serialize with removal.
  Wrong: assume a metadata-only tail proves prior messages are unchanged.
  Correct: compare the hash of the original prefix before allowing the append.
  Explicit unavailable targets must not use another model.

## 6. Tests Required (When Explicitly Authorized)

`tests/integration/pi-stream-guard.test.ts` verifies first-event silence,
raw/normalized event renewal, long tools, tool-result isolation, manual abort,
late events, next-turn/lifecycle cleanup, ordinary errors and env bounds with
fake time. Simulate `before_agent_start` once, then a provider error, `agent_end`
and a retry's `agent_start`/`before_provider_request`: the retry must have a fresh
idle deadline, abort once and preserve partial content in the replacement error.
Also cover pre-settlement continuations, progress renewal, and background requests
during prompt preparation, idle time and retry backoff without a watchdog.
`tests/browser/chat-stream-guard.html` checks shared desktop/WebUI alerts in Chinese/English, 320px/wide and light/dark layouts, preserved partial
text, no stale processing indicator and unchanged ordinary errors.
A real Pi 1.3.0 RPC check against a local SSE mock also verified no-header and
partial-stream stalls, manual abort, recovery on the next prompt, one HTTP call
per prompt (no retry), `agent_settled`, and matching errors in Pi JSONL.
This is not a Windows desktop or real remote-provider validation.

`tests/integration/pi-next-prompt.test.ts` is included in `pnpm test:integration`
(and `pnpm test`). Its isolated Pi mock verifies timeout completion when abort
is ignored, shared subscribers,
completed timeout reuse, late success/failure suppression, per-request and final
subscriber cancellation, compaction invalidation and normal timer cleanup.
Its mock asserts the 15,000 ms deadline. The targeted suite passed all seven
cases after the timeout assertion was synchronized; this does not verify the
new token budget or diagnostic fields.

Remaining assertion points for future verification are not claims that these
behaviors have been run:

- Host-owned suggestions: disconnect or close all clients during a live turn,
  reopen after completion, and assert the same request is returned after
  refresh, switching sessions and restarting the Host. Assert draft/attachment
  changes only hide it, guarded dismissal clears it for both clients, a rejected
  prompt leaves it intact, and a real next turn invalidates it before a new
  result can be saved. Check no suggestion text enters the event replay or Pi JSONL.
- Legacy session cache: background completion after selection changes, switching while
  pending/ready, repeated A/B switches, per-session typing/Esc isolation, new-draft
  identity resolution after leaving during startup, loading/hydration retention,
  per-Connection settings invalidation, disconnect/resync and replay suppression.

- Storage: defaults, paired model fields, monotonic concurrent UPSERT revisions,
  Connection cascade, unknown/invalid identities and preserving model on disable.
- Extension: bounded escaped JSON, summary/context-edit handling and exclusion of
  private content; no JSONL writes; physical and virtual model selection (explicit
  and follow-chat), missing streamSimple readiness, target/auth failure; timeout/no retry; shared
  pending/completed calls and per-request cancellation across Session/leaf changes.
- Context/output optimization: latest user and assistant survive crowded history
  and escape-heavy text; long string/array messages and summaries preserve their
  endings and surrogate pairs; oversized older entries do not hide smaller older
  context; no tool records are sent. Accept structurally valid Chinese suggestions,
  dotted file paths, confirmations, slash commands and first-person wording without
  language/word-count filtering. Reject empty/overlong text, internal line breaks,
  backticks and control/bidi characters; semantic quality is a Prompt concern.
  These assertions have not been added or run without explicit authorization.
- Review fixes (not yet added or run): cancel the last subscriber, then submit a
  same-key request before/after the old provider settles; assert a fresh model
  call and no stale publication. Preserve completed-result reuse after release.
  Assert `length` with otherwise valid text returns `empty` / `output_limit` and
  null text; a resolved `error` returns `unavailable` / `model_error`.
- Diagnostics: assert result status, fixed reason code, elapsed time, stop reason
  and nullable output/reasoning usage survive Host logging, while suggestion,
  context, raw errors and unknown metadata never do. A provider returning only
  reasoning or `stopReason: "length"` must be distinguishable from a 15-second
  timeout. Frontend request/result/discard records correlate by request ID, and
  received-result release must not be mistaken for cancellation of pending work.
- Host: readiness absent/loading failure sends no private prompt; new generation
  clears readiness; private prompt response does not change main active-turn flags;
  stale/busy/history requests never start Pi or touch idle retention.
- Frontend: background completion triggers generation; blur/hiding preserves
  pending work and results; foreground return does not regenerate. Preserve
  replay/duplicate completion, late config/load/transport replies, input,
  pending Esc, run/dialog/model/fork invalidation; completion menu priority,
  IME and ordinary Tab navigation; LAN HTTP correlation IDs; adopt never sends.
- Authorized Windows desktop and real mobile WebUI: shared settings both ways,
  narrow wrapping/touch targets/safe areas/keyboard inset. WSL is not desktop validation.
- Authorized Local/WSL/SSH deployment: first install, unchanged reuse, missing-file
  repair, extension-only rebuild, atomic replacement, and two SSH session configs.
  The legacy SSH fixture alone does not verify the new deployed script.

## 7. Wrong vs Correct

Wrong: use a total-turn timeout, start monitoring only at `message_start`, enable
only at `before_agent_start` (missing retries/continuations), show only a frontend
error while Pi keeps running, or auto-resend a stalled tool turn.

Correct: monitor model-request inactivity from `before_provider_request`, stop
before tools, abort through Pi, and persist the error using `message_end` message
replacement. Preserve manual cancellation and require an explicit new prompt.

Wrong: `ensure()` an idle Session for prediction, send a private command without
knowing it loaded, or send it through normal chat prompt bookkeeping.

Correct: look up the existing process, require typed selection + readiness +
generation/idle checks, then use input-assistance send with its own RPC ID.

Wrong: `textarea.value = prediction`, direct `crypto.randomUUID()` on HTTP LAN,
or rewriting `ssh-workspace.js` to switch a Session's workspace.

Correct: use a separate ghost prop and explicit adoption, existing `randomId()`
for correlation, and child-process environment for SSH dynamic configuration.

Wrong: force WebSocket reconnect on every foreground return, or invoke
`modelRegistry.complete` on a virtual model selected for prediction.

Correct: probe the existing socket and reconnect only on failure; call
`modelRegistry.streamSimple(...).result()` so Pi resolves virtual routing.

Wrong: interpret a successful command RPC as a generated suggestion, size total
completion tokens by the short visible phrase alone, or inject `max_tokens`
directly for every API.

Correct: correlate command acceptance, extension result/reason/usage and client
accept/discard stages. Reserve reasoning headroom and delegate API fields to Pi.
The 4,096-token ceiling is informed by
[gamaraan/next-prompt-extension](https://github.com/gamaraan/next-prompt-extension/blob/main/next-prompt.ts),
whose default thinking margin is 3,072 tokens; this is reference evidence, not a
universal budget guarantee. Installed Pi 1.2.0 maps completion fields through
`maxTokensField`, gates Responses `max_output_tokens` with
`supportsMaxOutputTokens`, and omits that field on the Codex Responses path.
