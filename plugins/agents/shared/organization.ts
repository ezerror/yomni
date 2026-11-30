export interface AgentReportingEdge {
  readonly memberId: string;
  readonly managerId: string;
}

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

export function validTeamReportsTo(
  members: readonly string[],
  reportsTo: unknown,
): boolean {
  if (!Array.isArray(reportsTo) || reportsTo.length > members.length)
    return false;
  const memberIds = new Set(members);
  const managers = new Map<string, string>();
  for (const edge of reportsTo) {
    if (
      !edge ||
      typeof edge !== "object" ||
      Array.isArray(edge) ||
      Object.keys(edge).length !== 2 ||
      !Object.hasOwn(edge, "memberId") ||
      !Object.hasOwn(edge, "managerId") ||
      !memberIds.has(edge.memberId) ||
      !memberIds.has(edge.managerId) ||
      managers.has(edge.memberId)
    )
      return false;
    managers.set(edge.memberId, edge.managerId);
  }
  return [...managers].every(
    ([memberId, managerId]) => !wouldCreateCycle(managers, memberId, managerId),
  );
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
