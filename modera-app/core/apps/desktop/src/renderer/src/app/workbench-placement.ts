import { useState } from "react";
import { insertSidebarEntry, type SidebarDropEdge } from "./sidebar-drag";

export const WORKBENCH_DRAG_TYPE = "application/x-modera-workbench";
export const WORKBENCH_PLACEMENT_KEY = "modera.sidebar.workbench-entries";

export function parseWorkbenchPlacement(value: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed)
      ? [
          ...new Set(
            parsed.filter(
              (id): id is string => typeof id === "string" && id.length > 0,
            ),
          ),
        ]
      : [];
  } catch {
    return [];
  }
}

export function moveWorkbenchEntry(
  ids: readonly string[],
  id: string,
  sidebar: boolean,
): string[] {
  if (sidebar) return ids.includes(id) ? [...ids] : [...ids, id];
  return ids.filter((entry) => entry !== id);
}

export function useWorkbenchPlacement() {
  const [ids, setIds] = useState(() =>
    parseWorkbenchPlacement(localStorage.getItem(WORKBENCH_PLACEMENT_KEY)),
  );
  return [
    ids,
    (
      id: string,
      sidebar: boolean,
      target?: string,
      edge: SidebarDropEdge = "before",
    ) => {
      setIds((previous) => {
        const moved = moveWorkbenchEntry(previous, id, sidebar);
        const next =
          sidebar && target
            ? insertSidebarEntry(moved, id, target, edge)
            : moved;
        localStorage.setItem(WORKBENCH_PLACEMENT_KEY, JSON.stringify(next));
        return next;
      });
    },
  ] as const;
}
