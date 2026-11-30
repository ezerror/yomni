import type { ConversationReportingEdge as AgentReportingEdge } from "@yomni/contracts";

export type { AgentReportingEdge };

function wouldCreateCycle(
  managers: ReadonlyMap<string, string>,
  memberId: string,
  managerId: string,
): boolean {
  const visited = new Set([memberId]);
  let current: string | undefined = managerId;
  while (current !== undefined) {
    if (visited.has(current)) return true;
    visited.add(current);
    current = managers.get(current);
  }
  return false;
}

export function availableManagers(
  members: readonly string[],
  reportsTo: readonly AgentReportingEdge[] | undefined,
  memberId: string,
): string[] {
  const managers = new Map(
    reportsTo?.map((edge) => [edge.memberId, edge.managerId]),
  );
  return members.filter((id) => !wouldCreateCycle(managers, memberId, id));
}

export function pruneReportsTo(
  members: readonly string[],
  reportsTo: readonly AgentReportingEdge[] | undefined,
): AgentReportingEdge[] {
  const memberIds = new Set(members);
  return (reportsTo ?? []).filter(
    ({ memberId, managerId }) =>
      memberIds.has(memberId) && memberIds.has(managerId),
  );
}
