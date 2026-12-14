import { expect, it } from "vitest";
import {
  connectorActions,
  selectConnector,
  connectorTarget,
} from "../ui/features/chat/connector-actions";

it("keeps separate connectors and file references, replacing only the selected action", () => {
  const file = { providerId: "file", resourceId: "readme", title: "README" };
  const first = selectConnector([file], "alpha", "Notion");
  const both = selectConnector(first, "beta", "GitHub");
  const edited = selectConnector(both, "alpha", "Notion", "notion-search");
  expect(edited).toHaveLength(3);
  expect(edited[0]).toBe(file);
  expect(edited[2]).toBe(both[2]);
  expect(connectorTarget(edited[1]!)).toEqual({
    instance: "alpha",
    tool: "notion-search",
  });
  expect(selectConnector(edited, "alpha", "Notion")).toEqual(both);
  expect(connectorTarget(file)).toBeUndefined();
  expect(selectConnector(both, "gamma", "Notion")).toHaveLength(4);
});

it("keeps unknown actions readable and actions with the same translation distinct", () => {
  const tools = [
    "notion-search",
    "notion-fetch",
    "notion-readProject_notes",
    "notion-create-page",
    "notion-create-pages",
  ];
  const labels = connectorActions("Notion", tools, true).map(
    ({ label }) => label,
  );
  expect(labels.slice(0, 3)).toEqual([
    "搜索内容",
    "读取内容",
    "Read Project notes",
  ]);
  expect(new Set(labels).size).toBe(tools.length);
  expect(connectorActions("Notion", tools, false)[0]?.label).toBe("Search");
});
