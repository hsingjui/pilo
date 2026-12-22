# Component Guidelines

> React component patterns used in this codebase.

---

## Component Style

- Function components only. No class components except the root error boundary
  in `web/main.tsx`.
- Named exports: `export function ChatCopyButton(...)`.
- Inline the props type for small components; declare a named `Props`/options
  type when it is reused or large.

```tsx
export function ChatCopyButton({ text }: { text: string }) {
	const [copied, setCopied] = useState(false);
	...
}
```

## `web/ui` Primitives

Follow the shadcn/ui shape:

- `cva(...)` for variants.
- `React.forwardRef` with a `displayName`.
- `asChild` support via `@radix-ui/react-slot` for polymorphic primitives.
- Classes merged with `cn()` from `@/lib/utils`.

```tsx
const buttonVariants = cva("inline-flex ...", {
	variants: {
		variant: { default: "...", ghost: "...", outline: "..." },
		size: { default: "h-9 px-4 py-2", sm: "h-8 ...", icon: "h-9 w-9" },
	},
	defaultVariants: { variant: "default", size: "default" },
});
```

Feature code composes primitives with `variant`/`size` props instead of
re-styling them.

- Shared `Button`, `Input`, `Textarea`, `SelectTrigger` and dialog close controls
  use `focus-visible:ring-1 focus-visible:ring-ring/60`: a thin, subdued theme
  ring while preserving keyboard focus visibility on desktop and WebUI. Do not
  replace it with unconditional `focus:ring-*` on non-text controls.
- `ProjectEditorMenu` is a split control: its fieldset draws the same ring via
  `has-[:focus-visible]` around the editor icon and arrow together, not the
  neighboring Git button. Keep both buttons separately keyboard-accessible;
  suppress their individual rings and use `focus-visible:bg-hover` to identify
  which action is focused. Preserve touch hit sizes and the existing menu
  close/focus-restoration behavior.

## Composition & Layout

- Feature components own their layout and state; primitives stay dumb.
- Long/multi-part UI is split into focused files co-located in the feature folder
  (e.g. `chat-composer.tsx`, `chat-composer-frame.tsx`, `chat-composer-actions.tsx`).
- Heavy features use `React.lazy` + `Suspense`: `ChatPage` and `TerminalDock`
  in `src/App.tsx`, `ProjectViewer` and native-only `GitWorkspace` in the shared
  workspace panel. The right sidebar has been removed.
- Left navigation uses `AppSidebar` + `useSidebarLayout`, shared by desktop and
  wide WebUI; narrow WebUI retains its separate mobile drawer. Keep direct pixel
  width control (292px default, 240–480px bounds), no transition during dragging,
  and the 200ms width/opacity transition for collapse/expand with reduced-motion
  support. At a raw drag width <=232px, stop dragging and collapse to zero; the
  8px hysteresis lets users drag outward from the minimum without accidental
  collapse. Arrow keys resize by 16px; Left at the minimum collapses. Retain the
  tall edge handle, keyboard semantics, hidden/inert collapsed content and the
  existing `pilo.sidebarWidth` storage key. Do not replace this with the Git
  split-pane implementation: library snapping and delayed layout callbacks do
  not preserve this interaction. Git reuses the already-installed
  `react-resizable-panels`; it does not require migrating the app shell.
  When verification is authorized, check continuous dragging, drag-triggered
  collapse animation, button/shortcut expand, long-handle feedback and keyboard
  resizing in Windows and wide WebUI; type/lint checks are not animation proof.
  macOS header actions share a 23px center with native traffic lights across UI
  font sizes 12–18. Keep them outside the sidebar body/footer clipping layer:
  a correct `calc()` offset still clips buttons and focus rings when the card
  itself has `overflow-hidden`. Retain rounded bottom clipping and the original
  body inset. `tests/browser/sidebar-header-alignment.html` checks both built-in
  themes, all allowed font sizes, top-edge hit targets, focus and collapse/expand;
  run its `?web=1` mode too, including a narrow viewport. The macOS mock verifies
  CSS geometry, not native traffic-light positioning in the Tauri WebView.
- Startup loading boundaries apply to desktop and WebUI: `ChatMarkdown` starts
  its shared runtime import on the first rendered message, not at module scope;
  importing/prewarming `ChatPage` must not fetch the Markdown engine for an empty
  draft. Both sidebar and mobile command palettes use `lazy` + `Suspense` only
  when opened. `ComposerRunConfig` also lazy-loads `ChatModelPicker` only when
  its desktop submenu or touch sheet mounts. Keep the trigger eager; compact
  pickers focus their search input on mount after loading, while touch sheets
  must not automatically summon the soft keyboard. Desktop debug API imports
  belong inside `import.meta.env.DEV`; load desktop logging and `App` in parallel
  but finish logging setup before rendering. WebUI service-worker registration
  waits for `document.readyState === "complete"` or a one-shot window `load`
  event, removed on cleanup, so precaching does not contend with initial assets.
- Chat and project-file highlighting share `getCodeHighlighter(language)` from
  `web/lib/code-highlighter.ts`, using one JS regex engine and CSS-variable theme.
  Load only the requested grammar (plus its bundled dependencies); do not load
  the full supported-language list on the first code block. Cache concurrent
  requests per language and evict failed loads so later requests can retry.
- In the WebUI, keep Markdown import placeholders inside `MarkdownText`, not
  around the conversation list. `ShikiCodeBlock` renders highlighted HTML only
  for the current code, language and theme; show the current plain text while
  the matching highlight is pending so the visible text agrees with Copy.
- Markdown inline code in the shared `MARKDOWN_COMPONENTS.inlineCode` renderer
  copies its rendered text on click or keyboard activation, with localized
  success/failure toasts. Preserve the original inline code bounds, padding,
  typography and line height; only subtly change its existing background on
  hover. No tooltip, added button surface or minimum control height (including
  touch), and keep keyboard focus inset within the original bounds. Keep the
  native inline `code` element: a button wrapper is an atomic inline box that
  changes wrapping. Add `role="button"`, `tabIndex={0}`, Enter/Space activation
  (prevent Space scrolling and ignore key repeats), and a localized
  hidden copy hint referenced by `aria-describedby`; do not replace the code
  text's accessible name with a generic copy label. Preserve text selection and
  do not copy after selecting text inside the code. `MarkdownLinkLabelContext` keeps external/file link
  labels non-interactive so links retain their own action. Code remains ordinary
  text for search projection and DOM highlighting, without custom markers or
  boundaries. Fenced blocks retain Streamdown's existing copy control. This
  applies to desktop and WebUI, including previews.
