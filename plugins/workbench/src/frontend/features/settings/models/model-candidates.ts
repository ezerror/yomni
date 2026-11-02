/** Refresh discovery without losing selected or explicitly entered IDs. */
export function refreshedModelCandidates(
  discovered: readonly string[],
  selected: readonly string[],
  manual: readonly string[],
): string[] {
  return [...new Set([...discovered, ...selected, ...manual])];
}
