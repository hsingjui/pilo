# Project Model Scope

## 1. Scope / Trigger

Apply this contract when changing model preferences, model pickers, scoped cycling,
`PiloClient`, or project preference events. Scope belongs to Pilo, not Pi settings
or session JSONL. Both transports use the Host's database.

## 2. Signatures

- Desktop native (`desktop/src/pilo/mod.rs`): `loadModelScope(projectId) -> ProjectModelScope` and
  `saveModelScope(projectId, models) -> ProjectModelScope`.
- Authenticated `POST /api/v2/call/models.scope.get` with `{ projectId }`
  and `POST /api/v2/call/models.scope.set` with `{ projectId, models }`.
- `PiloClient.loadModelScope(projectId)` / `saveModelScope(projectId, models)`.
- Storage: `project_model_scopes(project_id TEXT PRIMARY KEY,
  models_json TEXT NULL, updated_at_ms INTEGER NOT NULL)`. No project foreign key:
  these are persistent preferences, not disposable project caches.
- Response: `{ projectId, models: ProjectScopedModel[] | null, updatedAtMs }`.
  Each member is `{ provider, modelId, thinkingLevel, isDefault }`; thinkingLevel
  is null or `off | minimal | low | medium | high | xhigh | max`. `isDefault` is a
  boolean, defaulting to false when omitted in legacy data or requests. It stays
  inside the existing models JSON; no SQL column or new transport is needed.
- Event: `{ type: "project_model_scope_changed", projectId, scope }`. No
  sessionKey or process generation; publish only after a successful write.

## 3. Contracts

- No row / `models: null` inherits Pi. `models: []` is a custom empty Scope.
  An array completely replaces the inherited list; never union the two.
- Removing a project retains its complete Scope, including member order, thinking
  overrides, default markers and revision. Re-adding the same normalized path on
  the same connection restores it through `Project::stable_id(connection_id, path)`.
  Scope reads/writes still require an added project; retained preferences do not
  make a removed project accessible. Model/command caches and session indexes
  keep their existing deletion behavior. Desktop and WebUI share this storage.
- `ensure_persistent_project_model_scopes` upgrades the legacy cascading table in
  an immediate transaction: copy all rows unchanged into a table without the
  project foreign key, drop the old table, then rename the replacement. Repeated
  initialization is inert; failures roll back and propagate without losing rows.
  Preferences deleted before this migration cannot be recovered.
- New-chat startup precedence on Desktop and WebUI is explicit user selection,
  then the member marked `isDefault: true` in a custom project Scope, then Pi's
  own default. `getProjectScopeDefaultModel` in `shared/pi-model-selection.ts`
  resolves that member by provider + model ID against the available catalog,
  retaining its actual Scope order. Missing/inherited/empty/unmarked Scope or an
  unavailable marked member leaves the model to Pi; never implicitly select the
  first or another member. Existing unmarked lists now follow Pi, with no
  automatic promotion of their former first member. For startup reasoning, a
  session-level choice wins, then the selected model's Scope level, then the
  Host's `defaultThinkingLevel`, then the Pi model profile. The probed Pi default
  is only a draft preview: when following Pi, look up reasoning for the model
  from live `get_state`, not the cached default, and leave Pi's level unchanged
  if neither Scope nor Host provides a preference.
- With a provisional catalog that lacks reasoning capabilities, send only the
  model in `chat.runConfig.set`. The Host resolves the preferred level for that
  model and clamps automatic defaults against Pi's live capabilities after
  model selection. An explicit `thinking` level in the patch is still strict;
  `thinking: null` clears the override instead of requesting a default.
- Drafts store only explicit selections; derive project defaults from the current
  Scope/catalog so late responses and menu reloads cannot overwrite user intent.
  Without an explicit model selection, wait for Scope loading and (when a Scope
  default is marked) its project model catalog before allowing startup. A
  connection-wide provisional list cannot resolve a project's marked default.
  The shared composer rejects an early send before Pi starts and restores the
  draft with a loading or failure message. A resolved catalog where the marked
  model is absent can follow Pi; a failed read cannot. Scope changes never
  reapply startup defaults to an already identified/live session.
