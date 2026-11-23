# Yomni plugin development handbook

This handbook ships with the application. It works without a source checkout, network or documentation server. Start with the [quick reference](quick-reference.md) ([中文](quick-reference.zh-CN.md)); follow a task into a tutorial, a complete example, exact public types, and live registration metadata. These are different layers, not interchangeable evidence.

| Question                                                | Read next                                                 | Result                                                       |
| ------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| What can a plugin do; frontend or Node?                 | [Quick reference](quick-reference.md)                     | Capability and declaration matrix                            |
| How do I create my first working package?               | [First plugin](first-plugin.md)                           | Template → complete sources → installation → verification    |
| How do I query the installed version?                   | [Querying](querying.md), [generated API map](api-map.md)  | Exact IDs, valid imports, versions and pagination            |
| How do I read/write projects or other application data? | [Data and services](data-and-services.md)                 | Binding, permissions, DTOs and data scopes                   |
| How do I observe changes without missing updates?       | [Events and lifecycle](events-and-lifecycle.md)           | Subscribe first, revision merge, reconnect and teardown      |
| Where can my UI appear?                                 | [UI slots](ui-slots.md)                                   | Panels, workbenches, settings, composer and custom slots     |
| How do I expose a tool or command?                      | [Tools and commands](tools-and-commands.md)               | Manifest declarations, registration and invocation           |
| Where do settings, state and credentials belong?        | [Configuration and storage](configuration-and-storage.md) | Ownership, persistence and secret handling                   |
| What authority does my plugin need?                     | [Permissions](permissions.md)                             | Requested permissions, operation budgets and access metadata |
| How do I match the host's UI?                           | [Panel UI](panel-ui.md)                                   | Public controls, CSS, icons, themes and locale               |
| Which pattern fits a task?                              | [Recipes](recipes.md)                                     | Task-to-API routes and working examples                      |
| How do I diagnose and update a plugin?                  | [Debugging and release](debugging-and-release.md)         | Failures, revisions, dependencies and delivery               |
| What must I actually verify?                            | [Verification](verification.md)                           | Functional, lifecycle, permission and visual acceptance      |

## Complete packages

`examples/project-panel-frontend.json` and `examples/project-panel-node.json` are complete installable **source maps**, not manifest fragments. Read them with `section: "examples"` and their exact IDs. If `nextOffset` is present, concatenate every content page before parsing the JSON. The resulting object is the `sources` argument to `plugin_develop action install`.

Both packages read real projects, rename a user-selected project and observe committed changes. The Node package also publishes the `project_lens_summary` model tool. Individual files are exposed under `examples/project-panel-frontend/` and `examples/project-panel-node/` for targeted reading. Their `ui/yomni-ui.css` is generated from the public UI package at build time. [Example usage](../examples/usage.md) also explains the smaller service/event/slot helpers.

## Establish facts before implementation

1. Choose a task and runtime using the quick reference. Obtain a template or complete package early.
2. Query the relevant live service, event, command, slot/kind and permissions. An inactive provider's unknown operations are not callable documentation.
3. Read only the request/result/event types needed, following their dependency IDs. A type dependency with no public import path is not an npm subpath.
4. Implement, install, inspect the returned result, and exercise the behavior. Fix observed failures in the same plugin and preserve its revision history.

This handbook documents public mechanisms. Third-party providers can publish extra slots, contracts and permissions; use their own versioned contract when its payload is absent from this build. Do not substitute a different checkout's types or a host storage file. Do not claim a UI action, subscription, or permission check was tested merely because compilation succeeded.
