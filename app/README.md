# Pilo desktop (nsh)

## Native runtime

`new Pilo()` uses `app.hsingjui.pilo` under `%APPDATA%` on Windows,
`~/Library/Application Support` on macOS, or `$XDG_DATA_HOME` (default
`~/.local/share`) on Linux. Debug builds append `.dev` to the directory
name, and tests can pass a separate absolute path.
Call `bootstrap()` for saved projects, live chat snapshots, Host preferences
and `eventSequence`. The sequence is captured before reading the snapshot
state; it is not a transcript watermark. Await `shutdown()` before quitting
the app.

Each `Pilo` subscribes to runtime events before its first bootstrap. Use one
`nextEvents(max)` poll at a time with a positive safe-integer batch size.
It returns `{ type: "events", events }` with ordered, sequenced runtime envelopes,
`{ type: "gap", firstMissed, lastMissed }` with the inclusive range dropped on
overflow, or `{ type: "closed" }` when the runtime shuts down. The queue is
bounded to 2,048 events or 16 MiB of serialized envelopes, whichever is reached
first. On a gap, bootstrap again and keep polling the same `Pilo` instance.

Use `loadPreferences()` and `savePreferences(patch, initial?)` to read or update the
existing Host preferences. Both return the current revision and complete
values; ordinary writes patch only the supplied fields. At startup, nsh shows
the system locale and calls `savePreferences({ locale }, true)` before
loading app state. The Host only fills in missing values on this one-time
initialization; an explicitly saved locale, shortcut, or font preference in
`pilo.sqlite3` always wins.

Use `loadThemeSettings()` and `saveThemeSettings(update)` for saved Host
appearance. Both return the complete Host settings, including
`themeCustomTokens` and the read-only `themeCustomConversion` report.
Token-only saves keep the legacy CSS.

`systemFontFamilies()` lists the installed font families as
`{ family, monospace }`, using CoreText (macOS) or DirectWrite (Windows) for
the monospace trait; other platforms return none.

`listProjects()` refreshes the saved project catalog without loading live chat
snapshots. `listSessions(projectId)` reconciles the session index and returns
saved sessions, not live chat state.
`searchSessions(projectId, query, limit?)` searches saved message text and
returns matches with the session path and ID, role, snippet, and timestamp.
The Host automatically names new desktop and Remote WebUI chats using the
connection's naming model, even if the sending client disconnects.
`generateSessionTitle(projectId, message)` only returns a proposed title (or
`null` if unavailable); it does not change the session.
`searchProjectFiles(projectId, query)` returns the project-relative file
paths matching a query, for composer `@` mentions.
`uploadChatFile(projectId, name, data)` stores a composer attachment inside
the project and returns the path an `@` mention references;
`removeChatFile(projectId, path)` removes one.
`deleteSession(projectId, sessionPath)` removes an indexed session and
returns `{ method: "trash" | "unlink" }`.

`listConnections()` returns Local plus every WSL and SSH connection.
`addProject(connectionId, path)` adds a project to the catalog.
`readConnectionDir(connectionId, path?)`
lists one directory level on the connection (`/` when omitted), for the
remote folder browser. `pickLocalProjectDirectory()` opens the host's
native folder picker and resolves with the chosen path, or `null` when
cancelled; it is host-only.

`loadHistory(projectId, sessionPath, options?)` reads settled Pi history
without starting a chat. It returns `{ history, fingerprint }` and uses the
same reader and defaults as the WebUI. Options are `startMessage`
(zero-based; defaults to the tail), `messageLimit` (default 256, clamped to
1–256), `includeMessageIndex` (default true), and the optional fingerprint
from a previous read. A missing session is rejected. Use this reader for
sessions without running Pi or to recover settled history after an unsafe turn; the
result has no transcript event sequence.

`loadConnectionModels(connectionId)` queries Pi's current user-level catalog
for the connection, not a union of project caches.
`loadModels(projectId)` returns the Host's saved project catalog (models,
commands, defaults and refresh timestamp), or `null` if none is cached.
It does not launch Pi or refresh the cache.

