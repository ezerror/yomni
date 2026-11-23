# Plugin development quick reference

Use this first. For steps, read [first-plugin.md](first-plugin.md); for all chapters, read [index.md](index.md). Query examples/types/live APIs only for the selected task. Exact public imports and every portable UI position are regenerated in [api-map.md](api-map.md).

## Choose the runtime

| Capability                                                         | frontend                               | node                                         |
| ------------------------------------------------------------------ | -------------------------------------- | -------------------------------------------- |
| HTML/CSS/TS panel; host theme and locale                           | Yes                                    | Yes, with a declared frontend                |
| Read/write/observe a declared clone service                        | Yes, with actual operation permissions | Yes                                          |
| Provide tools, services, commands or background work               | No                                     | Yes                                          |
| Consume reference services; backend secrets/process APIs           | No                                     | Yes, through the corresponding public grants |
| Register runtime UI contributions beyond the lightweight panel     | No                                     | Yes, matching public declarations            |
| Arbitrary DOM injection, private host imports or credential access | Not an API                             | Not an API                                   |

`frontend` is a loading form, not a new permission model. A manifest, connection and grant are still separate requirements.

## Task → declaration → API → cleanup

| Task                                              | Declare / discover                                                                     | Call or register                                                                          | Required follow-up                                                                        |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Add a simple panel                                | frontend template; `frontends`, `frontend`, `extensions`, `declarations.provides.ui`   | Browser `import { yomni } from "@yomni/plugin-sdk"`; `ready()`                            | pagehide cleanup; themes/locale                                                           |
| Read projects                                     | root `consumes.projects`: `yomni.projects.catalog@1`, clone; `yomni.app-projects.read` | `services.call("projects","snapshot",{})` → `{revision,snapshot:{activeId,items}}`        | Query exact `ProjectCatalogEvent` fields                                                  |
| Rename a selected project                         | `consumes.projectOperations`: `yomni.projects.operations@1`; `.write` permission       | `services.call("projectOperations","rename",{id,name},{scope:{projectId:id}})`            | Use an actual selected catalog ID; refresh/observe commit                                 |
| Observe project changes                           | catalog alias and read permission; event `changed`                                     | `services.open({alias:"projects",method:"changed",kind:"subscription"})`, then `next(id)` | Register before snapshot; monotonic revision; `close(id)`; reconnect                      |
| Read/change conversations, files, models or tasks | Search live `services`/`access`; read their exact DTO/client                           | Declared service handle or typed SDK client                                               | Their scope/event semantics differ; no guessed project-method reuse                       |
| Get/observe page context                          | `declarations.consumes.commands`: object entry for `yomni.frontend.context`            | `yomni.context.get()` / `.subscribe(listener)`                                            | Dispose listener; stop/rebuild scope-owned resources                                      |
| Add settings/composer/sidebar/tool UI             | Query `slots`, `kinds`, `PluginUiDescriptor`                                           | Node returns matching `ui`; custom slots use public slot contracts                        | UI declaration, runtime registration and slot version must agree                          |
| Publish a model tool                              | Node `tools` schema with exact operation permissions                                   | `toolProviderContributions(host,{tools:[...]})`                                           | Read-only prepare; execute after approval; honor `context.signal`                         |
| Call an external public command                   | consumed command object; actual command permissions                                    | `yomni.command.execute(id,input)`; Node `host.command(context)`                           | Exact input schema; same-owner UI command list where required                             |
| Provide a service/event                           | root `provides`, `contributions:["services"]`, permissions/access declarations         | Return matching `services` in Node activation                                             | Validate inputs; enforce real permissions; synchronous event registration; owned disposal |
| Save non-secret settings / owned data             | `config` schema; query configuration or filesystem contracts                           | `host.config.read()`; public config writer; granted storage                               | Read revision then save complete overrides; no installed-resource writes                  |
| Use a themed compact UI                           | Template `ui/yomni-ui.css`; [panel-ui.md](panel-ui.md)                                 | Public UI classes / React components; English + Chinese copy                              | Narrow/long content; light/dark; readable foreground tokens                               |
| Install / revise                                  | Complete source map; unique plugin ID; previous revision as `parent`                   | `plugin_develop` install / read / revisions                                               | Validate result; inspect enabled + active; exercise actual behavior                       |

## Copy the declaration shape, not an invented shorthand

Merge these fields into a package declaration obtained from the template; they are not a complete package:

```json
{
  "permissions": ["yomni.app-projects.read", "yomni.app-projects.write"],
  "consumes": {
    "projects": {
      "contract": "yomni.projects.catalog",
      "apiVersion": 1,
      "transport": "clone",
      "autoBind": true
    },
    "projectOperations": {
      "contract": "yomni.projects.operations",
      "apiVersion": 1,
      "transport": "clone",
      "autoBind": true
    }
  },
  "declarations": {
    "consumes": {
      "commands": [
        {
          "id": "yomni.frontend.context",
          "reason": "Observe this panel's current context"
        }
      ]
    }
  }
}
```

Commands are **objects**, not strings. Root `consumes` binds services; `declarations.consumes.commands` declares command use. Neither replaces permissions. `frontends` describes asset roots; `frontend` selects the lightweight panel's named frontend. Runtime is in `package.json.yomni.runtime`, never a public `lightweight` field.

For Node model tools, copy the complete example's `contributions:["services"]`, root `<plugin-id>.tools` provider declaration and dynamic `consumes.toolAuthorizations` together with `tools`. The SDK adapter requires all of them; see [tools-and-commands.md](tools-and-commands.md).

## Shortest working routes

```json
{"action":"reference","section":"guides","id":"guides/first-plugin.md"}
{"action":"reference","section":"examples","id":"examples/project-panel-frontend.json"}
{"action":"reference","section":"services","query":"projects"}
{"action":"reference","section":"types","query":"ProjectCatalogEvent"}
```

Use the exact service ID returned by search for its methods/events/permissions. Complete source-map examples return `format:"source-map"`, runtime and file names; their content is JSON whose string values are the files to install. Keep every page. To inspect only one file, query its nested example resource ID.

## Failure triage

| Symptom                                      | Check first                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| Expected object, received string in commands | Use the consumed-command object shown above                                        |
| Project scope mismatch                       | Selected ID and service call's `scope.projectId` must agree                        |
| Frontend service unavailable                 | Root alias, clone transport, enabled provider and permissions                      |
| Unknown tool/command                         | Public declaration + runtime registration + current availability                   |
| Installed but no visible panel               | `opened`, active state, current scope and normal panel menu                        |
| UI shows stale data or duplicate events      | Revision ordering, old listeners/channels and context ownership                    |
| Cannot resolve an import                     | Generated public imports and browser/backend conditions; vendor frontend libraries |

Read [debugging-and-release.md](debugging-and-release.md) for recovery. Installation success is not behavioral verification. Do not request a new model, overwrite another package, or edit private host state to bypass an ordinary correctable validation failure.
