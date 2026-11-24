# UI slots, kinds and contributions

Query `slots` for concrete mount locations, `kinds` for the accepted shape/version/inheritance, and `types` for `PluginUiDescriptor`, `PluginUiContribution`, `PluginUiNode`, `PluginSlotsApi`. The live catalog includes slots provided by ordinary plugins (settings, file menus, project menus and native windows), alongside the host's kinds. Do not assume a slot exists just because it appears in an example.

The bundled plugins own the following named UI slots. Resolve the owner, kind and version in the live catalog before contributing.

| Position                             | Use                                             |
| ------------------------------------ | ----------------------------------------------- |
| `yomni.composer.before-input` | Composer modes and actions before input         |
| `yomni.app-conversations.header`          | Conversation header entries                     |
| `yomni.composer.controls`        | Composer contributions                          |
| `yomni.composer.dock`   | Docked composer content                         |
| `yomni.app-conversations.sidebar-footer`        | Sidebar footer action                           |
| `yomni.settings.general.items`        | General settings item                           |
| `yomni.settings.theme.items`          | Appearance settings item                        |
| `yomni.app-conversations.welcome.hero`    | Welcome hero                                    |
| `yomni.app-conversations.welcome.context` | Welcome context                                 |
| `yomni.app-conversations.welcome.body`    | Welcome content                                 |
| `yomni.app-conversations.composer-environment`         | Execution environment selection                 |
| `yomni.app-conversations.stage`           | Conversation stage                              |
| `yomni.app-conversations.window-overlays`               | Window overlay                                  |
| `yomni.agent-tools.ui.tool.result`                  | A specific historical tool result (`toolNames`) |
| `yomni.agent-tools.ui.tool.approval`                | Tool input/approval presentation                |
| `yomni.app-conversations.panels`                     | Panel with launcher, optional frontend          |
| `yomni.app-conversations.workbenches`                 | Host rendered workbench                         |

Declare one entry in manifest `declarations.consumes.slots` and require `yomni.ui.named-slots` version 1. Keep the contribution ID stable across updates. Here is a panel binding:

```json
{"id":"example.notes.panel","target":{"slot":"yomni.app-conversations.panels","version":1},"content":{"renderer":"example.notes.panel"}}
```

For a Node plugin return a `renderers` array from activation, with the same ID, launcher and an implementation of `render`; list actions and implement `act` for interactive views. A frontend-only panel declares its named frontend and uses the page bridge. The loader supplies its renderer. Existing declared component contributions continue to use the slot kind's component contract. An owner can publish new named slots in its own manifest and mount them in its view.

Custom workbenches forbid independent HTML frontends: use a declarative view or a packaged `hostRenderer` under its existing trust/build rules. `hostRenderer`, floating widgets, direct React tool presentation and host injection have separate declarations and admission rules; a frontend panel template does not grant them. Query their current types and permissions first.

For new composable UI/data locations, define an owner-prefixed kind (mode `ui` or `data`, version, context/content schema) and concrete slot. Consumers declare matching kind/slot contributions with `target` and `content`. UI components use the public component module/export declaration; data contributions carry data and explicit command references. The slot owner mounts using `yomni.slots.mount`; dispose the returned mount and obey schema/version checks. Kind inheritance merges object fields; follow `extends` when reading a raw definition.

`mountId` identifies a single render lifetime, not persistent storage. Share subscriptions only with explicit reference counting. On `unmount`, abort mount work; after any awaited request, check whether the mount is still active before committing results. Plugin deactivation must also clear remaining mounts. Use public theme/language APIs, compact controls and theme tokens. Call frontend `yomni.ready()` after the first frame. Subscribe to theme/context changes with cleanup; use current context rather than caching the initial project forever.
