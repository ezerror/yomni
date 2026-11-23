# Configuration, owned data and credentials

Decide whether a value is a user setting, plugin-owned durable state, a secret, or temporary view state. These have different owners and APIs. The installed `resourcePath` contains code and bundled references; it is not a writable data directory.

| Value                             | Public mechanism                                                      | Rules                                                                                     |
| --------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Static non-secret setting         | manifest `config` and public configuration API                        | Schema, defaults, revision and complete overrides                                         |
| Node reads its effective settings | `host.config.read()`                                                  | Returns values, inherited values, overrides and revision; no `.save()` on PluginConfigApi |
| A custom frontend settings editor | frontend `settings.read/save` or a declared configuration service     | Query exact command declarations/permissions; preserve the read revision                  |
| Durable plugin-owned files        | Node `storagePath` with its supported storage permissions/APIs        | Separate from application data and installed assets; serialize writes                     |
| Files in a user project           | public filesystem services/commands and directory grants              | Requested permission alone does not identify an approved directory                        |
| Backend credential                | owner-bound `localData`/secure-storage public contract, where granted | Keep plaintext out of frontend, tool output, previews and logs                            |
| UI selection, open tab, draft     | page/component state or public panel checkpoint                       | Dispose ownership and distinguish unsaved draft from server snapshot                      |

## Declare a setting

Merge a `config` field into an ordinary Node declaration:

```json
{
  "config": {
    "showArchived": {
      "type": "boolean",
      "title": "Show archived items",
      "default": false,
      "locales": { "zh": { "title": "显示已归档项目" } }
    }
  }
}
```

The static schema can be displayed without activating plugin code. Supported field types, bounds and option shapes are in `PluginConfigField`. Schema fields are not secret storage. A generated revision update currently requires a compatible configuration schema; a breaking schema needs the supported migration path or a deliberately new plugin identity, not silent data loss.

`const snapshot = await host.config?.read()` reads effective configuration. `snapshot.revision` is a concurrency token; `values` are effective values, `overrides` are explicit application overrides, and omitted override keys inherit. A writer reads the latest snapshot, edits a copy of overrides, and saves the complete explicit override object with the observed revision. On a conflict, read again and ask for or perform a meaningful merge; do not overwrite a newer revision blindly. Query the actual writer operation in the live configuration service or frontend settings types.

## Persist owned state

In Node, use a plugin-owned store under `host.storagePath` only with the supported permissions. Build paths from that owned root, keep user file names as data, serialize mutations, and use a temporary file plus atomic rename where the store needs crash-safe replacement. Close handles and flush writes with the owner lifecycle. Backend code can have normal production npm dependencies; those are installed in this plugin's tree, never borrowed from host internals.

The frontend has no Node fs or backend storage path. Use an appropriate public clone service or an explicitly declared backend operation. Do not treat browser localStorage as the application's authoritative project catalog or a shared database between plugins. Read/write another owner's data through that owner's contract.

## Keep secrets on the backend

`PluginLocalDataApi` exposes owner-bound has/get/set/delete secret operations plus OS protection and cookie operations; availability requires the applicable backend capability and grants. Read its exact contract and permissions before using it. Do not return plaintext credentials from a public service merely to let a frontend call a third party. Prefer a backend operation that uses the credential and returns only the required result. A credential setting should show presence, not the stored value.

Document uninstall behavior: managed data can be retained by default and cleared only through the supported cleanup choice. A code revision rollback restores the installation, not external business writes or arbitrary file mutations. Test persistence after restart separately from successful configuration save.
