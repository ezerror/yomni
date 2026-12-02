import type { ToolPresentation } from "@yomni/contracts";

type GroupCategory = "command" | "terminal" | "file" | "edit" | "search" | "other";

export function toolGroupCounts(
  entries: readonly {
    definition?: { presentation?: Pick<ToolPresentation, "kind"> | undefined } | undefined;
    cli?: { icon: ToolPresentation["icon"] } | undefined;
  }[],
): ReadonlyMap<GroupCategory, number> {
  const counts = new Map<GroupCategory, number>();
  for (const { definition, cli } of entries) {
    const kind = definition?.presentation?.kind;
    let category: GroupCategory = "other";
    if (cli?.icon === "terminal") category = "command";
    else if (kind === "terminal") category = "terminal";
    else if (kind === "edit" || cli?.icon === "edit") category = "edit";
    else if (kind === "file" || cli?.icon === "file") category = "file";
    else if (kind === "search" || cli?.icon === "search") category = "search";
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return counts;
}
