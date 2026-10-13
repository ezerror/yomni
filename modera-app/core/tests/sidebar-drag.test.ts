import { expect, it } from "vitest";
import {
  insertSidebarEntry,
  sidebarDropEdge,
} from "../apps/desktop/src/renderer/src/app/sidebar-drag";

it("uses the visible half-row marker for both directions and new entries", () => {
  const ids = ["a", "b", "c"];
  expect(insertSidebarEntry(ids, "a", "c", "before")).toEqual(["b", "a", "c"]);
  expect(insertSidebarEntry(ids, "a", "c", "after")).toEqual(["b", "c", "a"]);
  expect(insertSidebarEntry(ids, "c", "a", "before")).toEqual(["c", "a", "b"]);
  expect(insertSidebarEntry(ids, "new", "b", "after")).toEqual([
    "a",
    "b",
    "new",
    "c",
  ]);
  expect(insertSidebarEntry(ids, "a", "a", "after")).toEqual(ids);
  expect(insertSidebarEntry(ids, "a", "unknown", "after")).toEqual(ids);
  expect(ids).toEqual(["a", "b", "c"]);
  expect(sidebarDropEdge(115, { top: 100, height: 32 })).toBe("before");
  expect(sidebarDropEdge(116, { top: 100, height: 32 })).toBe("after");
});
