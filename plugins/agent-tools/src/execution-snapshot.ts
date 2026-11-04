import { isDeepStrictEqual } from "node:util";
import type { AgentToolsExecutionSnapshot } from "@anypal/contracts/agent-tools";

/** Fresh admission results determine the snapshot; unchanged metadata keeps its immutable identity. */
export function executionSnapshot(
  previous: AgentToolsExecutionSnapshot | undefined,
  current: AgentToolsExecutionSnapshot,
): AgentToolsExecutionSnapshot {
  if (previous && isDeepStrictEqual(previous, current)) return previous;
  return freezeMetadata(structuredClone(current));
}

function freezeMetadata<T>(value: T, seen = new WeakSet<object>()): T {
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value)) freezeMetadata(child, seen);
    Object.freeze(value);
  }
  return value;
}
