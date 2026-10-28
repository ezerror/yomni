// Content sidebar width measured from the Codex runtime; the 52px rail is separate.
export const LEFT_SIDEBAR_MIN_WIDTH = 240;
export const LEFT_SIDEBAR_DEFAULT_WIDTH = 320;
export const LEFT_SIDEBAR_MAX_WIDTH = 520;
export const RIGHT_PANEL_MIN_WIDTH = 325;
export const MAIN_CONTENT_MIN_WIDTH = 480;
export const PANEL_RESIZER_WIDTH = 8;

export function leftSidebarWidth(requested: number, available = Infinity) {
  return Math.max(
    LEFT_SIDEBAR_MIN_WIDTH,
    Math.min(
      Number.isFinite(requested) ? requested : LEFT_SIDEBAR_DEFAULT_WIDTH,
      LEFT_SIDEBAR_MAX_WIDTH,
      available - MAIN_CONTENT_MIN_WIDTH,
    ),
  );
}

export function leftSidebarDragWidth(requested: number, available = Infinity) {
  return requested <= LEFT_SIDEBAR_MIN_WIDTH / 2
    ? 0
    : leftSidebarWidth(requested, available);
}

export function rightRegionBounds(width: number) {
  const minimum = Math.min(
    RIGHT_PANEL_MIN_WIDTH,
    Math.max(0, width - MAIN_CONTENT_MIN_WIDTH - PANEL_RESIZER_WIDTH),
  );
  const maximum = Math.max(
    minimum,
    width - MAIN_CONTENT_MIN_WIDTH - PANEL_RESIZER_WIDTH,
  );
  return { minimum, maximum };
}

/** Leave a deliberate overdrag zone outside the usable panel sizes. */
export function rightRegionDragAction(requested: number, width: number) {
  const { minimum, maximum } = rightRegionBounds(width);
  if (requested <= minimum / 2) return "hide";
  if (requested >= maximum + MAIN_CONTENT_MIN_WIDTH / 2) return "expand";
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
