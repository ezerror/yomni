import { describe, expect, it } from "vitest";
import {
  closeTabs,
  initialDockLayout,
  moveTabToRegion,
  openTab,
  splitTab,
  topRightPane,
  visibleExpandedPane,
} from "../apps/desktop/src/renderer/src/features/panels/dock-layout";

describe("panel group layout", () => {
  const splitLayout = () => {
    let layout = openTab(initialDockLayout(), "browser");
    layout = openTab(layout, "terminal");
    return splitTab(layout, "terminal", "horizontal", "terminal-pane");
  };

  it("selects the upper right leaf through nested splits", () => {
    const layout = splitLayout();
    const upperRight = topRightPane(layout.regions.right);
    const nested = splitTab(
      openTab(layout, "review"),
      "review",
      "vertical",
      "lower-pane",
    );
    expect(topRightPane(nested.regions.right)).toBe(upperRight);
    expect(topRightPane(null)).toBeUndefined();
  });

  it("keeps the group expanded when closing its active tab selects another tab", () => {
    const layout = openTab(openTab(initialDockLayout(), "browser"), "terminal");
    const pane = topRightPane(layout.regions.right)!;
    const expanded = { ...layout, expandedPane: pane };
    const remaining = closeTabs(expanded, ["terminal"]);
    expect(remaining.activeTabs[pane]).toBe("browser");
    expect(visibleExpandedPane(remaining)).toBe(pane);
    expect(visibleExpandedPane(closeTabs(remaining, ["browser"]))).toBeNull();
  });
  it("stops expansion when its group is closed, hidden or has no valid selection", () => {
    const layout = splitLayout();
    const pane = topRightPane(layout.regions.right)!;
    const expanded = { ...layout, expandedPane: pane };
    expect(
      visibleExpandedPane(closeTabs(expanded, [expanded.activeTabs[pane]!])),
    ).toBeNull();
    expect(
      visibleExpandedPane({
        ...expanded,
        visible: { ...expanded.visible, right: false },
      }),
    ).toBeNull();
    expect(
      visibleExpandedPane({
        ...expanded,
        activeTabs: { ...expanded.activeTabs, [pane]: "missing" },
      }),
    ).toBeNull();
    const bottom = moveTabToRegion(layout, "terminal", "bottom");
    expect(
      visibleExpandedPane({
        ...bottom,
        expandedPane: topRightPane(bottom.regions.bottom)!,
      }),
    ).toBe(topRightPane(bottom.regions.bottom));
  });
});
