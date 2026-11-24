# Task recipes and discovery routes

Use these routes to avoid reading every declaration. Start with a working package and expand only the missing capability. The [API map](api-map.md) provides valid imports; the live directory supplies actual operations, permissions and availability.

| Desired result                             | Start with                                 | Query before extending                                                                   |
| ------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| A calculator, timer or visualization panel | frontend template                          | panel UI, page lifecycle, optional tool/command only if truly needed                     |
| Project rename and live catalog            | complete project-panel-frontend source map | projects services, changed event, ProjectCatalogEvent and selected data scope            |
| The same panel plus a model-facing summary | complete project-panel-node source map     | ToolDefinition, declaredTool, toolProviderContributions                                  |
| A shared counter other plugins can update  | counter-service.ts + counter-manifest.json | provides/consumes, method/event permissions, scoped revisions                            |
| A custom composable data location          | data-slot.ts                               | exact kind/context/content schema, contribution target and mount lifecycle               |
| A sidebar/settings/composer entry          | Node template + ui-slots                   | live slot/kind, PluginUiDescriptor, a named slot target and its renderer declaration          |
| Project file read/write                    | public filesystem provider                 | filesystem SDK/commands, directory grants, project/session/workspace scope               |
| A conversation list or operation           | conversation catalog/operations            | exact request DTO, revision/conflict behavior and notice-versus-snapshot event semantics |
| A task continuing after a short RPC        | public task API or owner lifetime          | task context, cancellation, progress, restart/persistence promise                        |
| Plugin settings                            | static config or frontend settings editor  | PluginConfigField, writer snapshot/revision/overrides and command permissions            |
| Backend network/process work               | Node plus public capabilities              | exact network/process commands, grants and process cleanup                               |

## Adapt a complete project panel

Read the complete package JSON source map, not just its main module. Keep the SDK root import, shared UI CSS and lifecycle code. Change only the requested business fields. For read-only functionality remove both the operation alias/write permission and the edit controls/handlers. For a different data owner replace the aliases and exact DTO/event logic together; a conversation change notice is not necessarily a project-style full snapshot.

## Add a new service consumer

Query `services` by contract/name, read one exact entry and its requiredPermissions, then read the corresponding SDK client and DTO entries in `types`. Declare the root alias with version/transport, choose autoBind only for one compatible enabled provider, and use optional/dynamic binding only when the behavior can genuinely degrade without it. Re-read a dynamic handle at a new operation. Declare every real method/event permission, not every permission the provider happens to advertise.

## Choose a UI entry deliberately

A small action belongs in an action position; a complete settings form needs the appropriate settings contribution; a document/editor may need a panel. Workbenches and trusted host rendering have separate admission rules. Ask the live slot's schema what it accepts. Do not place an entire app in a one-line settings slot, append to another plugin's DOM, or create a host-ID exception because an entry point is inconvenient.

## Expose both UI and model operations

Use a shared validated data-owner operation. The UI invokes a public command/service from its bound owner; a model tool invokes it from its execution context. Keep preparation read-only and tool/command schemas explicit. If the operation returns a reference capability, use Node and the corresponding authorization/lifetime contract; do not serialize it into an HTML page.

## Verify the adaptation

Repeat the affected rows of [verification.md](verification.md). Adding a write or subscription changes the required acceptance, even when the rest of the panel is unchanged. If a type or live API is unavailable, state the missing provider/contract rather than inventing a compatible-looking method.