`loadModelScope(projectId)` reads the Host's project model scope and returns
`{ projectId, models, updatedAtMs }`. Each model is
`{ provider, modelId, thinkingLevel, isDefault }`. A missing scope returns
`models: null` (inherit Pi) and `updatedAtMs: 0`; `models: []` means an
explicit empty scope. An unknown project is rejected.
`saveModelScope(projectId, models)` replaces the scope with the supplied
ordered array (`[]` clears all members), or restores Pi inheritance with
`null`. `thinkingLevel` is null or one of `off`, `minimal`, `low`,
`medium`, `high`, `xhigh`, and `max`; omitted `isDefault` is false,
and at most one member may be the default. A successful save returns the
updated scope with a larger `updatedAtMs` and publishes
`project_model_scope_changed` with `projectId` and `scope`. Neither call
launches Pi.

`loadCacheKeepAliveSettings(connectionId)` returns the connection's saved
model policies (ordered by provider and model ID), or `[]` if it has none.
Each policy has `connectionId`, `provider`, `modelId`, `enabled`,
`cacheTtlSeconds`, `idleKeepAliveSeconds`, and `updatedAtMs`. An unknown
connection is rejected. Loading does not launch Pi.
`saveCacheKeepAliveSettings(settings)` upserts one policy by connection,
provider, and model ID. TTL must be 10–86400 seconds and idle duration
60–86400 seconds. The Host assigns a monotonic `updatedAtMs` for that policy,
returns the saved policy, and publishes `cache_keep_alive_settings_changed`
with `settings`. Saving may reconfigure already-running eligible Pi sessions
on that connection, but does not launch Pi.

`loadNextPromptSettings(connectionId)` returns
`{ connectionId, enabled, model, updatedAtMs }`, where `model` is
`{ provider, id }` or `null` (follow the chat model). With no saved row,
it returns `enabled: false`, `model: null`, and `updatedAtMs: 0`.
An unknown connection is rejected. Loading does not contact Pi.
`saveNextPromptSettings(connectionId, enabled, model)` replaces the saved
settings and returns the updated snapshot with a larger `updatedAtMs`.
Pass the selected model again to retain it when disabling prediction, or
pass `null` to follow the chat model. A successful save publishes
`next_prompt_settings_changed` with `settings`. Saving does not contact Pi.
`requestNextPrompt({ sessionKey, sessionId, requestId, generation, revision, cancel? })`
returns `Promise<void>` once the command is sent to the existing Pi process;
it never starts a chat. Use the running chat's generation, Pi's session ID,
and the settings' `updatedAtMs` as the revision. Predictions require an idle,
ready chat and current enabled settings. Set `cancel: true` with the same
request identity to cancel, even if the settings have since changed.
Results arrive through `nextEvents` as `extension_ui_request` events with
`method: "setWidget"`, `widgetKey: "pilo.next-prompt.v1"`, and one JSON result
in `widgetLines`; match the session, generation, request ID, and revision. This
request path is for older clients and temporary chats.

For saved chats, the Host generates after the live turn settles and stores the
latest suggestion separately from Pi history. `nextPrompt.get({ projectId,
sessionId })` returns the record or `null`; `nextPrompt.dismiss({ projectId,
sessionId, requestId })` removes only that record. Reopening or reconnecting reads
the record without starting Pi. A draft or attachment only hides it; adopting,
dismissing, or starting another turn clears it.

`loadPromptEnhancementSettings(connectionId)` returns
`{ connectionId, enabled, model, updatedAtMs }`, where `model` is
`{ provider, id }` or `null` (follow the chat model). With no saved row,
it returns `enabled: false`, `model: null`, and `updatedAtMs: 0`.
An unknown connection is rejected. Loading does not contact Pi.

`savePromptEnhancementSettings(connectionId, enabled, model)` replaces the
saved settings and returns the updated snapshot with a larger `updatedAtMs`.
Pass the selected model again to retain it when disabling enhancement, or
pass `null` to follow the chat model. A successful save publishes
`prompt_enhancement_settings_changed` with `settings`. Saving does not contact Pi.

