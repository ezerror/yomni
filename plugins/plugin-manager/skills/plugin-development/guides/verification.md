# Verify the installed behavior

Use an isolated profile and synthetic data when testing writes or installation. A real model run verifies that the model can find and use the material; a deterministic regression verifies repeatable transport/install behavior. Neither substitutes for the other.

## Acceptance matrix

| Area          | Perform                                                               | Pass evidence                                                                          |
| ------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Documentation | Read quick reference, relevant example, exact type and live API       | Actual tool trace with those queries, not merely the prompt asking for them            |
| Build/install | Compile complete sources and inspect installed runtime state          | Validated checks, deployment result, enabled and active                                |
| Read          | Display owner-service data                                            | Compare actual catalog items; no hard-coded samples                                    |
| Write         | Edit and save through the UI                                          | Read the owner service independently to confirm commit                                 |
| Observe       | Rename/add from another client                                        | UI updates without reload; old snapshot cannot undo newer event                        |
| Draft         | Type without saving, then publish an external update                  | A real draft is preserved; a clean field follows the catalog                           |
| Scope         | Select another actual project and change page context                 | Scope matches target; old resources stop; no stale async commit                        |
| Lifecycle     | Hide/show, close/reopen, disable/provider reconnect                   | No duplicate listeners or falsely live status; restart follows the public restore path |
| Permissions   | Use only declared operations and an appropriate denied/read-only case | Ordinary denial; no private host access or wider grant                                 |
| UI            | Light/dark, current locale, long text, compact/narrow panel           | Stable rendered screenshots, aligned controls, readable text, no overflow              |
| Keyboard      | Relevant Enter/Escape/navigation actions                              | Actual control behavior, not only DOM attributes                                       |
| Packaging     | Read references/examples from the installed artifact                  | No dependency on repository files, docs directory or network                           |

Wait until animation and layout settle before judging screenshots. Check the native child view as well as the host window; a browser screenshot can omit a native view. Reuse the public theme and UI components, including tooltips and overlays. This application intentionally has no focus rings; retain keyboard operability and accessible names.

New-project creation can navigate away from the original conversation; return through normal navigation before capturing that panel. Hidden native views may not produce screenshot frames. Do not use hiding/reloading a web view to mask a layering defect. Distinguish a narrow plugin layout from insufficient space in the existing multi-pane workbench; use supported maximize/reveal controls and record the actual panel width.

If the model has no UI automation tool, it can inspect public state and registration, but must report that clicking/typing and visual appearance remain unverified. Do not turn “installation returned opened true” into a claim that a user can successfully save. Restore synthetic test changes where appropriate and leave real user data untouched.
