import { describe, expect, it } from "vitest";
import {
  closeTabs,
  initialDockLayout,
  moveTabToRegion,
  openTab,
  paneForTab,
  paneIds,
  regionForPane,
  splitTab,
} from "../apps/desktop/src/renderer/src/features/panels/dock-layout";

describe("dock layout", () => {
  it("shows right and bottom regions at the same time and moves a tab", () => {
    let layout = openTab(initialDockLayout(), "browser");
    layout = openTab(layout, "terminal");
    layout = moveTabToRegion(layout, "terminal", "bottom");
    expect(layout.visible).toEqual({ right: true, bottom: true });
    expect(regionForPane(layout, paneForTab(layout, "browser")!)).toBe("right");
    expect(regionForPane(layout, paneForTab(layout, "terminal")!)).toBe(
      "bottom",
    );
    expect(layout.paneTabs["right-root"]).toEqual(["browser"]);
  });

  it("splits either region and collapses an empty group", () => {
    let layout = openTab(initialDockLayout(), "a");
    layout = openTab(layout, "b");
    layout = splitTab(layout, "b", "horizontal", "pane-2");
    expect(layout.regions.right?.kind).toBe("split");
    expect(paneIds(layout.regions.right)).toEqual(["right-root", "pane-2"]);
    layout = closeTabs(layout, ["b"]);
    expect(layout.regions.right).toEqual({ kind: "pane", id: "right-root" });
    expect(layout.paneTabs["right-root"]).toEqual(["a"]);
  });

  it("does not leave an empty bottom area after its last tab closes", () => {
    let layout = moveTabToRegion(
      openTab(initialDockLayout(), "a"),
      "a",
      "bottom",
    );
    layout = closeTabs(layout, ["a"]);
    expect(layout.regions.bottom).toBeNull();
    expect(layout.visible.bottom).toBe(false);
  });

  it("supports vertical splits in the bottom region and collapses a moved source", () => {
    let layout = openTab(initialDockLayout(), "right");
    layout = moveTabToRegion(openTab(layout, "bottom-a"), "bottom-a", "bottom");
    layout = openTab(layout, "bottom-b");
    layout = splitTab(layout, "bottom-b", "vertical", "bottom-second");
    expect(layout.regions.bottom?.kind).toBe("split");
    expect(paneIds(layout.regions.bottom)).toEqual([
      "bottom-root",
      "bottom-second",
    ]);
    layout = moveTabToRegion(layout, "bottom-b", "right");
    expect(layout.regions.bottom).toEqual({ kind: "pane", id: "bottom-root" });
    expect(layout.paneTabs["right-root"]).toEqual(["right", "bottom-b"]);
  });

  it("lets a single tab split into a second group with an empty launcher", () => {
    let layout = splitTab(
      openTab(initialDockLayout(), "only"),
      "only",
      "vertical",
      "second",
    );
    expect(paneIds(layout.regions.right)).toEqual(["right-root", "second"]);
    expect(layout.paneTabs["right-root"]).toEqual([]);
    layout = closeTabs(layout, ["only"]);
    expect(layout.regions.right).toEqual({ kind: "pane", id: "right-root" });
  });
});
