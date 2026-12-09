import type { ToolCall } from "@yomni/contracts";
import type { AgentFileChangeData } from "@yomni/ui";
import { lineDiff, unifiedLineDiff } from "@yomni/ui/line-diff";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function fileChange(
  value: unknown,
  historyPath?: string,
): AgentFileChangeData[] {
  const change = record(value);
  if (!change) return [];
  const path = historyPath ?? change.path;
  const diff = historyPath
    ? (change.unified_diff ??
      change.unifiedDiff ??
      change.diff ??
      change.content)
    : change.diff;
  if (typeof path !== "string" || !path || typeof diff !== "string") return [];
  const kind = historyPath ? change : record(change.kind);
  switch (kind?.type) {
    case "add":
      return [{ path, before: "", after: diff }];
    case "delete":
      return [{ path, before: diff, after: "" }];
    case "update": {
      const movePath = kind.move_path ?? kind.movePath;
      return [
        {
          path,
          patch: diff,
          ...(typeof movePath === "string" && movePath ? { movePath } : {}),
        },
      ];
    }
    default:
      return [{ path }];
  }
}

export function codexFileChanges(call: ToolCall): AgentFileChangeData[] {
  if (call.name !== "cli.fileChange") return [];
  const changes = record(call.input)?.changes;
  if (Array.isArray(changes))
    return changes.flatMap((change) => fileChange(change));
  // Rollouts keyed older file-change entries by their original path.
  const history = record(changes);
  return history
    ? Object.entries(history).flatMap(([path, change]) =>
        fileChange(change, path),
      )
    : [];
}

export function codexFileChangeStats(files: readonly AgentFileChangeData[]) {
  let added = 0;
  let removed = 0;
  for (const { patch, before, after } of files) {
    const diff = patch !== undefined
      ? unifiedLineDiff(patch, 0, 0)
      : before !== undefined && after !== undefined
        ? lineDiff(before, after, 1, 0, 0)
        : undefined;
    if (!diff) return undefined;
    added += diff.added;
    removed += diff.removed;
  }
  return added || removed ? `+${added} −${removed}` : undefined;
}
