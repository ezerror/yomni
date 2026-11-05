import { describe, expect, it } from "vitest";
import {
  rightRegionDragAction,
  rightRegionBounds,
  rightRegionDragWidth,
  visibleExpandedRegion,
  leftSidebarDragWidth,
  leftSidebarWidth,
} from "../src/features/panels/dock-region-resize";
import {
  closeTabs,
  initialDockLayout,
  moveTabToRegion,
  openTab,
  showRegion,
} from "../src/features/panels/dock-layout";

describe("expanded region visibility", () => {
  it("keeps an explicitly expanded empty launcher visible", () => {
    const layout = showRegion(initialDockLayout(), "right");
    expect(visibleExpandedRegion(layout, "right")).toBe("right");
  });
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
    const layout = {
      ...openTab(initialDockLayout(), "browser"),
      expandedRegion: "right" as const,
    };
    const closed = closeTabs(layout, ["browser"]);
    expect(
      visibleExpandedRegion(closed, closed.expandedRegion ?? null),
    ).toBeNull();
    const moved = moveTabToRegion(layout, "browser", "bottom");
    expect(
      visibleExpandedRegion(moved, moved.expandedRegion ?? null),
    ).toBeNull();
    expect(visibleExpandedRegion(moved, "bottom")).toBe("bottom");
    expect(
      visibleExpandedRegion(closeTabs(moved, ["browser"]), "bottom"),
    ).toBeNull();
  });

  it("keeps the region expanded while other tabs remain", () => {
    const layout = {
      ...openTab(openTab(initialDockLayout(), "browser"), "files"),
      expandedRegion: "right" as const,
    };
    const closed = closeTabs(layout, ["browser"]);
    expect(closed.expandedRegion).toBe("right");
    expect(visibleExpandedRegion(closed, closed.expandedRegion ?? null)).toBe(
      "right",
    );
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
  it("reserves 480px for the conversation when resizing either sidebar", () => {
    expect(leftSidebarWidth(NaN)).toBe(320);
    expect(leftSidebarWidth(700)).toBe(520);
    expect(leftSidebarWidth(400, 780)).toBe(300);
    expect(leftSidebarWidth(400, 1000)).toBe(400);
    expect(leftSidebarWidth(400, 400)).toBe(240);
    expect(rightRegionBounds(1000)).toEqual({ minimum: 325, maximum: 512 });
    expect(rightRegionBounds(1200)).toEqual({ minimum: 325, maximum: 712 });
    expect(rightRegionBounds(2000)).toEqual({ minimum: 325, maximum: 1512 });
  });
  it("shrinks the side panel first when both minimum widths cannot fit", () => {
    expect(rightRegionBounds(700)).toEqual({ minimum: 212, maximum: 212 });
    expect(rightRegionBounds(400)).toEqual({ minimum: 0, maximum: 0 });
    expect(rightRegionDragWidth(200, 700)).toBe(212);
    expect(rightRegionDragWidth(100, 400)).toBe(0);
  });
  it("holds the conversation minimum until a deliberate expansion overdrag", () => {
    expect(rightRegionDragWidth(712, 1200)).toBe(712);
    expect(rightRegionDragWidth(951, 1200)).toBe(712);
    expect(rightRegionDragAction(951, 1200)).toBe("resize");
    expect(rightRegionDragAction(952, 1200)).toBe("expand");
    expect(rightRegionDragWidth(952, 1200)).toBe(1200);
  });
  it("retains the half-width collapse threshold and normal resizing", () => {
    expect(rightRegionDragWidth(162.5, 1200)).toBe(0);
    expect(rightRegionDragWidth(163, 1200)).toBe(325);
    expect(rightRegionDragWidth(600, 1200)).toBe(600);
    expect(leftSidebarDragWidth(121)).toBe(240);
    expect(leftSidebarDragWidth(120)).toBe(0);
    expect(leftSidebarDragWidth(300)).toBe(300);
  });
});