- File-opening links in tool activity rows are limited to built-in `read`,
  `write` and `edit`. Other tools (commands and MCP tools), unsupported paths and
  WebUI non-image files retain the original full-row disclosure button and preview tooltip.
  Preserve the original icon/name/preview layout; do not impose a fixed 50%
  name width or split every tool row to support a file-opening feature.
- Only rows with an openable `read`/`write`/`edit` path use a relative wrapper
  with an absolute full-row disclosure button and a file button above it.
  Share the original row content between both variants. Keep buttons separate
  (never nested), keyboard activation and visible focus rings. Blank space
  expands details; file clicks only open the viewer. When verification is
  authorized, cover long commands/MCP names, read/write/edit file clicks,
  unsupported paths and status icons on desktop and 320px WebUI.
- `useChatFileOpener(openFile, canOpenFile)` publishes the desktop workspace
  capability. `useChatFileOpen()` first resolves supported project images through
  the conversation's `ChatProjectImageScope` (`projectPath`, `projectId`,
  `sessionKey`, optional `readImage` transport), then falls back to that desktop
  capability. PNG/JPEG/GIF/WebP open in the existing `ChatImageLightbox`, never
  `readProjectTextFile`. Tool paths are literal filenames: encode before using
  the Markdown source resolver so `%20` in a filename is not decoded as a space.
  Project absolute paths become contained relative paths; WebUI uses its existing
  image-only HTTP reader, retaining traversal/symlink checks and the 10 MiB cap.
  Desktop retains its existing absolute-file read capability for outside-project
  images, using the same bounded Blob URL loader and lightbox. Text files still
  open workspace tabs; WebUI registers no generic file opener or new endpoint.
  When verification is authorized, cover relative/absolute images, Windows paths,
  literal percent names, outside-project WebUI refusal, stale/invalid images,
  project switches and independent file/disclosure clicks at desktop/320px widths.
- If a successful `read` result contains exactly one embedded image, its file
  button opens that image directly instead of rereading the path. Each embedded
  image in tool details also opens directly in the shared lightbox. Cover an
  outside-project or deleted screenshot on desktop and WebUI: opening the image
  must not issue a file read. The existing path fallback applies when there is
  no single matching result image. For supported inline PNG/JPEG/GIF/WebP,
  the lightbox saves the embedded bytes directly and uses their actual format
  for the download extension; it does not offer to open them as an original.

## Large Content

- Shared `ThinkingActivityView` initially reveals at most 8,000 UTF-16 code units
  (plus one to keep surrogate pairs intact), even while streaming and regardless
  of the long-message folding preference. Reveal another 8,000 only through
  the localized Show more button; never automatically mount a runaway thinking
  body on open/reconnect. Keep the disclosure summary and hover tooltip bounded
  too; a scrollable tooltip is not a size bound. Anchor reveals to the thinking
  root, not the moving bottom button, so newly revealed text is not skipped.
  Preserve the full source in state/JSONL and use the shared desktop/WebUI view
  with the standard touch-sized button.
- `createStreamingMarkdownBlockParser` appends newly stable blocks one at a time.
  Never spread an unbounded block array into `push(...)`: a million-character
  thinking history can contain over 170,000 paragraphs and exceed JavaScript
  call-argument limits without any recursive code. Array-literal spreads retain
  the existing block order without passing function arguments. When verification
  is authorized, cover the supplied large-thinking history, initial open, hover,
  repeated reveal, streaming/completion, Unicode boundaries and reading position
  in desktop and narrow WebUI, plus unchanged ordinary Markdown parsing.

- Command palette recency sorting is memoized O(n log n), not repeated insertion.
  Content search runs projects serially and skips superseded queued queries;
  an already-started project scan still finishes. The server allows at most two
  concurrent content scans per connection server, separate from its 64-request
  overall limit. This is admission control, not cancellation of blocking scans.
- Mobile project sessions initially reveal 50 rows, then append batches of 50
  when a sentinel comes within 240px of the drawer scroll viewport's bottom.
  Keep earlier rows mounted, reveal through the selected session's batch, and
  disconnect observers on cleanup. This limits rendering, not fetched data.
  Keep selection/deletion available with 44px touch targets and announce the
  visible/total count. Recent sessions retain their existing 50-row limit;
  desktop/wide WebUI navigation is unchanged.
- Project previews share `SessionHeader` tabs via `ProjectWorkspaceContext`,
  keyed by project rather than conversation. `ProjectWorkspacePanel` preserves
  hidden chat geometry with `visibility` + `inert`; do not unmount or use
  `display: none` for chat. See [File Links & Workspace Tabs](./html-report-links.md).
  Desktop project preview caches highlighting per open tab, including plain-text
  fallback. `highlightProjectFile` skips Shiki above 200,000 code units, 2,000
  lines or 2,000 characters on a line; avoid repeated synchronous tokenization
  when switching tabs. Close drops the tab's cached HTML.
- Git diff parsing is memoized and renders at most 1,000 lines per page; changing
  diff resets the displayed page. Paging limits DOM work, not fetched diff size.
  Files/Git remain desktop-only; do not add generic WebUI filesystem endpoints
  to duplicate these views.

## Styling

The visual system - token meanings, the closed type ramp, radius and shadow
rules, and the named design rules - is documented in
[`docs/DESIGN.md`](../../../docs/DESIGN.md). Read it before changing colors,
spacing, type sizes, or control heights.

- Tailwind utility classes only; design tokens via CSS variables
  (`bg-background`, `text-muted-foreground`, `ring-ring`, …). No hardcoded colors.
- Use `size-4` (not `h-4 w-4`) for square icons.
- Icons come from `lucide-react`; pass them as children to primitives.

## Theme Families

- Lody and Claude are built-in token configurations, not privileged component
  branches. `web/styles/lody-theme.css` owns the defaults, and
  `web/styles/claude-theme.css` only overrides token values. Custom CSS overrides
  that same contract. `theme-components.css` is the family-independent native
  renderer; `web/index.css` maps runtime aliases into Tailwind. Do not add
  `claude:` variants, family-conditioned component rules or a template-loading
  path to implement built-in effects. Every new built-in difference must have
  the same customization point available to Custom. See `docs/THEMES.md`.