`enhancePrompt(projectId, draft, model)` returns the rewritten draft as a
string. The project's connection must enable prompt enhancement. The saved
model takes precedence over the supplied chat model (`{ provider, id }`);
pass `null` to let Pi use its default if neither model is specified. The
Host runs a throwaway Pi process with no session or resources, so the
rewrite does not enter the transcript or consume the chat queue. The Host
strips wrapping fences and quotes. Empty drafts, disabled settings,
unavailable models, empty replies, and Pi failures reject the call.

Use `readProjectImage(projectId, path)` for a project-relative image and
`readHistoryImage(projectId, sessionPath, imageId, fingerprint?)` for a
transcript attachment. Both return `Uint8Array` bytes; nsh `Image` accepts
a Blob URL made from those bytes. The optional fingerprint carries
`fileSize` and the exact `fileMtimeNs` string.

Use `startChat({ projectId, sessionKey, sessionPath?, noSession?, builtinExtensions? })`
to start or resume Pi and get its ready process snapshot. Omit `sessionPath`
for a new session; `noSession` defaults to false. The optional client-selected
built-in extension is `{ id: "model-catalog" }`.
The bridge does not accept per-launch inline Pi extension sources. Host-managed
built-ins and Pi's normal extension discovery do not use that argument.
`stopChat(sessionKey, reason?)` stops the Pi process for that key and is a
no-op if the session is not running.
`chatState(sessionKey)` returns the live runtime metadata and Pi process
snapshot for that key, or `null` if no state is available. It does not return
transcript text.
`chatTranscriptSnapshot(sessionKey: string, window?): Promise<unknown>`
captures an existing chat's transcript without starting Pi; it rejects unknown
or closing sessions. The optional window is
`{ startMessage?: number, messageLimit?: number, includeMessageIndex?: boolean }`.
Omit `messageLimit` for all messages. When supplied, the reader clamps it to
1–256, defaults to the tail when `startMessage` is omitted, and includes the
message index on request. The result has
`{ eventSequence, sessionKey, generation, history, live, liveStartedAtMs?, liveElapsedMs?, liveUserImages? }`.
`history` is the existing history response, including its fingerprint; `live`
is `{ type: "idle" }`, `{ type: "active", events }`, or `{ type: "truncated" }`.
`liveStartedAtMs` is the active reply segment's original Host start time in Unix
milliseconds. `liveElapsedMs` is its monotonic elapsed time when the Host returns
the snapshot. Neither field is required.

Subscribe before requesting the snapshot and keep polling the same stream.
For an idle cut, history is settled and there are no live events. For an active
cut, history ends at the start-of-turn boundary and `live.events` holds the
ordered runtime event payloads captured through the cut. Replace that session's
transcript with history, apply all `live.events` if active, then replay stream
events for the same session and generation strictly above `eventSequence`.
For an active cut, `liveUserImages` maps each `images` descriptor list to the
zero-based `userIndex` among `user_message_start` events. Streamed starts carry
their descriptors directly. For a `live:` image ID, pass the chat key instead
of the file path to `readHistoryImage`; the bytes come from a bounded Host
cache, not from the event stream. Saved images still use the session file.
Discard buffered events at or below that cut only for that transcript, not
other sessions or global state. A gap or generation change requires a fresh
cut. On `truncated`, do not apply its empty history or resume replay from that
cut; wait for Host activity to confirm the turn settled and then refetch.
Local, SSH and WSL use the same snapshot and event replay. SSH/WSL read the
pre-prompt history prefix on the running Pi process's pilo-server connection.
If that prefix is unavailable or cannot be verified, the active snapshot is
truncated. The bootstrap sequence is not a substitute for a transcript cut.
`sendChatCommand(sessionKey, command)` forwards a Pi RPC command object to
the running session. The promise resolves once the command is sent; consume
its response and any turn events via `nextEvents()`.
`shutdown()` closes the event stream and tears down running Pi processes,
including active turns; it does not wait for a reply to finish.

