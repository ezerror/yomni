# Diagnose, revise and deliver a plugin

Start with the exact failing result and the installed revision. Do not infer failure from a stale screen, or success from a process existing. The stages are declaration validation, compilation, dependency preparation, installation/grants, activation, opening and actual behavior.

| Failure or symptom                           | Evidence to read                                          | Repair                                                                                |
| -------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Schema says expected object, received string | Exact path in the error; `PluginDeclarations` type        | Use command reference objects, not string arrays                                      |
| Lightweight backend contribution rejected    | runtime, manifest fields and complete example             | Keep clone consumers on frontend; move providers/tools to Node                        |
| Candidate status failed                      | Every failed check/detail                                 | Correct source or package; submit full sources again                                  |
| Import cannot resolve                        | Public API map, conditions, package dependencies          | Correct public entry; vendor frontend libraries; declare Node production dependencies |
| Missing service/provider                     | Live registered/available/enabled state and aliases       | Enable/select compatible provider or handle optional absence                          |
| Permission denied or command unavailable     | Actual operation permissions, consumed command, UI budget | Add only needed declarations/grants; do not bypass identity                           |
| Project scope mismatch                       | Selected catalog ID and call scope                        | Pass matching data scope for the actual user-selected project                         |
| enabled true but not active                  | inspect state and activation/dependency failure           | Fix the same plugin, preserving prior revision and config                             |
| opened false                                 | Panel declaration and current scope                       | Open via normal panel menu; report opening separately                                 |
| Reopening shows stale or duplicated data     | Old channels/listeners, revision, restore/context scope   | Cancel old work and reconnect from a current snapshot                                 |
| Theme or menu looks wrong                    | Actual native page, shared tokens, overlay/ShadowRoot     | Reuse public controls; test first draw and theme change                               |

## Recover exact sources

Use `plugin_develop action revisions` for the plugin ID, then `action read` for a revision ID. Inspect returns the current manifest and actual active state. Edit the returned sources rather than reconstructing them from a model summary. A generated revision is immutable; install complete updated sources with the previous ID as `parent`. Do not submit only the changed file.

The ordinary deploy path compiles and prepares the candidate before installation, grants its reviewed declaration, enables it and demands activation. Failed replacement retains the old installation and configuration. Generated updates do not overwrite an unrelated market or development-path installation using the same ID. Read the error and choose an intentional new identity only for a truly separate plugin. Do not uninstall the user's existing plugin to make the ID conflict disappear.

Successful deployment returns pluginId/revisionId/enabled/opened. A validated candidate alone is not an installed plugin; enabled alone is not active; opening alone is not a tested button or a working subscription. A panel-opening failure does not undo a successful installation. Report these stages independently.

## Distribution and dependencies

The conversation compiler supports text source maps, local TS/JS/JSX/CSS/JSON modules and the matching browser SDK. Frontend third-party libraries must be included in those files or be browser-resolvable HTTPS imports; host node_modules is not a frontend package resolver. Supply SVG as text or use data URLs for binary assets.

Node packages have an explicit built exports path and their own production dependencies. Packages requiring installation scripts, binary assets or a more complex build should use the normal prepared npm/offline plugin distribution workflow. Independent developers need the matching distributed devkit; do not imply an unpublished @yomni package can be installed from the public registry. Match host capability versions (`requiresHost`) for optional new interfaces.

For a release, include the actual package/manifest, compiled assets, required runtime resources, dependency metadata and version compatibility. Test the produced artifact after relocating it away from the source checkout. Match its digest to the installation record. A source typecheck does not prove the installer, production dependencies or packaged references are present.

## Verification record

Record runtime/model when used, plugin ID/revision, data owner/services, actual permissions, exercised actions, restart/cleanup coverage, theme/locale/window sizes and screenshots. Keep synthetic acceptance data separate from user data. Log useful diagnostic codes privately; present actionable failures to the user. Do not put credentials, hidden model reasoning or a private storage dump in an acceptance report.
