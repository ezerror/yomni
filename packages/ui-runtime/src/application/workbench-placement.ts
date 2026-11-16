import { useState } from "react";
import { insertSidebarEntry, type SidebarDropEdge } from "./sidebar-drag";

export const WORKBENCH_DRAG_TYPE = "application/x-yomni-workbench";
export const WORKBENCH_PLACEMENT_KEY = "yomni.sidebar.workbench-entries";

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

/** Keep saved order while including newly contributed navigation entries. */
export function resolveWorkbenchOrder(
  saved: readonly string[],
  available: readonly string[],
): string[] {
  const known = new Set(available);
  return [...new Set([...saved.filter((id) => known.has(id)), ...available])];
}

export function useWorkbenchPlacement(available?: readonly string[]) {
  const [ids, setIds] = useState(() =>
    parseWorkbenchPlacement(localStorage.getItem(WORKBENCH_PLACEMENT_KEY)),
  );
  return [
    available ? resolveWorkbenchOrder(ids, available) : ids,
    (
      id: string,
      sidebar: boolean,
      target?: string,
      edge: SidebarDropEdge = "before",
    ) => {
      setIds((previous) => {
        const current = available
          ? [...new Set([...previous, ...available])]
          : previous;
        const moved = moveWorkbenchEntry(current, id, sidebar);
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
