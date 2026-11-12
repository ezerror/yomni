import { describe, expect, it } from "vitest";
import {
  parseWorkbenchPlacement,
  moveWorkbenchEntry,
  resolveWorkbenchOrder,
} from "../src/application/workbench-placement";

describe("workbench navigation preferences", () => {
  it("keeps contributed navigation visible after restoring legacy rail preferences", () => {
    const available = ["workflow", "knowledge", "plugins", "connectors"];
    expect(resolveWorkbenchOrder([], available)).toEqual(available);
    expect(
      resolveWorkbenchOrder(
        ["plugins", "disabled-plugin", "workflow"],
        available,
      ),
    ).toEqual(["plugins", "workflow", "knowledge", "connectors"]);
    expect(resolveWorkbenchOrder(["workflow", "workflow"], available)).toEqual(
      available,
    );
  });
  it("recovers invalid storage without hiding navigation", () => {
    for (const value of [null, "broken", "{}", "false"]) {
      expect(parseWorkbenchPlacement(value)).toEqual([]);
    }
    expect(
      parseWorkbenchPlacement('["a",null,42,"","a","disabled-plugin"]'),
    ).toEqual(["a", "disabled-plugin"]);
  });
  it("appends moved entries and preserves dormant plugin preferences", () => {
    const saved = ["disabled-plugin", "a"];
    expect(moveWorkbenchEntry(saved, "plugins", true)).toEqual([
      "disabled-plugin",
      "a",
      "plugins",
    ]);
    expect(moveWorkbenchEntry(saved, "a", true)).toEqual(saved);
    expect(moveWorkbenchEntry(saved, "a", false)).toEqual(["disabled-plugin"]);
    expect(saved).toEqual(["disabled-plugin", "a"]);
  });
});
