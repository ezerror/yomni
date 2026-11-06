export { resolveBundleMembers } from "@anypal/contracts";

export interface BundleSelections {
  claims: Record<string, string[]>;
  /** The independent selection to restore after the last bundle releases a member. */
  baselines: Record<string, boolean>;
}

export function planBundleSelection(
  state: BundleSelections,
  bundle: string,
  members: readonly string[],
  enabled: boolean,
  current: (id: string) => boolean,
) {
  const next = structuredClone(state);
  const previous = next.claims[bundle] ?? [];
  if (enabled) next.claims[bundle] = [...new Set(members)];
  else delete next.claims[bundle];
  const changes = new Map<string, boolean>();
  for (const id of previous.filter((id) => !enabled || !members.includes(id))) {
    if (Object.values(next.claims).some((ids) => ids.includes(id))) continue;
    changes.set(id, next.baselines[id] ?? current(id));
    delete next.baselines[id];
  }
  if (enabled)
    for (const id of members) {
      next.baselines[id] ??= current(id);
      changes.set(id, true);
    }
  return { state: next, changes };
}
