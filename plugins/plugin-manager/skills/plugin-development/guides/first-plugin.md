# Build and install your first plugin

This tutorial starts in an ordinary Yomni conversation. It does not need the repository, a global npm package, a terminal command, or a manually edited installation record. For an independent npm package outside the conversation compiler, use the matching distributed devkit and the distribution rules in [debugging-and-release.md](debugging-and-release.md).

## 1. Choose one concrete result

Example: a panel lists actual projects, lets a user rename one, and updates after another client changes the catalog. This is a frontend plugin: it consumes existing clone services and provides no backend service. Choose Node when the result also needs a model tool, backend provider or owned background work. Both forms can have a panel; Node does not mean an HTML-only panel needs a fake backend.

Read [quick-reference.md](quick-reference.md). Query live project services and their permissions, then `ProjectCatalogEvent` and `FrontendServiceOptions` in types. An actual project ID is selected data, not caller identity. No filesystem permission is needed to rename a project's catalog title.

## 2. Obtain a complete starting point

For an empty working panel:

```json
{
  "action": "template",
  "kind": "frontend",
  "id": "local.project-lens",
  "title": "Project Lens"
}
```

For the complete project feature used in this tutorial, read `examples/project-panel-frontend.json`. For its Node counterpart, read `examples/project-panel-node.json`. Keep all content pages, parse the source-map JSON, and retain every file. The complete Node example adds a read-only `project_lens_summary` tool; its panel consumes the same public services as any external plugin.

Use a unique ID for a new plugin. If adapting an example to a new identity, change package.json's `yomni.id`, package name, declaration UI IDs, matching runtime UI IDs, and Node's root `provides["<plugin-id>.tools"]` key together. Tool IDs are ASCII identifiers and are not dotted plugin IDs. Preserve the chosen plugin ID during later revisions.

## 3. Understand the files before editing

| File                | Purpose                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------- |
| package.json        | npm metadata and `yomni:{id,apiVersion,runtime,manifest}`; Node also has explicit `exports` |
| yomni-manifest.json | permissions, service aliases, frontends and contribution/command declarations               |
| ui/index.html       | real page with external module script and stylesheets                                       |
| ui/main.ts          | page-bound SDK, actual service calls, subscription loop and cleanup                         |
| ui/style.css        | feature layout only                                                                         |
| ui/yomni-ui.css     | copied public compact DOM controls; independent at runtime                                  |
| src/index.ts (Node) | activate export, tool-provider conversion and runtime panel registration                    |

Frontend source `ui/` compiles to the declared `dist/ui`; do not put unfinished source files under the installed artifact path and expect the browser to transpile them. Relative TS/JS/CSS/JSON imports are compiled from the submitted map. Frontend npm imports do not borrow host node_modules. The SDK root is deliberately supported by its browser build; read the generated import conditions before adding another entry.

## 4. Match declarations to behavior

The project examples request only project read/write permissions and bind catalog/operations aliases at the manifest root. The context API has its own consumed-command object. Frontend code opens the `changed` subscription before calling snapshot, drops stale revisions, and owns all channels/listeners. A rename uses the selected project's ID as its service data scope. Empty names fail locally; service failures leave a real retry path and do not render a raw IPC stack.

In Node, the tool's requiredPermissions must be a subset of the plugin's requested permissions. Its static manifest schema and activated definition agree. The returned UI contribution matches the declared panel ID and slot. The SDK tool-provider adapter publishes the tool through the ordinary provider mechanism; directly returning an undeclared ad hoc service is not a replacement.

## 5. Install the complete source map

Call `plugin_develop` with `action:"install"` and the full object as `sources`. Do not paste only changed files. Do not call installation while still generating a placeholder. Tool preparation reviews metadata/permissions; compilation and installation occur in execution through the existing approval flow.

There are two result shapes to handle:

- A failed candidate has `status:"failed"` and `checks`. Fix the reported declaration, import or source error and submit again. A thrown schema error is also repairable; read the exact declaration type instead of guessing a shorthand.
- A successful deployment returns `pluginId`, `revisionId`, `enabled:true`, and `opened`. Inspect the plugin to confirm runtime state `active`. `opened:false` can accompany a successful install; use the ordinary panel menu and report that opening was not confirmed.

## 6. Exercise actual state

Verify the panel lists synthetic test projects, select another project, type a new name, save, then read the owner service to confirm the committed name. Rename/add a project through another client and confirm the panel changes without reload. Test a clean editor and an unsaved draft separately. Hide/reopen and switch context to check old subscriptions stop. Follow [verification.md](verification.md) for theme/locale/narrow-window checks and honest limits.

## 7. Revise the same installation

Read `action:"revisions",id` and `action:"read",revisionId` to recover the exact current source. Submit complete updated sources with `parent` set to the previous revision ID. Keep configuration schema compatible. The host retains the old installation on failed replacement; it does not undo external business side effects such as a successful rename. Do not solve a normal update failure by uninstalling user data or creating a different ID on every retry.
