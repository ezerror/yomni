import { expect, it } from "vitest";
import { AgentLoop } from "../src/agent-loop";
import type {
  ModelRequest,
  ToolDefinition,
  AgentEvent,
} from "@anypal/contracts";
it("keeps full tool metadata for guidance and results while budgeting only the small wire surface", async () => {
  const requests: ModelRequest[] = [];
  let available: readonly string[] = [];
  const tool: ToolDefinition = {
    id: "lookup",
    title: "Lookup",
    description: "Detailed schema ".repeat(5000),
    requiredPermissions: [],
    inputSchema: {},
    contextCategory: "mcp",
  };
  const wire: ToolDefinition = {
    id: "discover",
    title: "Discover",
    description: "Find tools",
    requiredPermissions: [],
    inputSchema: {},
  };
  const loop = new AgentLoop({
    collectPromptSections: async (request) => {
      available = request.availableToolIds;
      return [];
    },
    executor: {
      definitions: () => [wire],
      catalog: () => [tool],
      title: () => "Lookup",
      execute: async () => "done",
      completedCall: () => undefined,
    },
    model: {
      async *stream(request) {
        requests.push(request);
        if (requests.length === 1)
          yield {
            type: "tool-call",
            id: "call",
            name: "lookup",
            input: {},
          } as const;
        else yield { type: "text-delta", text: "Finished" } as const;
        yield { type: "completed" } as const;
      },
    },
  });
  const events: AgentEvent[] = [];
  for await (const event of loop.run({
    sessionId: "s" as never,
    runId: "r" as never,
    messages: [],
    tools: [],
    signal: new AbortController().signal,
  }))
    events.push(event);
  expect(requests).toHaveLength(2);
  expect(
    requests.every(
      (request) =>
        request.tools.length === 1 && request.tools[0]?.id === "discover",
    ),
  ).toBe(true);
  expect(available).toContain("lookup");
  expect(events.find((event) => event.type === "tool-finished")).toMatchObject({
    message: { contextCategory: "mcp" },
  });
  expect(events.some((event) => event.type === "context-compacting")).toBe(
    false,
  );
});
