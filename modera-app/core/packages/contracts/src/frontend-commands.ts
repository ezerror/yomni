import type { PluginCommandDeclaration } from "./plugin-declarations";

/** Guest-scoped host operations. Lifecycle, resource ports and plugin UI actions are separate protocols. */
export const FRONTEND_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] =
  [
    "context",
    "workspace-current",
    "workspace-directory",
    "set-theme",
    "list-models",
    "pick-workspace-directory",
    "focus-composer-draft",
    "request-conversation",
    "materials-upload",
    "materials-resolve",
    "materials-extract",
    "extract-conversation-attachment",
    "focus-conversation-message",
    "copy-text",
    "open-settings",
    "open-conversation",
    "settings",
    "open-panel",
    "open-file",
  ].map((operation) => ({
    id: `pal.frontend.${operation}`,
    title: operation,
    visibility: "public" as const,
    readOnly: !["set-theme", "request-conversation", "settings"].includes(
      operation,
    ),
    requiredPermissions:
      operation === "workspace-directory"
        ? ["pal.fs.read"]
        : operation === "extract-conversation-attachment"
          ? ["pal.history.read"]
          : operation === "copy-text"
            ? ["pal.clipboard.write"]
            : [],
    inputSchema: {
      type: "object",
      properties: { args: { type: "array", maxItems: 8 } },
      required: ["args"],
      additionalProperties: false,
    },
  }));
export function isFrontendCommand(id: string): boolean {
  return FRONTEND_COMMAND_DEFINITIONS.some((command) => command.id === id);
}