- Shared native rules belong in the components layer so explicit caller utilities
  still win (e.g. the composer's transparent, borderless textarea). Remove
  conflicting hardcoded utility defaults when moving a property into the token
  renderer. Keep `cn()` overrides working. Shadow utilities reference runtime
  aliases (`--pilo-field-shadow`, `--pilo-button-primary-shadow`, etc.) so focus
  rings are not replaced by a plain `box-shadow` override. Composer hover/focus
  changes its elevation alias, not Tailwind's shadow stack directly.
- Shared sidebar/composer geometry, menu density, selection, floating surfaces,
  field states and touch heights all read public `--pilo-*` tokens. Both presets
  configure these same fields. Claude's edge-attached sidebar and Lody's floating
  sidebar are values of margin/width/height/border/radius/padding/shadow, not
  boolean layout modes. Preserve the compact single-surface composer, mobile
  safe areas, existing touch targets and reduced-motion behavior.
- Shared control geometry uses `--pilo-*` desktop tokens and independent
  `--pilo-mobile-*` defaults, selected through `--pilo-ui-*` aliases in
  `theme-responsive.css`. Mobile means WebUI <=1023px or a no-hover coarse
  pointer; define aliases on the root so portals follow the same selection.
  Never remap public desktop tokens in a media query: unlayered custom CSS
  would beat that remapping and couple the two devices again. Wire both direct
  CSS and Tailwind consumers through the runtime aliases; include the boot
  composer. General mobile controls keep a 44px floor, except the compact chat
  activity disclosures described below. The compact composer keeps its existing
  40px controls and 44px attachment hit area. The primary send/stop button is
  the exception: on coarse pointers it keeps a 32px visible circle inside a 44px
  wrapper hit area, so narrow WebUI's toolbar `button` min-size rule must exempt
  `[data-chat-composer-send]` instead of inflating it against the composer edge.
  Caller utilities
  still override component defaults. Mobile-only sheet/segment/drawer roles
  retain their existing token prefixes rather than another mobile alias layer.
- Session row density is device-specific: `--pilo-sidebar-session-*` configures
  desktop/wide WebUI, while `--pilo-mobile-session-*` keeps independent mobile
  defaults. Height tokens are minimums; preserve the mobile `44px` floor and
  delete-confirmation targets. Keep two-line project-context rows and virtual
  row padding on the same token contract; measure the real virtual row rather
  than hardcoding a numeric gap. See `docs/THEMES.md` for the supported tokens.
- Theme-dependent `@theme inline` utilities must reference runtime aliases:
  `--radius-md: var(--pilo-ui-radius-md)` rather than trying to override the inlined
  `--radius-md` in a family scope. Claude's 8/12/16px md/lg/xl scale, 12px bubble
  and 16px composer remain preset values. Tooltip colors and elevation are
  independent roles; include project/session `TooltipContent` when adapting them.
- Keep small floating surfaces, context details, bottom sheets and menus on their
  separate radius roles. Menu/sheet/segment item curves derive from their public
  outer-radius and padding tokens; rendering must use that same padding in both
  normal and scope-editing states. Subtract real border widths, not shadow rings.
  Expose shared geometry through `--pilo-*` tokens instead of family selectors;
  see the radius recipes in `docs/THEMES.md`.
- Review a whole composite surface, not only its parent/list nesting. Touch
  run-config search (normal and scope-editing), scope tabs, refresh, model rows
  and reasoning/scope-editing action buttons share `--pilo-sheet-item-radius`;
  the tab strip adds its 2px inset to that inner curve. Do not leave unrelated
  `xl`/`lg` tiers on these sibling controls after adapting the model rows. Compact
  desktop stays separate.
- The shared composer's model refresh must not focus search or close the model
  submenu/sheet. Keep `runConfigTriggerLoading` for startup/history placeholders
  separate from `modelLoading`, which gates model-list refresh on desktop and
  WebUI. During a catalog load, keep the refresh button focusable using
  `aria-disabled` plus a click guard, not native `disabled` or pointer-event
  suppression. Preserve the current view, query and membership draft; touch
  refresh must not summon the soft keyboard. When the composer becomes enabled
  again, `useChatComposerInput` must skip automatic textarea focus if the active
  element is inside a menu or dialog. New-chat Scope/catalog refresh can toggle
  the composer's `disabled` state; its completion must not steal overlay focus
  and trigger Radix focus-outside dismissal. Keep explicit focus shortcuts and
  ordinary mount/reconnect autofocus unchanged outside overlays.
- `theme-presets.css` is loaded before the inline boot script and imported by
  `index.css` for other shared entry points. Boot styles read the same public
  geometry/palette tokens; never add a second Claude snapshot. Keep its asset
  in VitePWA's CSS precache pattern. Declare
  `@layer theme, base, components, utilities` before injecting cached custom CSS
  so that user CSS cannot accidentally establish the wrong layer order.
  Boot geometry must also match the mounted layout: read cached `uiFontSize`
  with the same 15 default, positive-size check (no min/max) and `/ 14` scale as PreferencesProvider;
  mobile WebUI stays at 100%, including before `index.css` loads. Its composer
  toolbar mirrors the shared action-group breakpoint and send/stop geometry:
  coarse pointers use a `2rem` visible circle centered in a `2.75rem` slot, not a
  circle enlarged to the mobile control-size token. Keep the send-mode slot and
  attachment gutter aligned with the mounted toolbar; the WebUI dock reads the
  same keyboard-dependent bottom-padding override. Use sidebar row
  height/padding/gap tokens, not pixel snapshots. The landing project picker now
  belongs inside the centered welcome hero, never the composer dock. Match its
  single-row control height and spacing in the boot hero;
  `pilo.boot.hasProjects` is only a last-observed visibility hint written by
  `ChatEmptyHero` when it receives draft projects. Empty persisted sessions must
  not overwrite that hint. Always retain the original welcome heading, including
  when the project picker is visible.
  Hero logo/gap use rem; heading size follows the conversation column's 40rem
  container breakpoint, not viewport width. Wide WebUI retains its sidebar;
  <=1023px hides it.
  `BootShellRemover` belongs to the ready screen, not the unconditional root
  bootstrap: desktop waits for `projectsReady && connectionsReady`; WebUI waits
  for the first bootstrap attempt to settle, while offline/auth/pairing/error
  screens must still be revealed. Wait for `document.fonts.ready` before the
  removal frame. A first React commit can have no projects yet; revealing it
  changes the hero geometry again when the project picker arrives. Verify the
  last boot frame against the first uncovered frame and
  later frames through the desktop WebDriver, not just steady-state rectangles.
- `--pilo-conversation-max-width` is the shared desktop/session/WebUI measure;
  omitting it uses device defaults, and narrow WebUI stays full-width.
  Android `theme-color` follows computed `--background` after family/mode/CSS
  changes, not a hardcoded family palette.
- Narrow WebUI (<=1023px) keeps equal composer side margins and aligned message
  edges: omit composer gutter compensation **and** remove the message-only gutter
  with `scrollbar-gutter: auto`, `scrollbar-width: none` and a WebKit scrollbar
  fallback. Keep native scrolling; desktop/wide WebUI retains its stable gutter
  and measured composer compensation. Changing only the composer breaks message
  alignment. Verify `/tests/browser/chat-column-alignment.html` with short and
  overflowing messages, including 1023/1024px. Assert computed gutter policy as
  well as rectangles: overlay-scrollbar systems can conceal an incorrect policy.
- Mermaid SVG colors are snapshots, not live CSS references. In the shared
  `ChatMarkdownBody`, reread tokens in a passive effect after `ThemeProvider`'s
  layout effects for mode, family and custom-CSS changes. Update the memoized
  diagram plugin identity as well as `mermaid.config`: Streamdown 2.6's memo
  comparison ignores the latter, while its Mermaid renderer observes plugin
  identity. Preserve the shared runtime loader and existing Markdown/component
  state; do not remount the whole message to refresh diagrams. When verification
  is authorized, check an existing diagram after Lody/Claude switches, custom-CSS
  updates and system-mode changes on desktop and wide/mobile WebUI.

- On normal mobile workspace refresh, show only the connecting indicator
  until the Host `hello` arrives. If the connection fails or the initial
  `HELLO_TIMEOUT_MS` expires, show recovery actions instead of a stuck spinner
  (Retry is not offered for an incompatible Host).

## Shared Chat Interaction Contracts

- The nsh WebUI chat list's resize correction only runs while following the
  end. `onScrollDragStart` does not fire for wheel or trackpad input: listen
  for an upward `wheel` on the rendered list before resize delivery, rather
  than inferring intent from a `scroll` event whose content extent may already
  have changed. When browser verification is authorized, scroll up during
  streamed growth, then return to the end and check following resumes.
- `observeWebChatEnd` listens on the host document, not nsh's app iframe.
  Snapshot follow intent when the document goes hidden, not its scroll offset.
  Ignore scroll, resize and gesture callbacks until the first foreground frame.
  Re-read the list there and pin briefly only if following was requested: queued
  scroll adjustments may land after that frame. A touch clears the pin only
  when it becomes a vertical scroll or drag, not on a tap. A user reading
  history or a paused disclosure must not jump. Native `touchend`/`touchcancel`
  ends the gesture even without an nsh drag-end; a host drag notification
  without an active native touch must not change follow intent. At keyboard
  open, the measured bottom (including the pre-shrink bottom) takes precedence
  over stale swipe direction, but not an active gesture.
  On a phone, verify sending, backgrounding until the reply ends, returning,
  and opening the keyboard immediately after a swipe to the bottom. Repeat
  while reading above the bottom and check that neither action jumps to the end.
- `useChatStickyScroll` keeps per-element resize heights in a ref-backed
  `WeakMap` across observer rebinds. Starting/ending an assistant message must
  not reset the viewport/content baseline: a turn-end error can grow the DOM
  in the same commit that changes `activeAssistantMessageId` to null. Only a
  new element skips its first measurement. Preserve reading ownership; resize
  correction clamps only while following. Observe the active assistant row's
  real content box as well as the outer content and viewport; the message row
  itself is `display: contents`. Virtua updates an ancestor height during its
  row-resize delivery, so observing only that ancestor defers following until
  another frame and visibly displaces the processing status. When verification
  is authorized, sample the status position after resize delivery, not just
  monotonic `scrollTop`, and cover a final multiline error in a plain short chat
  on desktop and WebUI. Resize delivery alone is insufficient: nested markdown
  commits and progressive work reveals can grow a previously delivered ancestor,
  whose next notification is deferred by the browser's resize-depth limit.
  In the same hook, observe content `childList`/`characterData` mutations with
  `subtree: true` and run the same ownership-gated DOM clamp in mutation delivery,
  not a later rAF. Do not observe attributes (virtualizer/style feedback), add a
  second Virtua scroll writer, or pull reading ownership back to bottom. Both
  observers must disconnect on rebind/cleanup. Run
  `/tests/browser/chat-scroll-following.html`: require `data-test-status="passed"`
  for post-rAF task samples during thinking/text bursts, parallel tool insertion,
  partial output, completion, reading and turn-end errors in plain/virtualized
  wide/narrow layouts. Settled-only assertions miss the one-frame regression.
- Keep the live assistant status in normal document flow after the full reply,
  both while following and reading. Do not pin it with `position: sticky` or
  add sticky-inset spacers: when tool details expand or streamed output grows
  past the viewport, a bottom-sticky status floats over that content. Existing
  scroll following owns keeping the latest output visible; status positioning
  must not compensate for fractional scroll rounding by overlapping the reply.
  Run `/tests/browser/chat-streaming-status.html` and require
  `document.body.dataset.testStatus === "passed"`. It checks expanded/collapsed
  and growing tool details, following/reading, plain/virtualized rendering and
  desktop/narrow widths. Before measuring short/growing Markdown replies, wait
  with a bounded deadline for the expected rendered paragraphs, then settle
  layout. A fixed rAF count is not a Markdown-ready signal: the first runtime
  import can suspend, leaving the previous tool layout visible. Keep the geometry
  assertions independent of readiness so overlapping/pinned status still fails.
  Browser layout assertions do not replace real Windows WebView verification of
  automatic scrolling.
- User-bubble and composer outer right edges share `ConversationColumn` geometry.
  The composer sits outside `.chat-scrollbar`, so desktop, WebUI and the loading
  fallback use `useScrollbarGutterWidth` to compensate its actual gutter (zero
  for overlay scrollbars). Rebind after every commit: conditional mounting and
  keyed session switches replace `ref.current` without changing the ref object;
  `[enabled, ref]` alone misses these changes. Disconnect the previous observer
  and cancel pending measurements on cleanup. When verification is authorized,
  compare the edges before/after draft/session switches with both overlay and
  space-consuming scrollbars; an overlay-only check hides missing compensation.
- `ChatConversationViewport` uses `contain: size layout style`, leaving painting
  and clipping to its native overflow scroller rather than adding paint
  containment with `strict`. Keep this shared across plain and virtualized
  conversations. When verification is authorized, check partially covered user
  bubbles and work-duration disclosures on a real Android WebView near the
  composer edge; desktop Chrome's mobile emulation is not equivalent. The Via
  disappearing-content report still needs real-device confirmation.
- Keep the composer's original single-row toolbar, model label truncation,
  visible reasoning level and context percentage across theme families. Preserve
  WebUI's narrow-screen rules in `web/index.css`, including its compact attachment
  gutter and enlarged touch hit areas. Theme changes must not add wrapping or
  hide metadata through container queries.
- A local WebUI enqueue emits the same session-scoped `lastSubmission` as a
  direct send, once before any retries. This restores following when the queue
  panel changes the viewport. Remote queue updates alone must not resume a
  user who is reading history.
- The delivery-mode picker stays icon-based and visible while idle or running.
  Send and stop share one primary button: show stop only while running with no
  draft text or attachments; otherwise show send. Do not add a separate stop
  button as part of theme adaptation.
- `summarizeAssistantActivity` counts only completed, non-error tools. Both the
  outer work disclosure and inner activity group retain a failure count; collapsed
  work retains the first error summary. Failed groups do not auto-collapse when
  following text arrives, and failed tool output defaults open. Preserve manual
  disclosure state and search expansion behavior.
- Key tool detail expansion by message ID and tool call ID, not execution status
  or the surrounding activity group. Following text must not auto-collapse a
  group with open tool details. When completed work remounts, keep an open tool
  in the initial reveal window; a saved disclosure choice takes precedence over
  the default for that view.
- Chat activity disclosures intentionally stay compact on desktop and WebUI,
  including coarse-pointer devices: `ToolCallActivityView` uses `min-h-6` (24px)
  and `AssistantActivityView` uses `min-h-7` (28px). This is a deliberate
  exception to the general 44px mobile floor to keep tool-heavy transcripts
  dense; do not restore `pointer-coarse:min-h-11` as an accessibility fix.
  Preserve keyboard activation, focus-visible rings and `aria-expanded`.
- In WebUI, `CompactActivityScroll` forwards nested opens to pause end following,
  but does not forward nested closes or their completion to the outer scroll
  controller. Panel shrinkage inside a capped scroller is not outer row shrinkage.
  When verifying in a browser, toggle a long nested detail and confirm outer
  `scrollTop` stays fixed throughout when the inner viewport height is unchanged.
- `ChatImageViewport` anchors Ctrl-wheel zoom to the cursor and touch pinch to
  the gesture midpoint. Ordinary wheel pans only a zoomed image; double-click
  toggles zoom/reset. Pointer capture retargets click/double-click events to the
  viewport: check the recorded gesture origin/movement, not `event.target`, to
  distinguish image gestures from background dismissal.

## Accessibility

- Interactive icon-only controls need `aria-label`.
- Prefer Radix primitives (Dialog, Tooltip, Select, …) for focus and keyboard
  behavior rather than hand-rolled widgets.
- `oxlint` runs the `jsx-a11y` plugin — accessibility warnings are lint failures.

## Header Actions & Menus

- New-chat navigation reuses the current unstarted draft when the target project
  and normal/temporary mode match. Guard in desktop `useAppChatNavigation` and
  WebUI `useRemoteChatDraftActions` before resetting identity, configuration,
  text, images or runtime state. WebUI still closes mobile navigation on reuse.
  Existing/started sessions (including optimistic first-message startup), stale
  selected paths, project changes and mode changes must still create a new draft.
- `SessionHeader` (`web/components/chat/chat-session-header.tsx`) owns the right-side
action group (terminal / temporary chat / panel / session menu). New per-session
actions go there and appear only for persisted sessions (`session && !session.temporary`).
- Session actions that need chat data flow as optional callbacks from `App.tsx`
  through `ChatPage` props (`onRenameSession`, `onOpenInNewWindow`, …). When an
  action targets the focused viewport (e.g. scrolling to a search hit), pass a
  stable callback such as `onNavigate(messageIndex)` instead of a ref — reading
  `ref.current` inside an effect would otherwise fail the `exhaustive-deps` lint.
- Header components expose optional callbacks; they never wire runtime/Pi calls
  themselves. The parent supplies the handlers.
- A newly started desktop chat keeps `ChatSession.id` as its draft controller
  identity, even after Pi identifies the persisted session. Do not replace that
  ID or attach the indexed path just to refresh the menu: runtime/history hooks
  depend on those stable inputs. On desktop, carry `PiAgentState.sessionId` /
  `sessionFile` into the header's `ChatSessionRuntimeState.sessionId` /
  `sessionPath`. Menu display and copy use non-empty live fields, falling back
  to `ChatSession` metadata via `||`; an empty path shows the unavailable label
  and disables copying. WebUI already supplies the Pi identity through
  `headerSession` (identified draft or indexed session); do not duplicate it in
  `chatState`, which can still belong to the previous session during switching.
  Desktop `refreshSessionState(agentState?: PiAgentState)` must publish
  `sessionId` / `sessionFile` / `sessionName` before awaiting session stats;
  delayed or failed stats must not hide a known identity. Pass the already-read
  agent state at turn startup and runtime reattachment, rather than waiting for
  auto-title generation or turn completion. `applyHistoryMetadata` must preserve
  the previous runtime `sessionId` / `sessionPath`: history can finish after
  reattachment and otherwise erase the live identity, exposing the draft ID
  again while the indexed path remains visible.
  `useRestoreActiveChatRuntimes` restores missing controllers only: check the
  latest opened-chat state inside its functional updater and skip an existing
  `controllerId`, including controllers opened while the restore request was
  pending. Never overwrite their bootstrap inputs with a runtime/index snapshot.
  `useChatSessionState` resets live metadata only when the controller ID or
  project ID changes, not when the same session gains a path or initial config
  changes. Clearing it mid-turn exposes the draft ID and loses the title until
  turn completion; stats-only refreshes cannot restore those fields.
  Check displayed and copied values during the first reply (before it ends),
  after restoring an active draft runtime, and after history arrives on desktop.
  Also check both clients after the first message and immediately after
  switching WebUI sessions before history/RPC completes.
- Rename and open-in-new-window remain gated by `ChatSession.sessionPath` plus
  their callbacks, not the live runtime path. Their desktop handlers use the
  opened entry's identity/path; identifying a draft updates `piSessionId` but
  does not attach `entry.session.sessionPath`. A new desktop chat can therefore
  allow copying its live path while rename/open remain hidden. Do not make
  these gates match the copy gate without updating the handlers' data flow.

## Desktop Windows and Updates

The React WebUI does not create native session windows or call the desktop
updater. Current desktop window behavior lives in the [nsh app shell](../desktop/app-shell.md).
Desktop update UI uses `nsh/updater` in `desktop/settings/about-pane.tsx`; the
release feed is not set up. Keep the WebUI PWA update and explicit refresh flow
independent (`web/remote/use-remote-pwa.ts`).

Historical Tauri window, in-conversation find, and updater contracts are in
`git show 612a477:.trellis/spec/frontend/component-guidelines.md`.

## Copy

- User-facing strings are Simplified Chinese (`"复制"`, `"重试"`, …), matching the
  existing UI. Keep code identifiers and comments in English.

## File and Session Path References

- `SessionMentionProvider` derives the catalog from the existing project/session
  index. `SessionMentionScope` filters by exact `connection.id`, not transport
  type; same-connection cross-project references are allowed. The lazy-loading
  `ChatPageLoadingFallback` also needs the session connection scope so its enabled
  composer and first-message preview resolve the same references as `ChatPage`.
- `readChatMentionParts(value, sessions)` in `shared/chat/chat-mentions.ts`
  projects completed file/session references and text in source order, with
  UTF-16 offsets, for sent/history rendering, search and upload cleanup.
- The composer uses `readChatMentionDraft` to collect completed references into
  a deduplicated shelf **above** the native textarea, separate from the body.
  Recover both older trailing reference blocks and inline drafts. Preserve
  non-reference body text, blank lines and incomplete queries; omit lines that
  contain only references. New edits serialize through `writeChatMentionDraft`
  as body text followed by plain-text reference lines. Pi JSONL, queues, drafts
  and recovery never store HTML, chip labels or editor IDs.
- Completed files use quoted relative paths, e.g. `@"src/index.ts"`, including
  paths without spaces. Uploads use the environment's server-returned absolute
  `.../attachments/<canonical-16-byte-base64url-id>/<name>` path, including Windows
  and UNC paths. Reuse `fileMentionPath` validation. Resolve known sessions against
  the exact connection scope first; unknown/deleted absolute sessions, incomplete
  quotes, unquoted file queries, tilde paths and unrelated absolute files stay text.
- Keep the shared desktop/WebUI composer body as a native `Textarea`, not a
  `contentEditable` editor. File/session selections remove only the active query,
  add to the shelf and restore the body caret at the query position. Slash commands
  still insert into the body. Never prepend references to the textarea's value or
  mix the shelf and textarea into the same wrapping row. `submissionText` and
  input-history validation use the full source; suggestions and caret offsets
  use only the projected body. Restore full drafts via `onHistoryValue`.
  Hide the default body placeholder while any image attachment or file/session
  reference is present; restore it once the shelf is empty. Keep the textarea's
  accessible name independent of placeholder visibility.
- WebUI session switching must hide `ChatTodoCapsule`, `ChatPendingQueue` and
  `ChatInterruptedTurnNotice` until `chat.historyReady` belongs to the selected
  history load key. A React `key` alone does not isolate the shared conversation
  store. `useRemoteChatHistory` exposes a prefix only for that ready key, including
  an empty prefix when navigating to a draft. Bind extension notifications,
  deduplication and dismissal timer IDs to the originating `event.sessionKey`;
  expose only the active session's notifications. Commit the transport's active
  session ref and extension handler together in a layout effect so late events
  from the previous session cannot be routed into the newly visible session.
  Keep global connection notices and toasts independent of this history gate.
  When verification is authorized, delay history/RPC loads and cover A → B,
  A → B → C, A → draft, failed loads, identical notification IDs/messages across
  sessions, and old-session events arriving during the switch on narrow/wide WebUI.
  On coarse pointers, keep each `PiExtensionNotifications` dismiss button's
  44px hit area inside its own row, even for consecutive single-line notices.
  Regression page: `tests/browser/remote-session-isolation.html` mounts the real
  `RemoteApp` with deferred Host/Pi fixtures and restores browser state on exit.
- Keep `ChatComposer.submitBlocked` separate from `disabled`: it blocks the
  send/stop controls and both primary/queue keyboard submission paths, not native
  textarea editing or focus. WebUI passes `chat.sending` to this prop instead of disabling
  the whole composer for the lifetime of the network request. Its per-session
  submission phase stays `preparing` (editing locked) until command handling or
  draft consumption completes; after `clearComposer`, switch to `sending`
  (editing allowed) before awaiting runtime startup or prompt/queue RPCs. Keep
  the synchronous per-session duplicate-send guard, command-resolution lock,
  queue-edit lock and shared `sendingNow` lock. Desktop callers default to
  `submitBlocked={false}`; do not change their existing sending rules.
  Recover failed sends through the existing recovery merge, preserving the
  latest text and deduplicating images
  by ID instead of overwriting the next draft. Key recovery by runtime session
  identity, not `routeUiKey`, which changes when startup identifies a new draft.
  When verification is authorized, delay startup/prompt RPCs, edit the next draft
  while pending, reject duplicate sends, and check success/failure, first-send
  identification, session switching, slash commands and mobile soft-keyboard
  focus. No reply completion is required to resume editing.
- Reuse `FileMentionBadge` / `SessionMentionBadge` for path popovers and previews.
  When a file opener is registered (`useChatFileOpener`), file badges use
  `useChatFileOpen` when its `canOpenFile(path)` allows activation: text/code opens the existing project
  workspace tab, repeated clicks reuse it, and images retain the shared lightbox.
  `canPreviewFileMention` also gates activation by the existing text-preview and
  image-MIME classifiers (HTML/HTM is inert source here, not a system launch).
  The registered opener's path predicate alone is not a type capability check:
  PDFs, ZIPs, other binaries and unknown types retain their path popovers even if
  that predicate returns true. Keep the content/UTF-8/size checks on actual reads.
  Keep full paths in `Hint` and give the button an opening-action accessible name.
  WebUI file badges do not activate the file opener; retain the path popover there,
  for unavailable files, and for session badges. This applies to both compact
  composer chips and non-compact sent/history badges; do not add WebUI file APIs.
  Each shelf reference has a separate, named remove button; do not nest interactive
  controls. Reference removal preserves body text and focuses the textarea.
  Body-start Backspace and cancelable mobile `beforeinput` remove the last visible
  attachment in mixed insertion order, including image-only drafts. Use the same
  ordered items as rendering, not a separate last-reference/last-image lookup.
  Images go through `updateImages`; references go through `changeDraft` so upload
  cleanup still runs. Preserve the body and all other attachments. Do not remove
  attachments with a text selection, a nonzero caret, while disabled/sending or
  composing, or with Ctrl/Meta/Alt Backspace; image deletion also respects the existing
  processing lock. Consume successful deletion to avoid native text deletion.
  Attachment drag/drop availability
  must read the native `.disabled` property from `[data-chat-composer-input]`,
  including the temporary `sendingNow` lock; the textarea does not use
  `aria-disabled`. Rebind native listeners when the
  keyed attachment/history scope changes. Use a layout effect for this native
  listener: a remounted textarea must handle its first `beforeinput` immediately,
  not wait for a passive effect. Deduplicate repeated picks by kind/path.
- Images, files and sessions use the same `ComposerAttachment` chip shell and
  `COMPOSER_ATTACHMENT_PREVIEW_CLASS_NAME` for their preview buttons. Keep a shared
  muted background, rounded corners, trailing removal button and desktop height
  `max(1.75rem, var(--pilo-composer-line-height))`. Use UI-sized labels rather than
  reading-text baseline coupling. Cap the whole chip at `12rem`, including removal;
  allow shrinking/truncation and wrap the shelf with a bounded scroll area,
  and keep coarse-pointer preview/removal targets at least 44px. The body retains
  its mobile 16px font floor and native `line-height: normal`; adding references
  must not increase the textarea's own height or caret line-height. The whole
  composer can grow to accommodate the explicitly separate shelf.
- Images and file/session references share **one** wrapping attachment tray above
  the textarea, not separate independently growing image and reference sections.
  Keep one scope-local insertion order keyed by image ID or reference kind/path:
  append new items, prune removed keys, and append removed/re-added items at the end.
  Render that mixed DOM order instead of grouping images first or using CSS `order`.
  The attachment hook publishes successful batch keys through `onAttachmentsAdded`
  in accepted-file order rather than grouped image/reference payload order.
  Append those keys to existing ordering; never infer a mixed batch's
  order from the images-first map or from individual upload completion times.
  Failed entries contribute no keys; obsolete scopes publish neither keys nor
  references and retain the existing file cleanup path. Cover a text/image/text
  batch with reversed upload completion, partial failure and binary-path fallback
  with a permissive file-opener test fixture.
  Body edits must not reshuffle existing chips. Reset ordering when
  `attachmentScopeKey ?? historyKey` changes; this is transient view state, not a
  change to serialized drafts, image payloads or submission ownership.
  `ChatImageThumbnail compact` shows a `1rem` thumbnail and truncated filename
  inside the same preview button; keep lightbox/retry behavior and accessible error
  feedback. File/session chips retain their existing path popovers. Message
  thumbnails and badges retain their non-compact appearance. Use `p-1` and `mb-1`
  on the tray so focus rings are not clipped. Removal always sits beside the preview,
  never overlaid on it; both targets retain a 44px floor on coarse pointers.
  The tray's single
  maximum is `min(8rem,25dvh)`;
  overflowing items scroll inside it, and keyboard focus reveals hidden controls.
  Never put the body or toolbar inside that scrolling area. During autosizing,
  further cap the tray to actual panel space after reserving the body minimum,
  toolbar, notices and bottom padding/safe area, then remeasure the textarea
  budget. In short desktop panes or with a mobile keyboard, this shared budget
  must keep send controls visible instead of just clamping the body at its minimum.
  Verify eight images plus file/session references and long text, panel shrink /
  grow, independent removal, and mixed submission; do not change upload ownership.
- Connection-owned model settings (naming, next prompt, enhancement and cache
  keep-alive) share `ConnectionModelCatalog` / `useConnectionModels`. Read Pi user
  configuration through `PiloClient.loadConnectionModels`, not project-cache
  unions; refresh is available without any project and replaces the shared
  snapshot. Preserve missing saved identities in settings, but omit them from
  dropdown options and show only the short localized "Unavailable" in the trigger.
  Do not append provider/ID plus a long explanatory suffix to removed models.
  Refresh errors stay visible, controls wrap on narrow screens, and the refresh
  icon has an accessible name and 44px coarse-pointer target. See
  [Connection Model Catalog](../backend/connection-models.md).
- Desktop and WebUI pass next-prompt `unavailable` to the shared `ChatComposer`
  through `nextPromptUnavailable`, only when idle and writable. Show a separate
  quiet `NoticeCard` with a warning icon, muted text and a named close button
  (44px coarse-pointer target), not red text in `statusError`. Higher-priority
  session, retry and history errors suppress this notice. Close calls the existing
  `onNextPromptDismiss` to clear only this session's current result; it does not
  disable suggestions or suppress future failures. Do not replace the current
  model or fabricate a suggestion. Automatic naming failures use a localized
  toast with Host detail; enhancement failures keep the existing draft.
- The desktop loading fallback uses the real `ChatComposer`, so it must also
  load the project's Connection-owned prompt enhancement settings and pass
  `onEnhancePrompt` when enabled. Do not silently drop the control while the
  lazy chat page loads. Pass `enhancePromptDisabled` in the fallback: keep the
  control visible, but do not start a request whose result would be discarded
  when Suspense replaces this short-lived composer. Normal composers default
  this flag to false; draft editing and deferred submission remain available.
  With no model selected in the fallback, pass `null` so the Host uses its
  configured enhancement model or Pi default. Empty drafts keep the visible
  control disabled, like the ready composer. The WebUI reads this setting from
  the active project's Connection, not another Connection's enabled switch.
  On draft landing pages, shared `ChatEmptyHero` receives the visible projects,
  active project and switch callback. Preserve the original logo and welcome
  heading (including its text and typography). Place `DraftProjectPicker` below
  that heading as one compact secondary row: project name, decorative middle
  dot, muted Connection label and dropdown chevron. Both labels truncate
  independently; never wrap them onto separate lines, add a Connection subtitle,
  or add a “Start in” sentence. Never replace the welcome copy with project
  selection. The whole row is a borderless, transparent menu trigger. Do not
  restore a separate picker above the composer or move it into the header/toolbar.
  Local/WSL/SSH projects may share names but have different enhancement settings,
  so never omit or infer the Connection label. Keep a visible keyboard focus
  ring, theme hover/open colors and reduced-motion support; the trigger uses
  `--pilo-ui-button-sm-height` (44px minimum on mobile/coarse pointers). Match
  this geometry in the boot welcome hero. Menus stay within narrow viewports,
  use content-driven width with a compact `min-w-48` floor (no fixed `w-72`),
  and retain theme item padding/height rather than extra vertical padding.
  Locally set `--pilo-ui-menu-item-gap: 0.25rem` on this menu surface so adjacent
  selected/hovered backgrounds remain visually separate, even in zero-gap themes.
  Do not change the global menu gap. Rows reuse the Folder icon and put
  independently truncated project/Connection labels on one line; never stack
  the labels. Preserve menu semantics, project order, switching logic and
  keyboard/touch activation. Indicate the selected row visually only with the
  theme's hover background/foreground, retaining `aria-current="true"` for
  accessibility. Do not add a check icon, reserved check slot or textual badge.
  Desktop landing and WebUI drafts use the same hero/picker. WebUI supplies it
  through the viewport's `emptyContent` slot only for unidentified drafts;
  existing sessions retain the ordinary empty state and cannot switch projects
  here. Starting a conversation replaces the hero with messages. With no visible
  projects, omit only the picker; the original welcome heading remains.
  WebUI restores the tab's selected project through `web-workspace-storage.ts`.
  `MobileAppShell` restores a remembered project on a homepage-visible
  Connection, or selects the first non-default workspace in sidebar order. A
  hidden built-in workspace remembered by an earlier launch does not take
  precedence over a regular project; built-in workspaces remain usable when
  there are no regular projects. With no visible Connection, leave the draft
  project empty and do not overwrite the saved id. The landing, composer and
  drawer use the same navigation selection: by default the drawer expands
  only the active project if it is listed, rather than picking its own fallback.
  Explicitly opened sessions still resolve their own project independently.
  Persist project identity only, not a session or runtime.
- Composer action-group gaps shrink from `gap-1.5` to `gap-0.5` below a
  `40rem` toolbar container width in the shared desktop/WebUI component. Reclaim
  model-label space without shrinking controls or overlapping touch targets.
- `initWebViewportController` sets `--pilo-composer-bottom-padding` to `0.5rem`
  while the keyboard is visible. A fixed model sheet follows the *remaining*
  bottom gap (`--pilo-viewport-bottom-offset`), not the full keyboard inset:
  browsers that already resize the layout viewport must not lift it twice. Cap
  the sheet to `--pilo-viewport-height` minus top clearance. The context popover
  uses Radix's available height rather than a fixed fraction of the viewport.
  Opening the model sheet does not move focus out of the composer.
- Open the attachment menu on click, not pointer down: moving focus before the
  tap ends can move the composer mid-tap. Each upload row exposes a native file
  input as its pointer target; keep the row mounted until a file is selected.
  Verify both pickers with and without the keyboard open, and ensure the draft
  survives selection.
- WebUI composer autosizing reads an off-flow textarea with the same width and
  typography, including the mobile focus-zoom font floor. Do not reset the live
  textarea's height to measure it: that can change chat scroll bounds mid-input.
- Native textarea autosizing uses a hidden, inert/aria-hidden, absolutely
  positioned clone at the live width. Measure native leading and content without
  changing the live textarea's height/minimum. Preserve the original two-row
  minimum (`rows={2}`) and theme-driven `--pilo-ui-composer-input-height` floor;
  moving references into a separate shelf must not shrink the body. Do not override
  that floor with `min-h-0` or a separate coarse-pointer minimum. Keep the
  twelve-row/panel-space maximum and account for shelf, toolbar, attachments and
  safe-area space; multiline text grows naturally.
  Observe surrounding layout changes; disconnect observers and cancel pending frames on cleanup.
  Never collapse the live textarea: that clamps chat scroll offsets mid-render.
- `chat-file-lifecycle.ts` scans the same reference parts, including incoming inline
  drafts. Removing a pending upload from the shelf cleans up that upload; ordinary
  body edits, repeated picks and mounting/recovering drafts do not delete it.
  `retainChatFiles` transfers submission ownership before async sends or queues.
  Do not adopt existing/history files into pending cleanup ownership.
- Sent/history messages render images, Skill badges and file/session references
  **above** the body in the shared desktop/WebUI `UserMessage`. Reuse
  `readChatMentionDraft` for both ordinary messages and Skill instructions to
  collect/deduplicate references, including older inline and trailing forms.
  File/session badges wrap on narrow screens and remain visible when long body
  text is collapsed. Preserve the existing preview/open behavior. Search follows
  the same deduplicated label order before body text, not hidden paths or controls.
  This is display-only: serialized references remain after the body, images remain
  separate attachments, and copy/JSONL/queues are unchanged. Slash normalization
  remains in `createChatSubmission` so `/skill:foo` followed by reference lines
  receives the ASCII-space separator required by Pi.
- `tests/browser/chat-mentions.html` covers desktop and 320px WebUI: shelf geometry,
  fixed preview width, middle-of-body completion/caret continuity, deduplication,
  independent removal, disabled and mobile Backspace behavior, old inline draft
  recovery, native autosizing, composition submission guards, upload ownership,
  keyed remounts, path popovers, sending and search navigation. Add `?remote=1`
  for remote-root styling; emulate coarse-pointer touch as well as narrow width.
  A temporary same-origin iframe in Windows development WebView2 avoids changing
  the user's conversation. `?manual=1` skips the automated scenario for screenshots.
  Synthetic composition events are not proof of physical IME or iOS keyboard
  behavior, and computed native leading is not proof of identical WebKit carets.
- A new `@` starts on the file category. Tab cycles categories without entering
  results; typing or Down enters results, where Tab/Enter completes. Up from the
  first result returns to categories. Empty results must not swallow submission
  of uncatalogued slash commands or ordinary text.
- Switching `@` categories changes filtering only: keep the file trigger/query
  active so existing and in-flight results survive without clearing or refetching.
  Reuse the panel DOM; list height follows its contents with a viewport-bounded
  maximum, not a fixed height. Show the Tab-switch hint beside the categories
  only while category navigation is active; in results, Tab completes instead.
- Only the desktop provider enables pointer dragging. Recheck connection and
  catalog membership on insertion; never enable native HTML5 dragging or touch
  drag on the WebUI. Keep existing project sorting and row action buttons intact.
- Mobile uses clickable categories/results, 44px coarse-pointer targets, a
  viewport-bounded results list, and a tappable path popover rather than hover.