`openTerminal(projectId, cols, rows)` opens a shell in the project's
environment (local, WSL or SSH, through its pilo-server) and returns
`{ id, projectId, title }`. `writeTerminal(id, bytes)`,
`resizeTerminal(id, cols, rows)` and `closeTerminal(id)` act on it; closing an
absent terminal succeeds. Use one `nextTerminalEvents(max)` poll at a time: it
waits for at least one event and returns them in order, `{ type: "output",
terminalId, data }` with base64 `data`, `{ type: "exit", terminalId }` and
`{ type: "error", terminalId, message }`. Undelivered events are bounded to
16 MiB, the oldest dropped first; `nextTerminalEvents` returns `[]` once the
runtime has shut down. The app shows each terminal in a title-bar
tab with `nsh/base`'s `Terminal`, decoding the output as streamed UTF-8.
`projectOpenInApp(projectId, app, path?)` opens the project in `finder`,
`ghostty`, `rex`, `winc`, `explorer` or `powershell`; editors open through their
URL schemes (`zed`, `vscode`, `cursor` in `capabilities.openUrl`). Rex opens local
folders on macOS and Windows, or the containing folder when given a file.

`loadSessionReadStates()` reads the saved read revisions across projects.
Call `markSessionRead(projectId, sessionPath, revision)` with the positive
safe-integer revision the client observed. It returns the resulting read
state without moving it backward or past the latest completed revision.
The app marks the open session read while it is the active app. macOS tests
run their apps in the background, so that case runs there only with
`nsh test --target macos --foreground tests/read-open-session.test.ts` and
is passed over in the plain macOS run.

Build the local development server with `cargo build -p pilo-server` from
the repo root. The app prefers `target/debug/pilo-server` (`pilo-server.exe`
on Windows) and falls back to `target/<arch>-apple-darwin/debug/pilo-server`;
`PILO_SERVER_BINARY` can override both with an absolute path. Development
WebUI assets come from the same repo
root's `dist/`, even when nsh generates its own manifest.

## Release builds

Once the workflow is on the default branch, open **Actions → Release → Run workflow**
in GitHub and select the branch to build. Download the packages from that run's
**Artifacts**: a Windows x64
installer and portable ZIP, an Apple Silicon DMG and app tarball, and a Linux
x64 tarball (GTK 4.14 or later). Manual builds only upload workflow artifacts
unless you select **Publish Nightly from main**. They embed the update source
only when the public key below is configured.

For a release, make sure the root `Cargo.toml` workspace version matches
`nsh.json`, the desktop `Cargo.toml`, and the local package entries in both
Cargo lockfiles. Push the matching `v<version>` tag. The workflow creates a
draft only after all three builds succeed, the final packages are signed, and
the nsh update manifest is signed. Review the packages before publishing. Tag
runs reuse `TAURI_SIGNING_PRIVATE_KEY` and, if the key is password-protected,
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to give each package a matching `.sig`
file. Manual runs do not produce these signatures.

To verify a download, save the package and its `.sig` together. Decode the
Tauri signature and verify it with the existing Pilo public key using Minisign:

```bash
asset=Pilo-vX.Y.Z-macos-arm64.dmg # Replace with the downloaded filename.
openssl base64 -d -A -in "$asset.sig" -out "$asset.minisig"
minisign -Vm "$asset" -P 'RWSj2ZxAmPuk9OWT1sIsn74KLN+X3OEX5FBIWkEZpFC/2wKDmCETb828'
```

These signatures verify downloads; they do not replace OS code signing. On
macOS, the shared build ad hoc signs `pilo-server`. `nsh package` ad hoc
signs the app, and the workflow signs it again after adding the WebUI and
runtimes, before creating the DMG and the update tarball. The app is not
notarized. Users of the old Tauri app must install the first nsh version
manually; future updates use nsh, not the old Tauri feed.

### nsh app updates

Generate a separate key pair once with `nsh keygen pilo-update` in a private
local directory. Configure the repository's GitHub Actions variable and secret:

