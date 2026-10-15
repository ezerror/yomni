import { describe, expect, it } from "vitest";
import {
  rightRegionDragAction,
  rightRegionBounds,
  rightRegionDragWidth,
  visibleExpandedRegion,
  leftSidebarDragWidth,
  leftSidebarWidth,
} from "../apps/desktop/src/renderer/src/features/panels/dock-region-resize";
import {
  closeTabs,
  initialDockLayout,
  moveTabToRegion,
  openTab,
} from "../apps/desktop/src/renderer/src/features/panels/dock-layout";

describe("expanded region visibility", () => {
  it("restores the main content when an expanded panel is hidden", () => {
    const layout = openTab(initialDockLayout(), "browser");
    expect(visibleExpandedRegion(layout, "right")).toBe("right");
    expect(
      visibleExpandedRegion(
        { ...layout, visible: { ...layout.visible, right: false } },
        "right",
      ),
    ).toBeNull();
  });

  it("restores the main content after closing or moving the last expanded tab", () => {
    const layout = openTab(initialDockLayout(), "browser");
    expect(
      visibleExpandedRegion(closeTabs(layout, ["browser"]), "right"),
    ).toBeNull();
    const moved = moveTabToRegion(layout, "browser", "bottom");
    expect(visibleExpandedRegion(moved, "right")).toBeNull();
    expect(visibleExpandedRegion(moved, "bottom")).toBe("bottom");
    expect(
      visibleExpandedRegion(closeTabs(moved, ["browser"]), "bottom"),
    ).toBeNull();
  });

  it("ignores an expanded region whose dock tree has disappeared", () => {
    const layout = openTab(initialDockLayout(), "browser");
    expect(
      visibleExpandedRegion(
        { ...layout, regions: { right: null, bottom: null } },
        "right",
      ),
    ).toBeNull();
    expect(visibleExpandedRegion(layout, null)).toBeNull();
  });
});

describe("right region drag", () => {
  it("clamps the sidebar without overwriting its preferred width", () => {
    expect(leftSidebarWidth(NaN)).toBe(340);
    expect(leftSidebarWidth(700)).toBe(520);
    expect(leftSidebarWidth(400, 540)).toBe(300);
    expect(leftSidebarWidth(400, 1000)).toBe(400);
    expect(leftSidebarWidth(400, 400)).toBe(240);
    expect(leftSidebarDragWidth(120, 540)).toBe(0);
  });
  it("previews collapse and expansion before pointer release", () => {
    expect(rightRegionDragWidth(100, 1200)).toBe(0);
    expect(rightRegionDragWidth(240, 1200)).toBe(325);
    expect(rightRegionDragWidth(750, 1200)).toBe(750);
    expect(rightRegionDragWidth(1000, 1200)).toBe(942);
    expect(rightRegionDragWidth(600, 1200)).toBe(600);
  });
  it("holds the minimum until the hide threshold is crossed", () => {
    expect(rightRegionDragWidth(163, 1200)).toBe(325);
    expect(rightRegionDragWidth(325, 1200)).toBe(325);
    expect(rightRegionDragWidth(326, 1200)).toBe(326);
    expect(rightRegionDragWidth(163, 400)).toBe(325);
    expect(rightRegionDragWidth(162.5, 400)).toBe(0);
  });
  it("hides at the right edge and expands at the left edge", () => {
    expect(rightRegionDragAction(100, 1200)).toBe("hide");
    expect(rightRegionDragAction(-40, 1200)).toBe("hide");
    expect(rightRegionDragAction(1100, 1200)).toBe("expand");
    expect(rightRegionDragAction(1300, 1200)).toBe("expand");
    expect(rightRegionDragAction(181, 1200)).toBe("resize");
    expect(rightRegionDragAction(1066, 1200)).toBe("resize");
    expect(rightRegionDragAction(1067, 1200)).toBe("expand");
  });

  it("keeps a normal resize range in narrow windows", () => {
    expect(rightRegionDragAction(60, 400)).toBe("hide");
    expect(rightRegionDragAction(380, 400)).toBe("resize");
    expect(rightRegionDragAction(450, 400)).toBe("expand");
    expect(rightRegionDragAction(280, 400)).toBe("resize");
  });
  it("reserves main content space and scales the maximum on large screens", () => {
    expect(rightRegionBounds(1000)).toEqual({ minimum: 325, maximum: 742 });
    expect(rightRegionBounds(1200)).toEqual({ minimum: 325, maximum: 942 });
    expect(rightRegionBounds(2000)).toEqual({ minimum: 325, maximum: 1742 });
    expect(rightRegionBounds(400)).toEqual({ minimum: 325, maximum: 325 });
  });
  it("keeps 250px of conversation until the pointer reaches 125px", () => {
    expect(rightRegionDragWidth(942, 1200)).toBe(942);
    expect(rightRegionDragWidth(1066, 1200)).toBe(942);
    expect(rightRegionDragWidth(1067, 1200)).toBe(1192);
  });
  it("uses the measured left width and half-width collapse threshold", () => {
    expect(leftSidebarDragWidth(240)).toBe(240);
    expect(leftSidebarDragWidth(121)).toBe(240);
    expect(leftSidebarDragWidth(120)).toBe(0);
    expect(leftSidebarDragWidth(300)).toBe(300);
  });
});
