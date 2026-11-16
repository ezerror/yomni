import { describe, expect, it } from "vitest";
import {
  dissolveNavigationGroup,
  moveNavigationNode,
  parseNavigationLayout,
  resolveNavigationLayout,
  type NavigationLayout,
} from "../src/application/navigation-layout";

const entry = (id: string) => ({ kind: "entry" as const, id });
const group = (entries: string[], collapsed = false) => ({
  kind: "group" as const,
  id: "g",
  name: "Automation",
  collapsed,
  entries,
});
const fixture = (): NavigationLayout => ({
  top: [entry("plugins"), entry("workflow"), entry("tasks"), entry("dormant")],
  bottom: [],
});

describe("shared sidebar navigation layout", () => {
  it("migrates old ordering and adds newly published entries without hiding any", () => {
    const legacy = parseNavigationLayout(
      null,
      '["plugins","dormant","workflow"]',
    );
    expect(
      resolveNavigationLayout(legacy, ["workflow", "tasks", "plugins"]).top,
    ).toEqual([
      entry("plugins"),
      entry("dormant"),
      entry("workflow"),
      entry("tasks"),
    ]);
    for (const raw of ["bad", "{}", "false", "null"])
      expect(parseNavigationLayout(raw, '["workflow"]')).toEqual({
        top: [entry("workflow")],
        bottom: [],
      });
  });
  it("repairs duplicates and malformed saved nodes across both regions and groups", () => {
    const parsed = parseNavigationLayout(
      JSON.stringify({
        top: [
          entry("plugins"),
          group(["workflow", "workflow", "plugins", 5]),
          null,
        ],
        bottom: [group(["tasks"]), entry("workflow"), entry("tasks")],
      }),
    );
    expect(parsed).toEqual({
      top: [entry("plugins"), group(["workflow"])],
      bottom: [entry("tasks")],
    });
  });
  it("creates a group at the target position and leaves source data intact", () => {
    const original = fixture();
    const moved = moveNavigationNode(
      original,
      {
        source: entry("tasks"),
        zone: "top",
        target: entry("workflow"),
        position: "inside",
      },
      { id: "g", name: "Automation" },
    );
    expect(moved).toEqual({
      top: [entry("plugins"), group(["workflow", "tasks"]), entry("dormant")],
      bottom: [],
    });
    expect(original).toEqual(fixture());
  });
  it("moves groups between regions, preserves collapse and dormant contributions on reload", () => {
    const layout: NavigationLayout = {
      top: [entry("plugins"), group(["workflow", "dormant"], true)],
      bottom: [entry("tasks")],
    };
    const moved = moveNavigationNode(layout, {
      source: { kind: "group", id: "g" },
      zone: "bottom",
      target: entry("tasks"),
      position: "before",
    });
    expect(moved.bottom).toEqual([
      group(["workflow", "dormant"], true),
      entry("tasks"),
    ]);
    const restored = resolveNavigationLayout(
      parseNavigationLayout(JSON.stringify(moved)),
      ["workflow", "tasks", "plugins", "new-plugin"],
    );
    expect(restored.bottom).toEqual(moved.bottom);
    expect(restored.top).toEqual([entry("plugins"), entry("new-plugin")]);
  });
  it("joins, reorders and extracts children, removing only empty groups", () => {
    const initial: NavigationLayout = {
      top: [group(["workflow", "tasks"])],
      bottom: [entry("plugins")],
    };
    const joined = moveNavigationNode(initial, {
      source: entry("plugins"),
      zone: "top",
      target: { kind: "group", id: "g" },
      position: "inside",
    });
    expect(joined.top).toEqual([group(["workflow", "tasks", "plugins"])]);
    const sorted = moveNavigationNode(joined, {
      source: entry("plugins"),
      zone: "top",
      target: entry("workflow"),
      position: "before",
    });
    expect(sorted.top).toEqual([group(["plugins", "workflow", "tasks"])]);
    let extracted = sorted;
    for (const id of ["workflow", "tasks", "plugins"])
      extracted = moveNavigationNode(extracted, {
        source: entry(id),
        zone: "bottom",
        position: "after",
      });
    expect(extracted).toEqual({
      top: [],
      bottom: [entry("workflow"), entry("tasks"), entry("plugins")],
    });
  });
  it("dissolves a bottom group in place without losing dormant entries", () => {
    expect(
      dissolveNavigationGroup(
        { top: [], bottom: [entry("plugins"), group(["workflow", "dormant"])] },
        "g",
      ),
    ).toEqual({
      top: [],
      bottom: [entry("plugins"), entry("workflow"), entry("dormant")],
    });
  });
  it("ignores stale targets, unknown sources, self drops and nested group attempts", () => {
    const initial: NavigationLayout = {
      top: [group(["workflow"])],
      bottom: [],
    };
    for (const drop of [
      {
        source: entry("missing"),
        zone: "top" as const,
        position: "after" as const,
      },
      {
        source: entry("workflow"),
        target: entry("missing"),
        zone: "top" as const,
        position: "after" as const,
      },
      {
        source: entry("workflow"),
        target: entry("workflow"),
        zone: "top" as const,
        position: "inside" as const,
      },
      {
        source: { kind: "group" as const, id: "g" },
        target: entry("workflow"),
        zone: "top" as const,
        position: "after" as const,
      },
    ])
      expect(moveNavigationNode(initial, drop)).toBe(initial);
  });
});
