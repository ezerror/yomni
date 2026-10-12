// Reference screenshot measurements converted from 150% display scaling.
export const LEFT_SIDEBAR_MIN_WIDTH = 238;
export const RIGHT_PANEL_MIN_WIDTH = 323;
export const MAIN_CONTENT_MIN_WIDTH = 100;
export const PANEL_RESIZER_WIDTH = 8;

export function leftSidebarDragWidth(requested: number) {
  return requested <= LEFT_SIDEBAR_MIN_WIDTH / 2
    ? 0
    : Math.max(LEFT_SIDEBAR_MIN_WIDTH, Math.min(420, requested));
}

export function rightRegionBounds(width: number) {
  const minimum = Math.min(
    RIGHT_PANEL_MIN_WIDTH,
    Math.max(0, width - PANEL_RESIZER_WIDTH),
  );
  const maximum = Math.max(
    minimum,
    width - MAIN_CONTENT_MIN_WIDTH - PANEL_RESIZER_WIDTH,
  );
  return { minimum, maximum };
}

/** Leave a deliberate overdrag zone outside the usable panel sizes. */
export function rightRegionDragAction(requested: number, width: number) {
  const { minimum } = rightRegionBounds(width);
  if (requested <= minimum / 2) return "hide";
  if (requested >= width - PANEL_RESIZER_WIDTH - MAIN_CONTENT_MIN_WIDTH / 2)
    return "expand";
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