```bash
gh variable set NSH_UPDATE_PUBLIC_KEY --repo hsingjui/pilo < pilo-update.pub
gh secret set NSH_UPDATE_PRIVATE_KEY --repo hsingjui/pilo < pilo-update.secret
```

Back up the private key securely and never commit it. Keep the same key pair
across releases: installed apps trust the public key embedded at packaging
time. The workflow signs `latest.json` as `latest.json.sig` with this key and
publishes both alongside the archives it hashes: the Windows portable ZIP,
the macOS app tarball, and the Linux tarball. Neither the DMG nor the Windows
installer is an in-place update archive. Drafts and prereleases are not offered
by the default GitHub update source.

### Nightly builds

At 00:42 `Asia/Shanghai`, **Release** builds `main` and updates the rolling
[Nightly prerelease](https://github.com/hsingjui/pilo/releases/tag/nightly). To
publish on demand, run the same workflow from `main` with **Publish Nightly
from main** selected. Other branches can build artifacts but cannot publish
Nightly.

The workflow takes the next patch after the latest published stable release
and appends `-nightly.<run_number>` (e.g. `0.6.3-nightly.142` after `0.6.2`).
It stamps that version into CI checkouts only, and reuses it on reruns. All
three desktop packages are built and signed before the channel changes.
Only the live manifest and its signature are replaced; uploaded packages keep
their names and bytes. Before replacing the live files, the publisher backs up
the current signed pair on GitHub. If interrupted, the next publish attempt
repairs the feed before trying to advance it. The release retains the latest
three published builds. Use the commit link in the release notes for the
current build’s source, not the GitHub-generated archive for the rolling tag.

In **Settings → About → Updates**, turn on **Receive Nightly updates**. The
app checks for stable updates first and checks Nightly only when no newer
stable release is offered. Turning the switch off stops Nightly checks; the
app will not downgrade. The setting is local to the desktop app.

### Installed packages

On Windows, the installer puts the app in the `pilo-app` subdirectory so the
updater replaces only Pilo's files, not Inno Setup's uninstall files. For
portable installations, extract the archive into its own directory and keep
unrelated files outside it. Stage updates before shutting down the Host and
swap them at exit (`installOnQuit`), so running local servers do not hold the
old runtime files open during replacement.

Each package includes the built WebUI in `webui/` and all four server
runtimes in `runtime/`. These directories live in `Contents/Resources/` on
macOS and next to the app executable on Windows and Linux.

Each package also includes the `pilo` CLI in `bin/` (`pilo-dev` for the
`app.hsingjui.pilo.dev` app, with `.exe` on Windows), separate from the server
runtimes. The CLI connects to the app ID it was built for, so the workflow
builds it with `PILO_CLI_APP_ID` set to the final manifest's `id`; a CLI built
without it defaults to `app.hsingjui.pilo.dev`. The Settings → CLI page in the
desktop app links this binary onto PATH: `/usr/local/bin` on macOS (after an
administrator prompt, or `~/.local/bin` when it is canceled), `~/.local/bin` on
Linux (an AppImage links a copy in `~/.local/share/pilo/bin` that the app
refreshes at launch), and the app's `bin` directory in the user PATH on
Windows.

To package locally, build and verify the React WebUI first. Then package the
desktop app and stage the WebUI, runtimes, and CLI before signing:

```bash
pnpm build:web
node scripts/verify-react-webui.mjs
nsh package --target macos --app-version "$VERSION" --out .nsh/release
app_resources=.nsh/release/Pilo.app/Contents/Resources # .nsh/release/Pilo elsewhere
cp -R dist "$app_resources/webui"
bash scripts/stage-pilo-cli.sh "$app_resources" "$(jq -r .id nsh.json)" "$VERSION"
```

The script runs `cargo build --release -p pilo-cli --bin pilo` with
`PILO_CLI_APP_ID`, copies the binary under the package's command name, ad hoc
signs it on macOS, and checks that `version` prints
`{"cli":"<version>","appId":"<app id>"}`. To try the CLI page against another
binary, start the app with `PILO_CLI_BINARY=/path/to/pilo`.

## Chat transcripts

`ChatTranscriptStore` (`state/chat-transcript-store.ts`) holds the transcript
of the open chat. Opening a chat starts nothing.

- With Pi running, it reads `chatTranscriptSnapshot` and applies the chat's
  later events, so a turn streams. A gap, a reconnect, Pi reattachment, or a
  newer Pi process takes a fresh snapshot.
- Without a snapshot, it shows the session file's settled history from
  `loadHistory`: no Pi, a stopped or failed process, or a snapshot that is
  truncated with no turn running or again after the turn settled. A truncated
  snapshot of a running turn shows nothing new until that turn has settled.
- A chat on settled history tries a snapshot again when Pi comes up and once
  when each turn starts, so a chat can go back to streaming.

Either read loads the session's last 80 messages and its message index, as
the WebUI's first read does, so a long session is never replayed whole. The
state has two parts:

- `conversation`: the loaded messages and the turn in progress.
- `historyPrefix`: every saved message before them, oldest first. One that
  is not loaded is a placeholder built from the index: `historyPlaceholder`
  is set, `text` is a preview, and the id is the one the message has once
  loaded. This array does not change while a turn streams.

`messages()` on the store joins the two for a list that wants one array. It
copies the prefix whenever either part changed, so reading it for each
streamed event costs about 0.14 ms in a 10,000-message session, against
0.006 ms for the event itself.

`loadRange(startIndex, endIndex)` loads the placeholders among those
messages of `messages()`, the range a list shows, as the WebUI's
`requestHistoryRange` does: 16 messages around the range, in pages of 48
read with `loadHistory`. The range last asked for stays loaded and is loaded
again after each read of the chat. The window store keeps at most 200 loaded
messages: beyond that, the least recently loaded outside the range go back
to placeholders.

The invariant a list can rely on: message `i` of the session is always at
index `i` of `messages()`. A message is loaded in the place of its
placeholder and goes back to a placeholder in the same place; nothing is
inserted or removed before the conversation's messages; and a read that
starts its window elsewhere still has the same message at each index.

A page is used only if it comes from the file the chat was read from, by its
fingerprint, as in the WebUI. Otherwise the chat is read again and the range
loaded from that read: once for each change of the file, however often a
range is asked for.

Known gap: while a turn runs, older messages stay previews and load by
themselves when the turn ends, unless the chat's older messages were already
loaded before the turn. A snapshot during a turn is of the file as the turn
found it, and the runtime answers a page of that file only while it still
holds its history. From `load_history` in the runtime's
`session_history/reader.rs` it does not in two cases, which were not run: a
chat opened with Pi already running and scrolled up for the first time
during a turn, and a chat read again (a gap in the event stream, switching
back to it) during its second or a later turn.

## Built-in themes

From the repository root, run `pnpm generate:themes` after editing
`theme/lody-theme.css`, `theme/claude-theme.css`, `theme/grove-theme.css`,
`theme/ocean-theme.css`, `theme/ember-theme.css`, or `theme/iris-theme.css`.
The checked-in `theme/theme.json` (Lody) and `theme/<family>-theme.json` files
are complete themes; use `pnpm generate:themes --check` to detect stale output.

- `cssVars` contains the tokens understood by nsh 0.6.0: colors, shared
  numbers/lengths and font families. Pass `{ cssVars }` to `setTheme`.
  Absolute `calc()`/ `max()` lengths are reduced at 16 points per rem.
  There is no generic `radius` in the source themes: use the named Pilo radius
  tokens, or leave the built-in nsh radius at its default.
- `styleVars` retains resolved source CSS values that `token()` cannot expose,
  including shadows, motion, shorthand values and layout-dependent math.
  Use the relevant theme/appearance's values with explicit component styles
  where supported; do not pass this map to the native token API.

## Icons

Run `pnpm generate:icons` to refresh the Canvas data from the icon names listed
in `app/shell/lucide-icon-names.json`. Add `--check` to detect stale output.
The generated `app/shell/lucide-icons.json` uses the original export names,
including aliases, without bundling React or Lucide.

Each icon has its original square viewbox `size` and ordered `paths`.
Scale the Canvas context from that viewbox, construct `new Path2D(d)` for each
path, fill entries marked `fill: true`, and stroke every path. Lucide defaults
to a 2-unit stroke and round caps/joins. The source data is covered by
`app/shell/Lucide-LICENSE`.

## Custom themes

The nsh settings only offer the built-in themes (Lody, Claude, Grove, Ocean,
Ember, Iris); they no longer create, edit or delete custom themes. A custom
theme already saved on the Host (for example from the Tauri app) still renders
as described below.

A custom theme is a token table shared by the desktop and the WebUI, checked by
`shared/theme-tokens.ts` before it is applied:

```json
{
	"theme": {
		"pilo-bubble-radius": "1.5rem",
		"font-mono": "'Fira Code', monospace"
	},
	"light": { "primary": "#c2512e" },
	"dark": { "primary": "hsl(225 7.1% 11%)" }
}
```

- `theme` applies to both appearances, `light` to light and to dark where
  `dark` does not set the token, `dark` to dark only. Only color tokens may be
  set per appearance, and a token set in `theme` may not appear in `light` or
  `dark`.
- Token names are the built-in theme's `cssVars` names without `--`
  (`createThemeTokenCatalog`); the kind of each comes from its built-in value.
  Values are strings: colors in hex, `rgb()`/`rgba()`, `hsl()`/`hsla()` or
  `transparent`, opaque only for the non-`pilo-` colors (`opaque-color`: the
  WebUI holds them as HSL channels used as `hsl(var(--x) / a)`, so they cannot
  carry their own alpha; `--pilo-*` colors are full colors and may); lengths in non-negative `px` or `rem`; plain numbers; font
  family lists (nsh uses the first family, the WebUI the whole list).
- `validateCustomThemeTokens` rejects the whole table and lists every problem
  if anything is wrong, so the current theme stays. Pass
  `{ cssVars: resolveCustomTheme(builtIn.cssVars, tokens) }` to `setTheme`;
  `app/tests/custom-theme.test.ts` checks nsh reads every accepted form
  exactly as `parseThemeColor`/`parseThemeLength` do.

## Saved fonts

`followSavedAppearance` (`app/shell/appearance.ts`) applies the saved page and code
fonts to `font-sans` and `font-mono`. Lody also uses the page font for
`font-display`; Claude and custom themes keep their own display font when set.
Desktop and WebUI ship no font files. Page and reading fonts default to the
system UI font, and code and terminal fonts default to system monospace.
The Host resolves legacy bundled font IDs to these defaults without changing
custom family names or font sizes.

- `codeFontSize` still sets `pilo-code-font-size`, and the composer still uses
  `readingFontSize`. The chat's texts follow `readingFontSize` and
  `readingFontFamily` through `ChatReadingFont` (`chat/chat-reading-font.ts`,
  provided by `AppShell`), as the WebUI's message column: replies, prompts,
  thinking and the work rows. `ChatMarkdown` replaces `TextView`'s fixed
  reading typography (15pt text, 27/20/17pt headings, 13pt code, 14pt
  tables) with the WebUI's, relative to that size.
- `uiFontSize` scales the `pilo-ui-text-*` theme tokens for the shell's base
  text, sidebar, session header, settings, and shared controls. At the default
  size (15), their existing sizes are unchanged. Keep the named class before
  the token class (e.g. `text-sm text-(length:--pilo-ui-text-sm)`) to retain its
  line-height. This scales text, not the whole layout or nsh's read-only OS
  `fontScale`. The font size dropdowns offer 14–20; existing preferences are
  preserved, with the interface scale limited to that range.

## Native images

nsh 0.6.1 returns Rust `Vec<u8>` as `Uint8Array`, but `Image.src` does
not take the array directly. Pass a `URL.createObjectURL(new Blob([bytes],
{ type: mimeType }))` URL and revoke it when no longer needed. A local
absolute path is not used: since `nsh.json` declares capabilities without
`fs.read`, nsh rejects it (`tests/image-transport.test.ts`).
