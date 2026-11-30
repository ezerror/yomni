import { describe, expect, it } from "vitest";
import {
  rightRegionDragAction,
  rightRegionBounds,
  rightRegionDragWidth,
  responsiveDockLayout,
  visibleExpandedRegion,
  leftSidebarDragWidth,
  leftSidebarWidth,
} from "../src/features/panels/dock-region-resize";
import {
  closeTabs,
  initialDockLayout,
  moveTabToRegion,
  openTab,
  focusPane,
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

describe("compact dock presentation", () => {
  const compact = { canSplit: false, rightVisible: true };

  it("opens the right region across the workspace and restores the saved split when space returns", () => {
    const layout = {
      ...openTab(initialDockLayout(), "browser"),
      rightRatio: 0.46,
    };
    expect(responsiveDockLayout(layout, compact)).toMatchObject({
      expandedRegion: "right",
      rightRatio: 0.46,
    });
    expect(responsiveDockLayout(layout, { ...compact, canSplit: true })).toEqual(
      layout,
    );
    expect(
      responsiveDockLayout(layout, { ...compact, rightVisible: false }).visible
        .right,
    ).toBe(false);
  });

  it("shows the bottom drawer when focused and keeps explicit panel maximization", () => {
    const initial = openTab(openTab(initialDockLayout(), "files"), "terminal");
    const layout = moveTabToRegion(initial, "terminal", "bottom");
    const bottom = focusPane(layout, "bottom-root");
    expect(responsiveDockLayout(bottom, compact).visible).toEqual({
      right: false,
      bottom: true,
    });
    const right = focusPane(bottom, "right-root");
    expect(responsiveDockLayout(right, compact).expandedRegion).toBe("right");
    const expanded = { ...bottom, expandedPane: "right-root" };
    expect(responsiveDockLayout(expanded, compact)).toEqual(expanded);
    const expandedBottom = { ...right, expandedRegion: "bottom" as const };
    expect(responsiveDockLayout(expandedBottom, compact)).toMatchObject({
      visible: { right: false, bottom: true },
      expandedRegion: "bottom",
    });
  });
});

describe("right region drag", () => {
  it("reserves 480px for the conversation when resizing either sidebar", () => {
    expect(leftSidebarWidth(NaN)).toBe(232);
    expect(leftSidebarWidth(700)).toBe(520);
    expect(leftSidebarWidth(400, 780)).toBe(300);
    expect(leftSidebarWidth(400, 1000)).toBe(400);
    expect(leftSidebarWidth(400, 400)).toBe(200);
    expect(rightRegionBounds(1000)).toEqual({ minimum: 325, maximum: 512 });
    expect(rightRegionBounds(1200)).toEqual({ minimum: 325, maximum: 712 });
    expect(rightRegionBounds(2000)).toEqual({ minimum: 325, maximum: 1512 });
  });
  it("uses the compact conversation width before switching to a single region", () => {
    expect(rightRegionBounds(700)).toEqual({ minimum: 325, maximum: 325 });
    expect(rightRegionBounds(653)).toEqual({ minimum: 325, maximum: 325 });
    expect(rightRegionBounds(652)).toEqual({ minimum: 0, maximum: 0 });
    expect(rightRegionDragWidth(200, 700)).toBe(325);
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
    expect(leftSidebarDragWidth(101)).toBe(200);
    expect(leftSidebarDragWidth(100)).toBe(0);
    expect(leftSidebarDragWidth(300)).toBe(300);
  });
});
