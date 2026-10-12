/** Snap only after dragging past the normal width limits. */
export function rightRegionDragAction(requested: number, width: number) {
  if (requested <= Math.min(100, width * 0.15)) return "hide";
  if (requested >= width - Math.min(100, width * 0.15)) return "expand";
  return "resize";
}

export function rightRegionDragWidth(requested: number, width: number) {
  const action = rightRegionDragAction(requested, width);
  if (action === "hide") return 0;
  if (action === "expand") return Math.max(0, width - 8);
  const minimum = Math.min(280, width * 0.4);
  return Math.max(minimum, Math.min(width - 8, requested));
}
import { paneIds, type DockLayout, type DockRegion } from "./dock-layout";

export function visibleExpandedRegion(
  layout: DockLayout,
  expanded: DockRegion | null,
): DockRegion | null {
  return expanded &&
    layout.visible[expanded] &&
    paneIds(layout.regions[expanded]).some((id) => layout.paneTabs[id]?.length)
    ? expanded
    : null;
}
