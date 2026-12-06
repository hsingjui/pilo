# Frontend Directory Structure

> How the React WebUI under `web/` and the shared TypeScript under `shared/` are organized.

---

## Layout

```
web/
  index.html        # Vite entry; early theme / font-scale boot script
  vite.config.ts    # Vite + React + Tailwind; builds into dist/
  src/
    main.tsx        # React root: pairing route, auth, lazy RemoteWorkspace
    index.css       # Tailwind entry + design tokens
    ui/             # primitives (Button, Dialog, Select, Tooltip, ...)
    chat/           # conversation view, Markdown, tool activity
    composer/       # composer, run config, suggestions
    sidebar/        # project/session navigation, mobile drawer
    workspace/      # workspace shell, file preview, Git, terminal panels
    pairing/        # /pair page
    remote/         # browser transport helpers, auth view, theme
    reactive/       # signal <-> React adapter (`@pilo-reactive`)
    shell/          # toasts
    styles/         # theme component / responsive CSS
app/state/, app/client/  # stores and client logic shared with the nsh desktop
shared/             # plain TypeScript used by web/ and the desktop (`@shared/*`)
```

`web/src/` imports shared modules as `@shared/…` and reactive primitives as `@pilo-reactive`. `shared/`
must stay free of React, the DOM and nsh: `tsc -p shared` (part of `pnpm check` and `pnpm build`)
and the oxlint `no-restricted-imports` override enforce it. Move a module into
`shared/` once both desktop and WebUI need it; keep React hooks and components in `web/src/`.

## `web/src/ui/`

Primitive, reusable building blocks (Button, Dialog, BottomSheet, Popover, …).
They are generic, prop-driven, and must not import feature code.

- Every primitive is re-exported from `web/src/ui/index.ts`. Import from `../ui`
  unless you need a non-barrel export.
- Add a new primitive here only if it is genuinely cross-feature.

## `web/src/<feature>/`

Feature UI lives in a feature folder:

- `chat/` — the conversation surface (largest feature).
- `composer/` — composer, run config, attachments, and suggestions.
- `sidebar/` — project/session navigation and mobile drawer.
- `workspace/` — workspace shell, file preview, Git, and terminal panels.
- `pairing/` — `/pair` pairing flow.

Files use kebab-case for helpers/hooks and PascalCase for React components.
Co-located helpers stay in the feature folder.

## `web/src/remote/` and `shared/`

`web/src/remote/` holds browser-side transport, auth, viewport, and theme glue.
`shared/` holds plain TypeScript both apps import, with kebab-case layout:

```text
shared/
  api/       # HostClient and runtime HTTP/WebSocket transport/types
  chat/      # conversation state, replay, submissions, mentions, markdown helpers
  i18n/      # typed message lookup and bundled locale resources
  sidebar/   # sidebar session types and list ordering
  *.ts       # cross-feature models (settings, themes, shortcuts, formatting)
```

- **Transport-neutral client**: `shared/api/host-client.ts` defines `HostClient`;
  `web/src/remote/transport.ts` creates the HTTP/WebSocket client for the browser and
  `app/client/native-transport.ts` wraps the desktop native module.
- Component-specific helpers stay beside their components instead of moving
  into a generic `lib/` just because they are testable.
- Import modules directly; do not add compatibility re-export files or a new
  barrel solely to hide a directory move.

## `tests/`

- `unit/`: focused logic, state/store and static-rendering tests.
- `integration/`: CLI/process and Pi extension integration tests.
- `browser/`: HTML regression pages served through Vite.
- `helpers/`: shared test tooling, including the Node TSX/alias loader.

See `tests/README.md` for commands. New Node tests are discovered by directory
and file name; do not maintain a per-file list in `package.json`.

## Rules

- Put new WebUI features under `web/src/<feature>/`; put plain TypeScript logic
  used by both apps in `shared/`.
- Use relative imports within `web/src/` and `@shared/*` for modules in `shared/`.
