/** Snap only after dragging past the normal width limits. */
export function rightRegionDragAction(requested: number, width: number) {
  if (requested <= Math.min(100, width * 0.15)) return "hide";
  if (requested >= width - Math.min(100, width * 0.15)) return "expand";
  return "resize";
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