- New-chat model/thinking presentation waits for the initial Scope response and,
  for a marked default, its available model catalog. Until resolved, expose no
  tentative Pi-default model or thinking level; the shared composer shows its
  localized model-loading label. Revalidating an already resolved Scope keeps
  the current presentation, and explicit user choices remain visible immediately.
  This applies to desktop, WebUI and temporary drafts.
- One atomic upsert replaces all members. `updatedAtMs` is monotonically
  increasing per project (`MAX(now, previous + 1)`), even for restoring null.
  Consumers reject lower revisions and stale project/transport requests.
- Model identity is provider plus model ID. Preserve stored order and explicit
  thinking overrides. Catalog absence never deletes or rejects a stored member.
- `project_model_cache` stores the Pi model and command catalog, including
  scopeOrder, scopeThinkingLevel and a refresh timestamp for ordering, not TTL.
  Complete caches are reused until explicit refresh; missing/incomplete caches
  are probed once on demand (see Project Catalog and Slash Commands below).
- `getProjectScopeModels` in `shared/pi-model-selection.ts` owns the effective
  list. Inheritance orders the Host catalog first, then intersects live available
  identities. Intersecting first could accidentally turn an unavailable Pi Scope
  into the all-model fallback. Custom empty lists never take that fallback.
- Inherited Scope requires a loaded catalog with explicit scopeOrder and
  scopeThinkingLevel on every model (null is resolved, undefined is unknown).
  Legacy/bare catalogs are unresolved, not an all-model default. A custom Scope
  only requires a successfully loaded available-model list; it does not depend
  on Pi's default Scope metadata. Empty loaded catalogs differ from no catalog.
- Desktop has two independent configuration owners: `NewChatLanding` for unsent
  drafts (including temporary drafts) and `useChatSessionConfig` for opened
  sessions. Both must load/subscribe to project preferences, pass ModelScopeControls
  into ChatComposer and use the effective Scope for scoped shortcuts. Updating
  ChatPage alone does not cover the landing composer. The lazy loading fallback
  has no configuration controller and sets canEditScope=false.
- Desktop keeps the original catalog in React state, updated alongside the all
  models list on hydration, subscription and refresh. Derive Scope from that
  same snapshot, not a separate global-cache read during render. Guard hydration
  and refresh results against project/session changes. Web uses this same cached
  catalog for availability; live RPC refreshes only session state, thinking levels
  and statistics, not the model or command directory.
- Desktop scoped cycling selects in Pilo and uses existing set_model /
  set_thinking_level; Pi owns thinking-level clamping. The all-model shortcut
  keeps its original list/control flow. A singleton already selected is inert.
- Desktop subscriptions are project-global. Web handles preference events before
  activeSessionKey filtering; reconnect/resync and menu opening reload settings.
- Shared `ChatModelPicker` maintains an independent draft, initialized from the
  effective inherited list or complete custom members (including unavailable
  ones). Events update formal preferences, never the open draft. Apply is one
  save; cancel/close discards; unchanged drafts do not create overrides. Failed
  saves retain the draft; duplicate submissions are blocked.
- Only the normal Scope list offers an icon-only star, in a reserved far-right
  slot after the current-model checkmark. Non-default rows reveal an outline star
  on row hover, focus within, or cmdk active-item navigation; pointer-coarse
  devices always reveal it. The saved default has a filled star that is always
  visible, even when it is not the current model. No visible default label, star
  in the All list, or default control in the membership editor is added. Reserving
  the slot on every Scope row prevents content shifting when a star appears.
  Clicking toggles the default and saves immediately, clearing other flags while
  preserving all members (including unavailable ones), order and thinking levels.
  Inherited lists are materialized as a custom Scope when a default is first set.
  Narrow WebUI supports this action too; `canEditScope` only gates membership
  editing. Star clicks and keyboard activation never select/reconfigure a model
  or dismiss the menu. Focus returns to search before saving disables the button.
  Errors remain visible; failed saves leave the formal preference unchanged.
  Removing/clearing members in the editor removes their flags; re-adding an
  initial member restores thinking but never its old default flag. Membership
  edits still require Apply. The backend rejects multiple marked members.
