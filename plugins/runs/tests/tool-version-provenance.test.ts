import { expect, it } from "vitest";
import { AgentLoop } from "../../../tools/test-fixtures/default-agent";
import { ToolExecutor, ToolRegistry } from "@anypal/tool-runtime";
import { type ModelAdapter } from "@anypal/contracts";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import type { ChatMessage, RunId, SessionId } from "@anypal/contracts";
import { buildRunObservation } from "../src/run-observation";

it("persists execution-time versions outside untrusted tool payloads", async () => {
  const registry = new ToolRegistry();
  registry.register(
    "fixture.owner",
    {
      definition: {
        id: "fixture_tool",
        title: "fixture",
        description: "fixture",
        requiredPermissions: [],
        inputSchema: { type: "object" },
      },
      execute: async () => ({
        toolProvenance: { version: "forged" },
        result: "ok",
      }),
    },
    "1.0",
  );
  let turn = 0;
  const model: ModelAdapter = {
    async *stream() {
      if (turn++ === 0)
        yield {
          type: "tool-call",
          id: "c",
          name: "fixture_tool",
          input: { version: "99" },
        };
      yield { type: "completed" };
    },
  };
  const user: ChatMessage = {
    id: "u",
    role: "user",
    content: "perform fixture",
    createdAt: "",
  };
  const messages: ChatMessage[] = [user];
  for await (const event of new AgentLoop({
    model,
    executor: new ToolExecutor(registry, async () => true, new Set()),
  }).run({
    sessionId: "s" as SessionId,
    runId: "r" as RunId,
    messages: [user],
    tools: [],
    signal: new AbortController().signal,
  })) {
    if (event.type === "messages") messages.push(...event.messages);
  }
  expect(messages.find((item) => item.role === "tool")?.toolProvenance).toEqual(
    { tool: "fixture_tool", owner: "fixture.owner", version: "1.0" },
  );
  const observation = buildRunObservation(
    { sessionId: "s", runId: "r", projectId: "p" },
    messages,
    "u",
  )!;
  expect(
    observation.messages.find((item) => item.role === "tool")?.toolProvenance
      ?.version,
  ).toBe("1.0");
});

it("supplies current available plugin tool versions to context providers", async () => {
  const registry = new ToolRegistry();
  const runtime = new PluginRuntime(
    registry,
    () => true,
    async () => "unused",
  );
  runtime.add({
    manifest: {
      declarations: {},
      apiVersion: 1,
      id: "fixture.owner",
      name: "fixture",
      version: "1.0",
      main: "index.cjs",
      contributions: ["contextProviders"],
      permissions: [],
      tools: [
        {
          id: "fixture_tool",
          title: "fixture",
          description: "fixture",
          requiredPermissions: [],
          inputSchema: { type: "object" },
        },
      ],
    },
    load: async () => ({
      activate: async () => ({
        tools: [
          {
            definition: {
              id: "fixture_tool",
              title: "fixture",
              description: "fixture",
              requiredPermissions: [],
              inputSchema: { type: "object" },
            },
            execute: async () => "ok",
          },
        ],
      }),
    }),
  });
  runtime.add({
    manifest: {
      declarations: {},
      apiVersion: 1,
      id: "fixture.observer",
      name: "observer",
      version: "1.0",
      main: "index.cjs",
      contributions: ["contextProviders"],
      permissions: [],
    },
    load: async () => ({
      activate: async () => ({
        contextProviders: [
          {
            provide: async (request) => [
              { id: "versions", text: JSON.stringify(request.toolVersions) },
            ],
          },
        ],
      }),
    }),
  });
  try {
    await runtime.reconcile(new Set(["fixture.owner", "fixture.observer"]));
    const request = {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      query: "x",
      maxChars: 1000,
      signal: new AbortController().signal,
    };
    expect(JSON.stringify(await runtime.context.collect(request))).toContain(
      "fixture.owner@1.0",
    );
    registry.setEnabled("fixture_tool", false);
    expect(
      JSON.stringify(await runtime.context.collect(request)),
    ).not.toContain("fixture.owner@1.0");
  } finally {
    await runtime.close();
  }
});
