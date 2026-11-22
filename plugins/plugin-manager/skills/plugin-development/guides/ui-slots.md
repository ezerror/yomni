# UI slots, kinds and contributions

Query `slots` for concrete mount locations, `kinds` for the accepted shape/version/inheritance, and `types` for `PluginUiDescriptor`, `PluginUiContribution`, `PluginUiNode`, `PluginSlotsApi`. The live catalog includes slots provided by ordinary plugins (settings, file menus, project menus and native windows), alongside the host's kinds. Do not assume a slot exists just because it appears in an example.

The public legacy UI positions below are also version-1 kinds derived from `yomni.ui.descriptor`. Read the exact discriminated descriptor type for required fields and scope; extensions alone do not create an entry.

| Position                             | Use                                             |
| ------------------------------------ | ----------------------------------------------- |
| `yomni.conversation.before-composer` | Composer modes and actions before input         |
| `yomni.conversation.header`          | Conversation header entries                     |
| `yomni.conversation.composer`        | Composer contributions                          |
| `yomni.conversation.composer.dock`   | Docked composer content                         |
| `yomni.sidebar.footer.action`        | Sidebar footer action                           |
| `yomni.settings.general.item`        | General settings item                           |
| `yomni.settings.theme.item`          | Appearance settings item                        |
| `yomni.conversation.welcome.hero`    | Welcome hero                                    |
| `yomni.conversation.welcome.context` | Welcome context                                 |
| `yomni.conversation.welcome.body`    | Welcome content                                 |
| `yomni.composer.environment`         | Execution environment selection                 |
| `yomni.conversation.stage`           | Conversation stage                              |
| `yomni.window.overlay`               | Window overlay                                  |
| `yomni.tool.result`                  | A specific historical tool result (`toolNames`) |
| `yomni.tool.approval`                | Tool input/approval presentation                |
| `yomni.ui.panel`                     | Panel with launcher, optional frontend          |
| `yomni.ui.workbench`                 | Host rendered workbench                         |

For a Node UI, declare the position in manifest `extensions`, its ID/slot in `declarations.provides.ui`, and register the matching `ui` contribution. Return data nodes from `render`, declare `actions` and implement `act`. For a simple HTML panel use the frontend template. Frontend-only runtime has no backend activate, tools, services or arbitrary runtime UI registrations. It still declares consumes/permissions and uses the public page API.

Custom workbenches forbid independent HTML frontends: use a declarative view or a packaged `hostRenderer` under its existing trust/build rules. `hostRenderer`, floating widgets, direct React tool presentation and host injection have separate declarations and admission rules; a frontend panel template does not grant them. Query their current types and permissions first.

For new composable UI/data locations, define an owner-prefixed kind (mode `ui` or `data`, version, context/content schema) and concrete slot. Consumers declare matching kind/slot contributions with `target` and `content`. UI components use the public component module/export declaration; data contributions carry data and explicit command references. The slot owner mounts using `yomni.slots.mount`; dispose the returned mount and obey schema/version checks. Kind inheritance merges object fields; follow `extends` when reading a raw definition.

`mountId` identifies a single render lifetime, not persistent storage. Share subscriptions only with explicit reference counting. On `unmount`, abort mount work; after any awaited request, check whether the mount is still active before committing results. Plugin deactivation must also clear remaining mounts. Use public theme/language APIs, compact controls and theme tokens. Call frontend `yomni.ready()` after the first frame. Subscribe to theme/context changes with cleanup; use current context rather than caching the initial project forever.
