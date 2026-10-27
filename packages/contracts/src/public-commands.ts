import type { PluginCommandDeclaration } from "./plugin-declarations";

/** Host interactions are commands; SDK handles only wrap their returned resource IDs. */
const operations = [
  "toast.show",
  "message.show",
  "message.update",
  "interaction.close",
  "interaction.list",
  "interaction.respond",
  "interaction.action",
  "dialog.alert",
  "dialog.confirm",
  "dialog.prompt",
  "picker.directory",
  "picker.files",
  "tasks.submit",
  "tasks.list",
  "tasks.snapshot",
  "tasks.cancel",
  "tasks.result",
  "notification.publish",
  "notification.update",
];
export function publicCommandId(operation: string): string {
  if (!operations.includes(operation))
    throw new Error("Unknown public command operation");
  return operation.startsWith("interaction.")
    ? `pal.host.${operation}`
    : `pal.${operation}`;
}
export function publicCommandOperation(id: string): string {
  const operation = operations.find((value) => publicCommandId(value) === id);
  if (!operation) throw new Error("Unknown public command");
  return operation;
}
export const PUBLIC_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] =
  operations.map((operation) => ({
    id: publicCommandId(operation),
    title: operation,
    visibility: "public" as const,
    // These operations do not themselves modify workspace files. Task targets are
    // admitted independently with the inherited read-only policy and permission budget.
    readOnly: true,
    requiredPermissions: operation.startsWith("notification.")
      ? ["pal.notifications.show"]
      : [],
    inputSchema: { type: "object" },
  }));

export function isPublicCommand(id: string): boolean {
  return PUBLIC_COMMAND_DEFINITIONS.some((definition) => definition.id === id);
}

/** Built-in presentation plumbing; handlers still enforce plugin and view ownership. */
export function isInteractionPresenterCommand(id: string): boolean {
  return (
    id === "pal.host.interaction.list" ||
    id === "pal.host.interaction.respond" ||
    id === "pal.host.interaction.action"
  );
}
