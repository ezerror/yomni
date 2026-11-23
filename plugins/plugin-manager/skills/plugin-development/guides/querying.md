# Query the bundled development reference

Start with [quick-reference.md](quick-reference.md), not a scan of all types. The [handbook](index.md) routes tasks to tutorials and complete packages. Calling reference without a section reports startHere, handbook, separate guide/example/type counts and completeExamples. Complete examples have `format: "source-map"`, runtime and files metadata; after reading every content page, parse the JSON object and pass it as install sources. Their individual nested files can be queried separately.

Use `plugin_develop` with `action: "reference"`. Omit `section` for the directory and version hash. Lists return exact IDs and `nextOffset`; pass that offset to continue. Read one entry by passing its `id`. Large text entries also return `nextOffset` (UTF-16 character offset). Skill resource reads instead use byte offsets; do not mix the two.

```json
{ "action": "reference", "section": "services", "query": "projects" }
```

Then request the exact returned service ID. The detail contains its contract/version/transport, methods, events, required permissions, streaming and timeout metadata. Search `types` for `ProjectsClient` and `ProjectCatalogEvent` to obtain exact request/result/event fields. Read returned `dependencies` IDs for referenced types. An entry's `imports` lists valid public npm import paths; a declaration dependency with no imports is an internal type dependency, not a new importable package subpath.

Sections: `services`, `events`, `slots`, `kinds`, `permissions`, `commands`, `access` are live application metadata. `types`, `guides`, `examples` are shipped resources from the same build. `query` matches all whitespace-separated terms; use exact API names or identifiers. `id` matches an exact returned ID. Lists default to 20 items; `limit` is 1–50. A missing result means search again or choose another provider; never invent an operation.

`services` includes installed declarations that have not registered an implementation. Their `registered` is false and `methods`/`events` are null. A registered provider can still be unavailable in this scope. `available` describes provider availability, not permission for the generated plugin. `access` supplies purpose/effect/scope labels; method/event `requiredPermissions` is the actual registration metadata. Service request/result schemas are TypeScript declarations, not runtime JSON Schema. Commands have their own declared `inputSchema`; kinds have versioned context/content JSON schemas and inheritance. Read both kinds and concrete slots before contributing.

Use `action: "inspect", id: "<plugin-id>"` to see an installed plugin's complete manifest, consumes/provides, frontends, UI and permission declarations. This is metadata, not access to private data or credentials. Use `examples` for executable modules and their manifest fragments. Resources also appear under the skill's standard resource directory (`guides/`, `examples/`, `api/`) and can be read through the regular skill resource tool, without a workspace checkout, network or documentation server.

The complete public contracts and SDK declaration graph is regenerated during packaging. Current third-party service payload types are included only when they are part of that public graph; otherwise use that provider's documented contract/skill. Live reflection cannot infer an arbitrary plugin's undocumented payload schema from its JavaScript handlers.
