import { describe, expect, it } from "vitest";
import {
  parseWorkbenchPlacement,
  moveWorkbenchEntry,
} from "../apps/desktop/src/renderer/src/app/workbench-placement";

describe("workbench navigation preferences", () => {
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
