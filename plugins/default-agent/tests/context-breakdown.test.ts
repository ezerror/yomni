import { expect, it } from "vitest";
import {
  apportionContextTokens,
  type ChatMessage,
  type ToolDefinition,
  type AgentEvent,
  type RunId,
  type SessionId,
} from "@anypal/contracts";
import { estimateContextBreakdown } from "../src/context-breakdown";
import { estimateContext, applyCheckpoint } from "../src/context-manager";
import { AgentLoop } from "../src/agent-loop";

const message = (
  role: ChatMessage["role"],
  content: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id: role + content,
  role,
  content,
  createdAt: new Date(0).toISOString(),
  ...extra,
});
const tool = (
  id: string,
  contextCategory?: ToolDefinition["contextCategory"],
): ToolDefinition => ({
  id,
  title: id,
  description: "Description " + id,
  inputSchema: { type: "object" },
  requiredPermissions: [],
  ...(contextCategory ? { contextCategory } : {}),
});

it("partitions the exact prepared-request estimate and excludes presentation metadata from token cost", () => {
  const messages = [
    message("system", "base\nproject"),
    message("user", "中文question"),
    message("assistant", "answer", {
      thinking: "reason",
      modelBlocks: [{ type: "text", text: "native" }],
    }),
    message("tool", "Skill body", {
      contextCategory: "skills",
      images: [{ mimeType: "image/png", data: "abc" }],
    }),
    message("tool", "normal result"),
  ];
  const tools = [
    tool("normal"),
    tool("external", "mcp"),
    tool("skill", "skills"),
    tool("agent", "agents"),
  ];
  const result = estimateContextBreakdown(messages, tools, [
    { owner: "provider", id: "base", kind: "base", text: "base" },
    { owner: "any", id: "project", kind: "project", text: "project" },
  ]);
  expect(result.estimatedTokens).toBe(estimateContext(messages, tools));
  expect(result.parts.reduce((sum, p) => sum + p.tokens, 0)).toBe(
    result.estimatedTokens,
  );
  expect(result.parts.map((p) => p.category)).toEqual(
    expect.arrayContaining([
      "system",
      "project",
      "user",
      "assistant",
      "skills",
      "tool-results",
      "tools",
      "mcp",
      "agents",
    ]),
  );
  expect(
    estimateContext(
      messages.map(({ contextCategory: _, ...m }) => m),
      tools.map(({ contextCategory: _, ...t }) => t),
    ),
  ).toBe(result.estimatedTokens);
});

it("counts only retained history after a checkpoint and does not infer MCP from a name", () => {
  const raw = [
    message("system", "policy"),
    message("user", "old"),
    message("assistant", "large ".repeat(400)),
    message("user", "new"),
  ];
  const retained = applyCheckpoint(raw, {
    version: 1,
    throughMessageId: raw[2]!.id,
    summary: "Short summary",
    createdAt: new Date(0).toISOString(),
  });
  const result = estimateContextBreakdown(retained, [
    tool("mcp_looks_external"),
  ]);
  expect(result.estimatedTokens).toBe(
    estimateContext(retained, [tool("mcp_looks_external")]),
  );
  expect(result.estimatedTokens).toBeLessThan(estimateContext(raw));
  expect(result.parts.some((p) => p.category === "mcp")).toBe(false);
});

it("attributes repeated prompt text to distinct declared blocks without overlapping base policy", () => {
  const result = estimateContextBreakdown(
    [message("system", "same\n\nsame\n\nsame")],
    [],
    [
      { owner: "a", id: "base", kind: "base", text: "same" },
      { owner: "b", id: "project", kind: "project", text: "same" },
      {
        owner: "c",
        id: "skill",
        kind: "guidance",
        contextCategory: "skills",
        text: "same",
      },
    ],
  );
  expect(
    result.parts.find((p) => p.category === "project")?.tokens,
  ).toBeGreaterThan(0);
  expect(
    result.parts.find((p) => p.category === "skills")?.tokens,
  ).toBeGreaterThan(0);
  expect(result.estimatedTokens).toBe(
    estimateContext([message("system", "same\n\nsame\n\nsame")]),
  );
});

it("allocates integer totals exactly even when rounding tiny sources", () => {
  for (let target = 0; target < 40; target++) {
    const result = apportionContextTokens([0, 1, 1, 7, 13], target);
    expect(result.reduce((a, b) => a + b, 0)).toBe(target);
    expect(result[0]).toBe(0);
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(
      true,
    );
  }
});

it("publishes matching start/end attribution and retains a loaded skill's category into the next request", async () => {
  let calls = 0;
  const definitions = [tool("load", "skills")];
  const loop = new AgentLoop({
    executor: {
      definitions: () => definitions,
      title: () => "load",
      execute: async () => "Loaded skill instructions",
      completedCall: () => undefined,
    },
    model: {
      async *stream() {
        if (++calls === 1)
          yield {
            type: "tool-call" as const,
            id: "call",
            name: "load",
            input: {},
          };
        else yield { type: "text-delta" as const, text: "done" };
        yield {
          type: "completed" as const,
          usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 50 },
        };
      },
    },
  });
  const events: AgentEvent[] = [];
  for await (const event of loop.run({
    sessionId: "s" as SessionId,
    runId: "r" as RunId,
    messages: [message("user", "test")],
    tools: [],
    signal: new AbortController().signal,
  }))
    events.push(event);
  const usage = events.filter(
    (e): e is Extract<AgentEvent, { type: "context-usage" }> =>
      e.type === "context-usage",
  );
  expect(usage).toHaveLength(4);
  expect(usage[0]!.breakdown).toEqual(usage[1]!.breakdown);
  expect(usage[2]!.breakdown).toEqual(usage[3]!.breakdown);
  expect(
    usage[2]!.breakdown!.parts.find((p) => p.category === "skills")!.tokens,
  ).toBeGreaterThan(
    usage[0]!.breakdown!.parts.find((p) => p.category === "skills")!.tokens,
  );
  expect(events.find((e) => e.type === "tool-finished")).toMatchObject({
    message: { contextCategory: "skills" },
  });
});
