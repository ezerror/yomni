import type { ToolCall } from "@yomni/contracts";
import type { AgentFileChangeData } from "@yomni/ui";

export function codexFileChanges(call: ToolCall): AgentFileChangeData[] {
  if (call.name !== "cli.fileChange") return [];
  const changes = (call.input as { changes?: unknown } | undefined)?.changes;
  if (!Array.isArray(changes)) return [];
  return changes.flatMap((change): AgentFileChangeData[] => {
    if (typeof change?.path !== "string" || typeof change.diff !== "string")
      return [];
    const path = change.path;
    switch (change.kind?.type) {
      case "add":
        return [{ path, before: "", after: change.diff }];
      case "delete":
        return [{ path, before: change.diff, after: "" }];
      case "update":
        return [{
          path,
          patch: change.diff,
          movePath: typeof change.kind.move_path === "string"
            ? change.kind.move_path
            : undefined,
        }];
      default:
        return [{ path }];
    }
  });
}
