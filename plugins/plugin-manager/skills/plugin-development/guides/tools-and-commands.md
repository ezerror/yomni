# Model tools, commands and backend providers

Tools are model entry points, commands are declared callable operations, services connect plugin consumers/providers, and slots compose data/UI. Choose the mechanism by the caller and lifecycle. A service is not an agent tool merely because it has a useful method.

## A complete Node tool

Read `examples/project-panel-node/src/index.ts` together with its package and manifest, or load the complete `examples/project-panel-node.json` source map. The example declares `project_lens_summary`, consumes the public project catalog, validates the empty input through the tool provider, and returns only catalog names/IDs/revision. It makes no privileged storage reads and no fake data. Its panel uses the same public frontend operations as the lightweight example.

A tool definition contains `id`, `title`, `description`, `inputSchema` and `requiredPermissions`. The ID uses ASCII letters/digits/underscores, at most 64 characters; an owner-prefixed dotted command ID is not a valid tool ID. Keep schema fields precise, use additionalProperties deliberately, and put English source text plus Chinese metadata in locales. Static activated definitions must equal their manifest declarations; use the public `declaredTool` helper rather than independently maintaining two schemas.

Return tools through `toolProviderContributions(host, contributions)` from `@yomni/plugin-sdk/tool-provider`. This converts callbacks into the public tool-provider service protocol. The manifest needs all three companion declarations, as shown in the complete Node example:

- `contributions:["services"]` admits the generated service category.
- Root `provides["<plugin-id>.tools"]` advertises `yomni.tools.provider@1`, transport `reference`. Rename this key together with the package/plugin ID.
- Root `consumes.toolAuthorizations` declares `yomni.tools.authorizations@1`, reference, `optional:true`, `autoBind:true`, `bindingMode:"dynamic"`. The adapter uses this exact alias to verify the calling tool owner's one-use approval; it does not require an additional business permission.

Declaring `tools` alone is insufficient. The provider checks declared permissions, caller scope, input and lifetime. The surrounding `activate` can also return UI or other declared contributions. Do not import a host ToolRegistry.

## Preparation and execution

`prepare(input,context)` runs before approval. It can validate and normalize input and return a read-only preview; it must not write data, start a process or install something. `execute` performs the operation under the real execution context. Always honor its signal, including after awaited reads. A permission in the tool's schema is part of admission, not a grant to invent another project's identity.

Return cloneable structured data for normal tool output; use the explicit text-result contract only when appropriate. Avoid returning secrets or unnecessary file paths. Large results and progress have their own public contracts: query them instead of emitting an unbounded log or saving a short RPC context for later background work.

## External public commands

1. Query live `commands` by operation; read its visibility, input schema and requiredPermissions.
2. Add an object to `declarations.consumes.commands`, for example `{ "id":"yomni.frontend.context", "reason":"Observe this panel's scope" }`. A string is invalid.
3. Request the actual permissions and call the public command client from its current scope. Browser `yomni.command.execute(id,input)` uses the page's owner; backend code uses `host.command(context).execute(id,input)`.
4. A UI surface exposes its same-owner actions through its declared command list and permission budget. Do not add arbitrary foreign callbacks or construct a new caller.

`context.get/subscribe` use the public frontend context command; `snapshot/ready` are ordinary page lifecycle APIs. Query a wrapper's public declaration instead of assuming every frontend helper is automatically admitted. Availability is useful for disabled controls, and is rechecked at execution.

## Publish your own command or service

Commands have matching static `declarations.provides.commands` and runtime registration, explicit visibility/readOnly/inputSchema/permissions. Use `definePlugin` or the public registration APIs; read their types before choosing the implementation style. Cross-plugin commands must be public. Read-only policy applies even when an underlying service can also write.

Services declare root provides with contract/apiVersion/transport and return matching implementations from Node activation. `contributions:["services"]` admits that contribution category. Each method/event declares operation permissions; validate method input and use the provider's actual data owner. Consumers declare aliases and matching contracts. [counter-service.ts](../examples/counter-service.ts) and [counter-manifest.json](../examples/counter-manifest.json) demonstrate permission definitions, data revision, writes, scoped events and activation cleanup; [data-and-services.md](data-and-services.md) explains consumption.

When one user action should also be available to a model, share one validated backend operation and expose appropriate UI and tool entry points. Do not make the model click hidden UI state or call another plugin's private implementation.
