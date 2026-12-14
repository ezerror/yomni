import { expect, it, vi } from "vitest";
import { connectorResourceId } from "@yomni/contracts/connectors-entry";
import type { ConnectorInstance } from "@yomni/contracts";
import { connectorMentions } from "../src/composer";

const instance: ConnectorInstance = {
  id: "wiki",
  name: "Wiki",
  source: { kind: "custom" },
  description: "",
  connectionType: "mcp",
  tools: ["wiki-read", "wiki-search"],
  enabled: true,
  state: "connected",
  configuredFields: [],
  fieldValues: {},
  removable: true,
};
const request = {
  locale: "en",
  query: "wiki",
  resourceId: connectorResourceId("wiki", "wiki-read"),
};
const context = { projectId: "project", sessionId: "chat" } as Parameters<
  NonNullable<ReturnType<typeof connectorMentions>["resolve"]>
>[1];

it("uses the scoped instance and exact tool when resolving a saved connector tag", async () => {
  const list = vi.fn(async () => [instance]);
  const source = connectorMentions({ list });
  const search = await source.search!(request, context);
  expect(search.items[0]?.id).toBe(connectorResourceId("wiki"));
  const explicit = await source.resolve!(request, context);
  expect(explicit.text).toContain("Wiki / wiki-read");
  const auto = await source.resolve!(
    { ...request, resourceId: search.items[0]!.id },
    context,
  );
  expect(auto.text).toContain("Wiki");
  expect(auto.text).not.toContain("wiki-read");
  expect(list).toHaveBeenCalledWith({
    projectId: "project",
    sessionId: "chat",
  });
});

it.each([
  { id: "other" },
  { enabled: false },
  { state: "error" as const },
  { tools: ["wiki-search"] },
  { authState: "signed-out" as const },
])("rejects stale or unavailable choices %o", async (change) => {
  const source = connectorMentions({
    list: async () => [{ ...instance, ...change }],
  });
  await expect(source.resolve!(request, context)).rejects.toThrow(/connection/);
});
