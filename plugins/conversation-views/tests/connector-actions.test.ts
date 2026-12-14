import { expect, it } from "vitest";
import {
  connectorActions,
  connectorDraft,
} from "../ui/features/chat/connector-actions";

it("stages the service without defaulting to the first operation and preserves the draft", () => {
  const original = "整理\n会议要点";
  const draft = connectorDraft(original, "Notion", true);
  expect(draft).toBe("使用「Notion」：" + original);
  expect(connectorDraft(draft, "Notion", true)).toBe(draft);
  const explicit = connectorDraft(draft, "Notion", true, "搜索内容");
  expect(explicit).toBe("使用「Notion / 搜索内容」：" + original);
  expect(
    connectorDraft(explicit, "Notion", true, "读取内容", ["搜索内容"]),
  ).toBe("使用「Notion / 读取内容」：" + original);
  expect(connectorDraft("summarize", "Wiki", false)).toBe(
    "Use “Wiki”: summarize",
  );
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
