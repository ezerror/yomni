import {
  type ConversationExecutorDefinition,
  type DelegateDefinition,
  validConversationReporting,
} from "@yomni/contracts";

type Team = Pick<
  ConversationExecutorDefinition,
  "kind" | "members" | "reportsTo"
>;

/** Validate provider configuration before freezing it or deriving runtime authority. */
export function reportingManagers(
  team: Team,
  rootId?: string,
): ReadonlyMap<string, string> | undefined {
  const edges = team.reportsTo;
  if (edges === undefined) return undefined;
  const ids = team.members?.map(({ id }) => id) ?? [];
  if (
    team.kind !== "team" ||
    ids.length > 32 ||
    (rootId !== undefined && ids.includes(rootId)) ||
    !validConversationReporting(ids, edges)
  )
    throw new Error("Invalid team reporting relationships");
  return edges.length
    ? new Map(edges.map(({ memberId, managerId }) => [memberId, managerId]))
    : undefined;
}

export function directReports<T extends DelegateDefinition>(
  members: readonly T[],
  managers: ReadonlyMap<string, string> | undefined,
  managerId?: string,
): readonly T[] {
  return managers
    ? members.filter(({ id }) => managers.get(id) === managerId)
    : members;
}
