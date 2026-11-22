---
name: yomni-plugin-development
description: Create, inspect, install, and revise working Yomni plugins from the current conversation, including frontend-only lightweight panels and ordinary Node plugins.
---

# Create and install a Yomni plugin

Use `plugin_develop` to inspect the live public APIs, obtain a working template, and install the completed plugin. The user expects a plugin installed and usable inside Yomni. A code block or separate HTML file is an intermediate result.

1. Call `plugin_develop` with `action: "reference"` for the directory. Query sections `guides`, `examples`, `types`, `slots`, `kinds`, `services`, `events`, `permissions`, `commands`, `access` with optional `query`. Read exact returned IDs with `id`; follow `nextOffset` for more results/content. Start with `guides/querying.md`, then read only the relevant APIs/examples. `action: "inspect", id` returns a provider's full manifest. Read actual operation permissions and exact public payload types before implementation; do not invent APIs or access private files.
2. Get a template using `action: "template", kind: "frontend" | "node", id: "local.<meaningful-name>", title: "<name>"`. Use a unique ID for a new plugin. Preserve that ID during revisions.
3. Choose `frontend` for a lightweight panel with HTML, CSS and JavaScript/TypeScript. It needs no fake backend entry or activate function. Choose `node` when the plugin needs backend tools, services, a process, or background work; it can include the same frontends. Implement the requested behavior in the returned source map.
4. Submit the COMPLETE source map with `action: "install", sources: { "package.json": "...", "yomni-manifest.json": "...", ... }`. For an update include the previous revision ID as `parent`. The compiler validates the package, compiles it, and installs and enables it in the running application. It opens the first panel when one exists. Never ask the user to move files or import a directory manually.
5. Read the result. A failed validation contains checks that must be fixed before resubmitting. A successful result includes `enabled: true` and `opened`. If a panel could not open, tell the user how to open it from the panel menu. An installed plugin without a panel may expose tools, services, commands or another declared entry.
6. Verify the actual behavior and report the scope you exercised. For edits, use `action: "read", revisionId` to recover exact sources or `action: "revisions", id` to see the history. Failed replacement keeps the previous revision installed. Do not claim visual verification from compilation alone.

## Package and compiler conventions

The bundled reference is available without a checkout or network. The skill resource directory also exposes `guides/`, `examples/` and generated `api/` declarations through normal skill resource reads. Services/events are live registration metadata; unknown methods on inactive providers are explicitly unknown. TypeScript declarations include the full public contracts/SDK dependency graph from this build. Arbitrary third-party service payloads require that provider's published contract. See the data, UI, event/lifecycle and permission guides before using those capabilities.

For panel styling, CSS theme variables and icons, read `guides/panel-ui.md` and use the template's public `ui/yomni-ui.css`. Obtain a template early, then query only the contracts needed for the requested feature. Frontend panels may consume clone services through root `consumes`; they do not provide backend services. Install a working implementation, then verify it; an empty placeholder is not a completed plugin.

- Metadata lives in `package.json` with `yomni: { id, apiVersion: 1, runtime: "frontend" | "node", manifest: "./yomni-manifest.json" }`. The declaration always has `declarations`, even when empty. Do not use legacy plugin.json or a public `lightweight` field.
- Frontend sources live in `ui/` (or directly in a declared frontend root). Declare `frontends.main: {root: "dist/ui", entry: "index.html"}` and use separate module scripts, for example `<script type="module" src="./main.js"></script>`. Relative TS/JS/CSS/JSON modules are compiled from the submitted files. Supply assets as text (including SVG) or embed data URLs.
- Frontend code imports `{ yomni }` from `@yomni/plugin-sdk`. This binds to the actual page. Do not construct identity, use Electron, or import backend modules in a frontend. Host commands must be declared in `declarations.consumes.commands`; required permissions remain explicit. Keep frontend third-party dependencies vendored in the submitted files or use browser-resolvable HTTPS imports; the candidate compiler never borrows the host's node_modules.
- Node sources start at `src/index.ts`, export `activate`, and compile to the package's explicit `exports` path inside `dist/`. Import the SDK root for `yomni` and registration, or SDK `agent`, `tool-provider`, `agent-support-provider`, and `plugin-catalog` subpaths. Declare production npm dependencies in `dependencies`; installation resolves them in the plugin's own tree. Packages needing install scripts should use the existing prepared-package distribution workflow.
- A Node tool uses a manifest `tools` definition and the public `toolProviderContributions(host, contributions)` adapter from `@yomni/plugin-sdk/tool-provider`. Services declare matching `provides`/`consumes`; UI declares matching `declarations.provides.ui` entries and `extensions`. Inspection gives current examples.
- Generated plugins keep ordinary permissions and lifecycle. The install tool authorizes the declared candidate through the existing tool approval flow. Do not edit application installation records, bypass the installer, overwrite a market/development plugin, or request unrelated permissions.

## Interface

Follow the host theme and language, use compact desktop controls, English source copy with Chinese translations, and the public SDK. Keep one title, clear actions, and necessary state/error feedback. Avoid explanatory subtitles and permanent instructional text. Use theme variables rather than fixed light/dark colors. Register and dispose listeners, timers, subscriptions and processes with their owning lifecycle. Keep code and user data separate.