- `ModelScopeControls.projectId` identifies the picker before formal preferences
  arrive. Key overlays by that stable project identity and layout capability,
  never by `scope?.projectId`: the first preference response must not remount
  the picker and reset its view, query or focus.
- All and Scope share loading/error presentation. Every actual catalog refresh,
  including incomplete-cache refreshes, reports loading; keep valid existing rows
  visible. A missing-metadata message is only appropriate after loading ends.
  During refresh, keep the refresh button focusable: use `aria-disabled` with
  a click guard for loading, not native `disabled` or `pointer-events: none`.
  Never focus the search input from the refresh action; preserve focus without
  summoning the touch keyboard or triggering Radix focus-outside dismissal.
  Refresh updates data in place, without closing the overlay or discarding the
  current view, query or editor draft. Also preserve overlay focus when loading
  completes: the new-chat composer's `disabled` state may clear after Scope or
  catalog refresh, but its re-enable autofocus must not take focus from a menu
  or dialog. Making only the refresh button focusable does not cover this path.
- Desktop retains the nested Model / Reasoning DropdownMenu, including the
  original reasoning submenu. Only the model submenu hosts the shared picker
  (`compact` single-line rows). Its input/Command owns typing and arrow keys;
  stop bubbling before Radix menu typeahead and keep Tab inside the picker.
  The root trigger keeps menu semantics; the input-bearing model popup has
  dialog semantics. Do not replace desktop menus with the flat touch panel.
- `canEditScope` controls management UI: desktop app and wide WebUI allow it;
  narrow WebUI does not. Touch/hover detection only selects the overlay type,
  not whether management is available. Touch sheets use viewport height and
  `--remote-keyboard-bottom` to stay above the keyboard, plus safe-area padding.
- Saving preferences must not start, stop, restart or reconfigure Pi. Never write
  Pi settings.json, forward a Scope configuration RPC or spawn a WebUI probe.

## 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| Project missing | `Project '<id>' was not found`; preference routes return 400 |
| Blank provider/model ID | `model scope provider and model id cannot be empty` |
| Duplicate provider + model ID | `model scope contains duplicate model identities` |
| Multiple marked default members | `model scope can contain only one default model`; no write/event |
| Omitted `isDefault` in stored JSON/request | Decode as false; no implicit first-item default |
| Invalid thinking level | Serde or JSON extraction rejects the request |
| Valid but unavailable member | Saved unchanged; excluded from effective selection/cycling |
| SQLite/read/write failure | Error propagates; failed writes publish no event |
| Scope read fails | Display error; do not reinterpret as inheritance |
| Older event/read/save response | Does not replace newer formal preferences |
| Save fails | Formal preferences unchanged, draft remains editable |
| Project removed | Preferences retained; reads/writes reject the missing project |
| Same connection/path re-added | Complete saved Scope and revision restored |
| Legacy cascading Scope table | Atomic, idempotent migration preserves all rows |

## 5. Good / Base / Bad Cases

- Base: existing project has no row, uses Pi's resolved Scope, creates no override
  merely by opening or closing the editor.
- Good: inherited five members remain checked; multiple edits stay local until
  Apply; Web and desktop then use the same saved complete list.
- Good: custom unavailable members remain in the editor and can be removed;
  searching or selecting visible results never silently drops them.
- Good: temporarily removing and re-adding a project restores its favorites and
  marked default; a different connection or path does not inherit that Scope.
- Bad: custom empty Scope must not cycle all models. Restore inheritance is a
  separate explicit null save, not the Clear selection action.
- Bad: a delayed read, project switch or another client save must not overwrite
  a newer preference or an unsubmitted local draft.

## 6. Tests Required

Add/update/run tests only with explicit user authorization. Assertion points:

