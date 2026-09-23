import { describe, expect, it } from "vitest";
import { AgentLoop } from "./fixtures/default-agent";
import { ToolExecutor, ToolRegistry } from "@modera/agent-host";
import { type ModelAdapter } from "@modera/contracts";
import type { RunId, SessionId } from "@modera/contracts";
import {
  ToolArguments,
  anthropicMessages,
  openAiMessage,
} from "../apps/desktop/src/main/model/tool-wire";

const context = {
  sessionId: "s" as SessionId,
  runId: "r" as RunId,
  signal: new AbortController().signal,
};
function setup(allow = true) {
  const registry = new ToolRegistry();
  let executions = 0;
  const dispose = registry.register("test", {
    definition: {
      id: "echo",
      title: "Echo",
      description: "Echo",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      requiredPermissions: [],
    },
    async execute(input) {
      executions++;
      return input;
    },
  });
  return {
    registry,
    dispose,
    count: () => executions,
    executor: new ToolExecutor(registry, async () => allow),
  };
}

it("shares a refusal across related tools of one plugin, without blocking another plugin", async () => {
  const registry = new ToolRegistry();
  let approvals = 0;
  for (const [owner, id] of [
    ["web", "search"],
    ["web", "fetch"],
    ["other", "independent"],
  ])
    registry.register(owner!, {
      definition: {
        id: id!,
        approvalGroup: "web-access",
        title: "Web",
        description: "Web",
        inputSchema: { type: "object" },
        requiredPermissions: [],
      },
      execute: async () => "ok",
    });
  const executor = new ToolExecutor(registry, async () => {
    approvals++;
    return false;
  });
  await executor.execute({ id: "one", name: "search", input: {} }, context);
  await executor.execute({ id: "two", name: "fetch", input: {} }, context);
  expect(approvals).toBe(1);
  expect(executor.definitions(context).map((tool) => tool.id)).toEqual([
    "independent",
  ]);
});

it("returns an explicit user refusal and does not ask again for rephrased calls in the same run", async () => {
  const registry = new ToolRegistry();
  let approvals = 0;
  registry.register("test", {
    definition: {
      id: "search",
      title: "Search",
      description: "Search",
      requiredPermissions: [],
      inputSchema: { type: "object" },
    },
    execute: async () => {
      throw new Error("must not execute");
    },
  });
  const executor = new ToolExecutor(registry, async () => {
    approvals++;
    return false;
  });
  expect(
    JSON.parse(
      await executor.execute(
        { id: "one", name: "search", input: { query: "first" } },
        context,
      ),
    ),
  ).toMatchObject({ reason: "user_rejected", retryable: false });
  expect(
    JSON.parse(
      await executor.execute(
        { id: "two", name: "search", input: { query: "rephrased" } },
        context,
      ),
    ),
  ).toMatchObject({ error: "PERMISSION_DENIED", retryable: false });
  expect(approvals).toBe(1);
  expect(executor.definitions(context)).toEqual([]);
  await executor.execute(
    { id: "three", name: "search", input: {} },
    { ...context, runId: "new-run" },
  );
  expect(approvals).toBe(2);
});

it("publishes each result before starting the next tool in the same model batch", async () => {
  const { executor } = setup();
  let round = 0;
  const model: ModelAdapter = {
    async *stream() {
      if (round++ === 0)
        for (const id of ["first", "second"])
          yield { type: "tool-call", id, name: "echo", input: { text: id } };
      yield { type: "completed" };
    },
  };
  const events: string[] = [];
  for await (const event of new AgentLoop({ model, executor }).run({
    ...context,
    messages: [],
    tools: [],
  })) {
    if (event.type === "tool-started") events.push(`start:${event.call.id}`);
    if (event.type === "tool-finished") {
      events.push(`finish:${event.message.toolCallId}`);
      expect(
        executor.completedCall(context.sessionId, event.message.toolCallId!)
          ?.content,
      ).toBe(event.message.content);
    }
  }
  expect(events).toEqual([
    "start:first",
    "finish:first",
    "start:second",
    "finish:second",
  ]);
});
describe("tool execution boundary", () => {
  it("rechecks registration after approval and rejects revoked tools", async () => {
    const { registry, dispose, count } = setup();
    const executor = new ToolExecutor(registry, async () => {
      dispose();
      return true;
    });
    expect(
      await executor.execute(
        { id: "x", name: "echo", input: { text: "hi" } },
        context,
      ),
    ).toContain("TOOL_CHANGED");
    expect(count()).toBe(0);
  });
  it("does not execute when already cancelled", async () => {
    const { executor, count } = setup();
    const controller = new AbortController();
    controller.abort();
    expect(
      await executor.execute(
        { id: "x", name: "echo", input: { text: "hi" } },
        { ...context, signal: controller.signal },
      ),
    ).toContain("error");
    expect(count()).toBe(0);
  });
  it("validates, approves and executes; rejects bad input and denied calls", async () => {
    const ok = setup();
    expect(
      await ok.executor.execute(
        { id: "1", name: "echo", input: { text: "hi" } },
        context,
      ),
    ).toContain("hi");
    expect(
      await ok.executor.execute({ id: "2", name: "echo", input: {} }, context),
    ).toContain("INVALID_ARGUMENTS");
    expect(ok.count()).toBe(1);
    const denied = setup(false);
    expect(
      await denied.executor.execute(
        { id: "3", name: "echo", input: { text: "hi" } },
        context,
      ),
    ).toContain("PERMISSION_DENIED");
    expect(denied.count()).toBe(0);
    ok.dispose();
    expect(ok.executor.definitions()).toEqual([]);
  });
  it("feeds paired tool results into the next model request", async () => {
    const { executor } = setup();
    let turn = 0;
    const model: ModelAdapter = {
      async *stream(request) {
        if (turn++ === 0)
          yield {
            type: "tool-call",
            id: "call1",
            name: "echo",
            input: { text: "hi" },
          };
        else {
          expect(request.messages.at(-1)?.toolCallId).toBe("call1");
          expect(request.messages.at(-2)?.toolCalls?.[0]?.name).toBe("echo");
          yield { type: "text-delta", text: "done" };
        }
        yield {
          type: "completed",
          usage: { inputTokens: 10, outputTokens: 2 },
        };
      },
    };
    const events = [];
    for await (const event of new AgentLoop({ model, executor }).run({
      ...context,
      messages: [],
      tools: [],
    }))
      events.push(event);
    expect(turn).toBe(2);
    expect(events.at(-1)).toMatchObject({
      type: "completed",
      usage: { inputTokens: 20, outputTokens: 4 },
    });
    expect(events.filter((event) => event.type === "messages")).toHaveLength(1);
  });
  it("joins fragmented arguments and roundtrips tool messages", () => {
    const calls = new ToolArguments();
    calls.add(0, "call", "echo", '{"text":');
    calls.add(0, "", "", '"你好"}');
    const call = calls.finish()[0]!;
    const assistant = {
      id: "1",
      role: "assistant" as const,
      content: "",
      createdAt: "",
      toolCalls: [call],
    };
    const result = {
      id: "2",
      role: "tool" as const,
      content: "done",
      toolCallId: "call",
      createdAt: "",
    };
    expect(openAiMessage(result).tool_call_id).toBe("call");
    expect(anthropicMessages([assistant, result])[1]).toMatchObject({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "call" }],
    });
  });
});
