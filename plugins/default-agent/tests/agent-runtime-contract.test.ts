import { expect, it, vi } from "vitest";
import type {
  AgentEvent,
  AgentRuntime,
  AgentToolExecutor,
  ModelRequest,
  RecoveryBudgetPort,
  RunId,
  SessionId,
} from "@anypal/contracts";
import { AgentLoop } from "../src/agent-loop";

const request = (): ModelRequest => ({
  sessionId: "contract-session" as SessionId,
  runId: "contract-run" as RunId,
  messages: [],
  tools: [],
  signal: new AbortController().signal,
});

it("preserves replay metadata for tool-free replies and replies followed by queued input", async () => {
  const blocks = [
    { type: "thinking", thinking: "reason", signature: "signed" },
  ];
  let rounds = 0;
  let queued = false;
  const loop = new AgentLoop({
    takeInput: async (safe) => {
      if (!safe || queued) return [];
      queued = true;
      return [
        { id: "queued", role: "user", content: "Continue", createdAt: "" },
      ];
    },
    model: {
      async *stream(input) {
        if (rounds++ === 1) {
          expect(
            input.messages.find((message) => message.role === "assistant")
              ?.modelBlocks,
          ).toEqual(blocks);
        }
        yield { type: "text-delta", text: "reply" };
        yield { type: "model-blocks", blocks };
        yield { type: "completed" };
      },
    },
  });
  const events: AgentEvent[] = [];
  for await (const event of loop.run(request())) events.push(event);
  expect(rounds).toBe(2);
  expect(events.find((event) => event.type === "messages")).toMatchObject({
    messages: [{ modelBlocks: blocks }, { id: "queued" }],
  });
  expect(events.slice(-2)).toEqual([
    { type: "model-blocks", blocks },
    { type: "completed" },
  ]);
});

function fixture() {
  const execute = vi.fn(async () => "host result");
  const reset = vi.fn();
  const recovery: RecoveryBudgetPort = {
    limit: 3,
    used: 0,
    tryConsume: () => true,
    resetAfterSuccess: reset,
  };
  const executor: AgentToolExecutor = {
    definitions: () => [
      {
        id: "probe",
        title: "Probe",
        description: "Probe",
        inputSchema: {},
        requiredPermissions: [],
      },
    ],
    title: () => "Probe",
    execute,
    completedCall: () => ({
      images: [{ mimeType: "image/png", data: "YWJj" }],
    }),
  };
  let calls = 0;
  const runtime: AgentRuntime = new AgentLoop({
    executor,
    model: {
      async *stream(input) {
        expect(input.recovery).toBe(recovery);
        if (++calls === 1)
          yield { type: "tool-call", id: "call", name: "probe", input: {} };
        else yield { type: "text-delta", text: "done" };
        yield { type: "completed" };
      },
    },
  });
  return { runtime, execute, reset, input: { ...request(), recovery } };
}

it("runs with host-owned structural tool and recovery ports", async () => {
  const { runtime, input, execute, reset } = fixture();
  const events: AgentEvent[] = [];
  for await (const event of runtime.run(input)) events.push(event);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(reset).toHaveBeenCalled();
  expect(events.find((event) => event.type === "tool-finished")).toMatchObject({
    message: {
      content: "host result",
      images: [{ mimeType: "image/png", data: "YWJj" }],
    },
  });
  expect(events.at(-1)?.type).toBe("completed");
});

it.each(["tool-round-prepared", "tool-started"] as const)(
  "never dispatches a tool when the host stops at %s",
  async (boundary) => {
    const { runtime, input, execute } = fixture();
    let reached = false;
    for await (const event of runtime.run(input)) {
      if (event.type === boundary) {
        reached = true;
        break;
      }
    }
    expect(reached).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  },
);

it("routes public conversation and workspace scope through extensions without forwarding legacy identity metadata", async () => {
  const collectContext = vi.fn(async () => []);
  const collectPromptSections = vi.fn(async () => []);
  const observeToolInput = vi.fn(async () => undefined);
  const execute = vi.fn(async () => "read result");
  let round = 0;
  const loop = new AgentLoop({
    collectContext,
    collectPromptSections,
    executor: {
      definitions: () => [
        {
          id: "read",
          title: "Read",
          description: "Read from the current workspace",
          inputSchema: {},
          requiredPermissions: [],
        },
      ],
      title: () => "Read",
      observeToolInput,
      execute,
      completedCall: () => undefined,
    },
    model: {
      async *stream() {
        if (round++ === 0) {
          yield {
            type: "tool-input-delta" as const,
            id: "call",
            name: "read",
            delta: "{}",
          };
          yield {
            type: "tool-call" as const,
            id: "call",
            name: "read",
            input: {},
          };
        } else yield { type: "text-delta" as const, text: "done" };
        yield { type: "completed" as const };
      },
    },
  });
  const input = {
    ...request(),
    projectId: "workspace-owner",
    workspacePath: "C:/workspaces/research",
    assistantId: "legacy-untyped-input",
    messages: [
      {
        id: "user",
        role: "user" as const,
        content: "Read the research notes",
        createdAt: "2026-10-30",
      },
    ],
  };
  const events: AgentEvent[] = [];
  for await (const event of loop.run(input)) events.push(event);
  const scope = {
    projectId: input.projectId,
    workspacePath: input.workspacePath,
    sessionId: input.sessionId,
    runId: input.runId,
    signal: input.signal,
  };
  expect(collectContext).toHaveBeenCalledTimes(2);
  expect(collectPromptSections).toHaveBeenCalledTimes(2);
  expect(observeToolInput).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledOnce();
  for (const callback of [collectContext, collectPromptSections]) {
    for (const [captured] of callback.mock.calls as unknown as [unknown][]) {
      expect(captured).toMatchObject(scope);
      expect(captured).not.toHaveProperty("assistantId");
    }
  }
  for (const callback of [observeToolInput, execute]) {
    const captured = (
      callback.mock.calls[0] as unknown as [unknown, unknown]
    )[1];
    expect(captured).toMatchObject(scope);
    expect(captured).not.toHaveProperty("assistantId");
  }
  expect(events.at(-1)?.type).toBe("completed");
});
