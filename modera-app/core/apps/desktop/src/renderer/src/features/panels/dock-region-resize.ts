export function rightRegionBounds(width: number) {
  const minimum = Math.min(280, Math.max(0, width - 8));
  const maximum = Math.max(
    minimum,
    Math.min(Math.max(640, width * 0.6), width - 420 - 8),
  );
  return { minimum, maximum };
}

/** Leave a deliberate overdrag zone outside the usable panel sizes. */
export function rightRegionDragAction(requested: number, width: number) {
  const { minimum, maximum } = rightRegionBounds(width);
  if (requested <= Math.max(0, minimum - 100)) return "hide";
  if (requested >= Math.min(width - 8, maximum + 100)) return "expand";
  return "resize";
}

export function rightRegionDragWidth(requested: number, width: number) {
  const action = rightRegionDragAction(requested, width);
  if (action === "hide") return 0;
  if (action === "expand") return Math.max(0, width - 8);
  const { minimum, maximum } = rightRegionBounds(width);
  return Math.max(minimum, Math.min(maximum, requested));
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
