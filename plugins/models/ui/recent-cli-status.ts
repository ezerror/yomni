import type { AgentConnection, ConnectionInspection } from "@yomni/contracts";

// Saved metadata intentionally omits transient reset offers, including retry
// actions. Only skip an automatic inspection if this exact client has already
// observed a ready result with no action for the same saved status.
const observed = new WeakMap<object, { id: string; executable: string; at: number }>();

export function rememberCliStatus(
  client: object,
  connection: AgentConnection,
  result: ConnectionInspection,
) {
  const status = result.status;
  if (!result.resetOffer && status?.state === "ready" && status.resetCredits?.availableCount === 0) {
    observed.set(client, { id: connection.id, executable: connection.executable, at: status.observedAt });
  } else {
    observed.delete(client);
  }
}

export function recentlyInspected(client: object, connection: AgentConnection, now: number) {
  const last = observed.get(client);
  const status = connection.inspection?.status;
  return !!last && last.id === connection.id && last.executable === connection.executable &&
    status?.state === "ready" && status.resetCredits?.availableCount === 0 &&
    status.observedAt === last.at && now >= last.at && now - last.at < 60_000 &&
    status.windows.every(window => !window.resetsAt || window.resetsAt > now);
}