- Storage: null/empty/nonempty round trips; duplicate/blank/invalid levels;
  unavailable retention; increasing same-millisecond revisions. Removal/re-add
  retains full Scope JSON and revision (including default/thinking/order), rejects
  reads/writes while removed and isolates different connections/paths; disposable
  model caches still cascade. Upgrade a legacy cascading table with multiple
  rows, repeat initialization, and check row preservation and foreign-key removal.
- Selection: identity collisions across providers; inherited order/thinking;
  custom replacement/empty; unavailable intersection before fallback; singleton;
  marked Scope default at any position with thinking override/profile fallback;
  absent/inherited/empty/unmarked/unavailable-default fallback to Pi; explicit
  user selection wins on Desktop and WebUI, including late Scope responses.
- Additional default-marker cases: legacy false decoding, true/false JSON round
  trips, rejecting multiple defaults without writes/events, marking/clearing/
  removing/re-adding a default, preserving order and thinking, hover/keyboard/touch
  star visibility independent of current-model selection, persistent filled
  default star and fixed row layout, immediate save and clearing, click/keyboard
  isolation from model selection, and cross-client propagation.
- `tests/unit/pi-model-selection.test.ts` covers marked defaults at any position,
  provider matching, unmarked legacy lists and unavailable-default fallback.
  `tests/browser/chat-run-config-cache.html` delays the initial Scope response to
  check loading presentation before the marked default and thinking are shown.
- UI: unchanged/cancelled drafts; batch actions; failed save/retry; incoming
  events during editing; narrow management hidden; keyboard search/navigation;
  delayed first preference response preserves Scope view/query/focus; refreshing
  either view keeps the overlay open and retains an existing draft. Check the
  landing page before the first message separately from opened/historical
  sessions: each enabled picker must receive a populated Scope controller.
- Catalog: incomplete-cache refresh shows loading in both views; inherited bare
  metadata stays unresolved; custom Scope works with bare availability; empty
  loaded catalogs remain distinct from missing catalogs; old-project hydration
  cannot replace the current project's snapshot.
- Existing `tests/unit/chat-composer-run-config.test.ts` keeps asserting the genuine
  root DropdownMenu trigger's `aria-haspopup="menu"`, Slot prop forwarding,
  disabled state and accessible name. No assertion change is needed merely
  because the model submenu now contains search/Scope controls.
- Cross-transport: event before session filtering, stale responses, project
  switching and reconnect; no Pi process/config mutation while editing.

## 7. Wrong vs Correct

- Wrong: cascade-delete project Scope preferences along with disposable caches.
- Correct: keep Scope keyed by stable project ID independently of the project row;
  validate project existence at the existing read/write boundaries.

```ts
// Wrong: an explicit empty override falls back to the full catalog.
const effective = custom.length ? custom : getPiQuickCycleModels(catalog);

// Correct: absence and empty are different; use the shared projection.
const effective = getProjectScopeModels(available, preference, hostCatalog);
```

```ts
// Wrong: session filtering drops project-global preferences.
if (event.sessionKey !== activeKey) return;

// Correct: consume Scope changes first; they have no process generation.
if (event.type === "project_model_scope_changed") {
  scopeController.handleEvent(event);
  return;
}
if (event.sessionKey !== activeKey) return;
```

## Project Catalog and Slash Commands

### 1. Scope / Trigger

Use when changing model/command discovery, cache freshness, composer suggestions
or catalog refresh in Desktop and WebUI. A session having run previously does
not mean its Pi process is still running when reopened.

### 2. Signatures

- `ProjectPiModels` / `ProjectModelCache` adds `commands: PiCommand[] | null`.
- `project_model_cache.commands_json TEXT NULL`; additive migration preserves
  old caches. `null` means unknown; `[]` means successfully discovered empty.
- `project_model_cache_set` accepts optional commands alongside model fields.
- Authenticated `POST /api/v2/call/models.get` with `{ projectId }` reads the
  shared snapshot; `POST /api/v2/call/models.set` with `{ cache }` saves it and
  assigns the Host timestamp.
