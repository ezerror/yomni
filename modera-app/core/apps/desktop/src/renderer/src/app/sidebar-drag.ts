export type SidebarDropEdge = "before" | "after";

export function projectDropIntent(
  clientY: number,
  rect: { top: number; height: number },
): SidebarDropEdge | "group" {
  const position = (clientY - rect.top) / rect.height;
  return position < 0.25 ? "before" : position > 0.75 ? "after" : "group";
}

export function sidebarDropEdge(
  clientY: number,
  rect: { top: number; height: number },
): SidebarDropEdge {
  return clientY < rect.top + rect.height / 2 ? "before" : "after";
}

export function insertSidebarEntry<T extends string>(
  ids: readonly T[],
  source: T,
  target: T,
  edge: SidebarDropEdge,
): T[] {
  if (source === target || !ids.includes(target)) return [...ids];
  const next = ids.filter((id) => id !== source);
  next.splice(next.indexOf(target) + (edge === "after" ? 1 : 0), 0, source);
  return next;
}
