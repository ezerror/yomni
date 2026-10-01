import { describe, expect, it } from "vitest";
import { keysToClose } from "../apps/desktop/src/renderer/src/features/panels/panel-tab-operations";

describe("panel tab context actions", () => {
  const tabs = ["a", "b", "c", "d"];
  it("closes only tabs to the left or right of the clicked tab", () => {
    expect([...keysToClose(tabs, "b", "left")]).toEqual(["a"]);
    expect([...keysToClose(tabs, "b", "right")]).toEqual(["c", "d"]);
  });
  it("does not close anything for an unknown tab", () => {
    expect(keysToClose(tabs, "missing", "left").size).toBe(0);
  });
});
