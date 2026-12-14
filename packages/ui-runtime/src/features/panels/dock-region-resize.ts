import {
  regionForPane,
  visibleExpandedPane,
  type DockLayout,
  type DockRegion,
} from "./dock-layout";

// One integrated desktop sidebar; collapse restores the compact navigation rail.
export const LEFT_SIDEBAR_MIN_WIDTH = 290;
export const LEFT_SIDEBAR_DEFAULT_WIDTH = 290;
export const LEFT_SIDEBAR_MAX_WIDTH = 520;
export const RIGHT_PANEL_MIN_WIDTH = 325;
export const MAIN_CONTENT_MIN_WIDTH = 480;
export const LEFT_SIDEBAR_COLLAPSE_WIDTH = LEFT_SIDEBAR_MIN_WIDTH + MAIN_CONTENT_MIN_WIDTH;
export const PANEL_RESIZER_WIDTH = 8;
const COMPACT_MAIN_CONTENT_MIN_WIDTH = 320;
const MIN_SPLIT_WIDTH =
  COMPACT_MAIN_CONTENT_MIN_WIDTH + RIGHT_PANEL_MIN_WIDTH + PANEL_RESIZER_WIDTH;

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
  if (!rightRegionFits(width)) return { minimum: 0, maximum: 0 };
  return {
    minimum: RIGHT_PANEL_MIN_WIDTH,
    maximum: Math.max(
      RIGHT_PANEL_MIN_WIDTH,
      width - MAIN_CONTENT_MIN_WIDTH - PANEL_RESIZER_WIDTH,
    ),
  };
}

export function rightRegionFits(width: number) {
  return width >= MIN_SPLIT_WIDTH;
}

/** Adapt the current view without persisting viewport-driven layout changes. */
export function responsiveDockLayout(
  layout: DockLayout,
  { canSplit, rightVisible }: { canSplit: boolean; rightVisible: boolean },
): DockLayout {
  const view = {
    ...layout,
    visible: { ...layout.visible, right: rightVisible },
  };
  if (!rightVisible || !view.regions.right || canSplit) return view;
  const expandedPane = visibleExpandedPane(view);
  const expanded = expandedPane
    ? regionForPane(view, expandedPane)
    : visibleExpandedRegion(view, view.expandedRegion ?? null);
  if (expanded === "right") return view;
  if (
    expanded === "bottom" ||
    (view.visible.bottom && regionForPane(view, view.focusedPane) === "bottom")
  )
    return { ...view, visible: { ...view.visible, right: false } };
  return { ...view, expandedRegion: "right" };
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
  if (action === "expand") return Math.max(0, width);
  const { minimum, maximum } = rightRegionBounds(width);
  return Math.max(minimum, Math.min(maximum, requested));
}

export function visibleExpandedRegion(
  layout: DockLayout,
  expanded: DockRegion | null,
): DockRegion | null {
  return expanded && layout.visible[expanded] && layout.regions[expanded]
    ? expanded
    : null;
}