- `loadModels(projectId)` reads the saved snapshot on both transports.
  The shared `ModelCatalogStore.open(projectId, connectionId)` starts a project
  probe when the snapshot is missing or lacks Scope metadata. The connection's
  model list may populate All in the meantime, but does not supply the
  project's Pi default or inherited Scope. Refreshes deduplicate per project.

### 3. Contracts

- One throwaway `noSession` probe reads models and `get_commands` from the same
  project/Pi environment, preserving the existing extension/RPC model fallback.
  Remove the probe-only `pilo_model_catalog` command before caching.
- The shared Host chat service recognizes the `ModelCatalog` built-in and disables
  built-in tools and context-file loading for that probe only. Both prepare/start
  skip chat cache keep-alive configuration. The project probe and
  `models.available` both follow the project's Pi runtime extension policy,
  including the Local Pi resources opt-in for SSH workspaces. This lets Pi
  register the same providers as it would for a chat without creating a session.
  Do not force `--no-extensions` or blanket resource disabling for these project
  probes; the isolated Connection settings catalog remains separate.
- No catalog TTL, hourly polling, per-draft forced refresh, separate command
  probe, or per-session command reload. Configuration changes need manual refresh.
- Desktop startup background preloading uses `useAppCatalog.homeProjects`, so only
  projects under sidebar-visible Connections (`shownInHome: true`) are eligible.
  Hidden Connections must not start Pi just to warm model caches. Explicit refresh
  and catalog loading for an actively used project retain their on-demand behavior.
- Desktop landing/opened-session composers and WebUI derive suggestions and
  extension-name routing from the same project catalog. Passive completion must
  not start a history session. Executing a known extension still ensures Pi.
- Web probes reuse the existing event socket, register RPC waiters before send,
  scope events to their probe session key, wait for the socket before startup,
  and release timers/listeners/processes on completion or failure.
- Command query failure retains previous commands (or null if unknown), never
  turns failure into an authoritative empty list, and does not fail model loading.
  Cache writes preserve known commands when an older client omits them.

### 4. Validation & Error Matrix

- Complete old timestamp: reuse without probing; timestamp orders updates only.
- Missing cache/command field/model profile metadata: probe on demand.
- Command failure: warning and retained commands; retry on a later request when
  the resulting cache is still incomplete. Persistence failure retains the
  in-memory snapshot and logs the error.
- Unknown project on HTTP save: 404. Non-catalog extension, sessionPath or missing
  noSession on a remote probe: 400. Authentication remains mandatory.

### 5. Good / Base / Bad Cases

- Good: reopen a stopped session on mobile; `/` shows extension and Skill entries
  from the cache, without sending a command to that stopped runtime.
- Base: restart/switch drafts with a complete cache; no new Pi probe.
- Bad: creating a separate landing command process or gating candidates on
  `runtimeReady` repeats the lifecycle mismatch behind issue #4.

### 6. Verification Required (When Authorized)

Cover extension-registered model discovery in project refresh and
`models.available`, SSH Local Pi resource opt-in and opt-out, NULL/empty command
migration and round-trip, retained commands on query failure, internal-command
exclusion, old complete cache reuse, missing-cache deduplication, manual refresh
from both clients, RPC correlation and cleanup, project switching during refresh,
and no new indexed session after a Web probe.
Implemented assertions live in `tests/unit/pi-models.test.ts` (no age expiry, shared
probe deduplication, internal-command filtering, retained commands on failure and
probe cleanup/retry) and `runtime/storage.rs` (migration, NULL/empty commands,
older-client writes, stale-write rejection and cascade deletion).

WSL verification passed: `pnpm check`, `pnpm test:unit` (186 tests), `pnpm build`,
`cargo fmt --all --check`, `cargo check --offline`,
`cargo test --offline --workspace --lib` (134 tests), and
`cargo clippy --offline --all-targets --all-features -- -D warnings`.
Windows Desktop and actual mobile-browser end-to-end checks remain unverified.

### 7. Wrong vs Correct

Wrong: `if (!runtimeReady) return` before discovering composer commands, or
`loadModels(true)` on every draft mount. Correct: derive commands from the project
catalog and refresh only when missing/incomplete or explicitly requested.
