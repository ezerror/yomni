import { describe, expect, it } from "vitest";
import {
  rightRegionDragAction,
  rightRegionBounds,
  rightRegionDragWidth,
  visibleExpandedRegion,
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
  it("previews collapse and expansion before pointer release", () => {
    expect(rightRegionDragWidth(100, 1200)).toBe(0);
    expect(rightRegionDragWidth(240, 1200)).toBe(280);
    expect(rightRegionDragWidth(750, 1200)).toBe(720);
    expect(rightRegionDragWidth(1100, 1200)).toBe(1192);
    expect(rightRegionDragWidth(600, 1200)).toBe(600);
  });
  it("holds the minimum until the hide threshold is crossed", () => {
    expect(rightRegionDragWidth(181, 1200)).toBe(280);
    expect(rightRegionDragWidth(280, 1200)).toBe(280);
    expect(rightRegionDragWidth(281, 1200)).toBe(281);
    expect(rightRegionDragWidth(181, 400)).toBe(280);
    expect(rightRegionDragWidth(180, 400)).toBe(0);
  });
  it("hides at the right edge and expands at the left edge", () => {
    expect(rightRegionDragAction(100, 1200)).toBe("hide");
    expect(rightRegionDragAction(-40, 1200)).toBe("hide");
    expect(rightRegionDragAction(1100, 1200)).toBe("expand");
    expect(rightRegionDragAction(1300, 1200)).toBe("expand");
    expect(rightRegionDragAction(181, 1200)).toBe("resize");
    expect(rightRegionDragAction(819, 1200)).toBe("resize");
    expect(rightRegionDragAction(820, 1200)).toBe("expand");
  });

  it("keeps a normal resize range in narrow windows", () => {
    expect(rightRegionDragAction(60, 400)).toBe("hide");
    expect(rightRegionDragAction(380, 400)).toBe("expand");
    expect(rightRegionDragAction(280, 400)).toBe("resize");
  });
  it("reserves main content space and scales the maximum on large screens", () => {
    expect(rightRegionBounds(1000)).toEqual({ minimum: 280, maximum: 572 });
    expect(rightRegionBounds(1200)).toEqual({ minimum: 280, maximum: 720 });
    expect(rightRegionBounds(2000)).toEqual({ minimum: 280, maximum: 1200 });
    expect(rightRegionBounds(400)).toEqual({ minimum: 280, maximum: 280 });
  });
});
