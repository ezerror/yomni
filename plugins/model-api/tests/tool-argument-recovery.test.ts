import { agentModel } from "./fixtures/transport-request";
import { createApiModelAdapter } from "../src/pi-api-adapter";
import { afterEach, expect, it, vi } from "vitest";
import {
  ModelStreamInterruptedError,
  type ToolCall,
  type RunId,
  type SessionId,
} from "@anypal/contracts";
import { AgentLoop } from "./fixtures/default-agent";

afterEach(() => vi.unstubAllGlobals());
const request = {
  sessionId: "recovery" as SessionId,
  runId: "run" as RunId,
  messages: [],
  tools: [],
  signal: new AbortController().signal,
};
const frame = (argumentsJson: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "question", function: { name: "ask_user_question", arguments: argumentsJson } }] } }] })}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`;

it("regenerates invalid streamed JSON and executes only the complete replacement", async () => {
  const input = { questions: [{ title: "需要收集的信息", freeText: true }] };
  const bodies: any[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(
      bodies.length === 1
        ? frame('{"questions":[{"title":"unfinished"')
        : bodies.length === 2
          ? frame(JSON.stringify(input))
          : 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    );
  });
  const execute = vi.fn(async (_call: ToolCall) => "answered");
  const loop = new AgentLoop({
    model: agentModel(
      await createApiModelAdapter({
        baseUrl: "https://example.test/v1",
        apiKey: "",
        model: "test",
        reasoningEffort: "none",
      }),
    ),
    executor: {
      definitions: () => [],
      title: (name) => name,
      completedCall: () => undefined,
      execute,
    },
  });
  for await (const _ of loop.run(request)) {
    /* drain */
  }
  expect(bodies).toHaveLength(3);
  expect(bodies[1].messages.at(-1).content).toContain(
    "Regenerate the intended tool call",
  );
  expect(
    bodies[1].messages.some(
      (message: any) => message.role === "assistant" && !message.content,
    ),
  ).toBe(false);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0]?.[0]).toMatchObject({
    name: "ask_user_question",
    input,
  });
});

it("bounds repeated invalid arguments without executing a tool", async () => {
  const fetch = vi.fn(async () => new Response(frame('{"questions":[')));
  vi.stubGlobal("fetch", fetch);
  const execute = vi.fn(async () => "unused");
  const loop = new AgentLoop({
    model: agentModel(
      await createApiModelAdapter({
        baseUrl: "https://example.test/v1",
        apiKey: "",
        model: "test",
        reasoningEffort: "none",
      }),
    ),
    executor: {
      definitions: () => [],
      title: (name) => name,
      completedCall: () => undefined,
      execute,
    },
  });
  await expect(
    (async () => {
      for await (const _ of loop.run(request)) {
        /* drain */
      }
    })(),
  ).rejects.toMatchObject({ state: "tool-arguments-partial" });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(execute).not.toHaveBeenCalled();
});

it("does not retry after a complete call has already been emitted", async () => {
  let attempts = 0;
  const execute = vi.fn(async () => "unused");
  const loop = new AgentLoop({
    model: {
      async *stream() {
        attempts++;
        yield {
          type: "tool-call" as const,
          id: "complete",
          name: "ask_user_question",
          input: {},
        };
        throw new ModelStreamInterruptedError(
          "tool-arguments-partial",
          "invalid next call",
        );
      },
    },
    executor: {
      definitions: () => [],
      title: (name) => name,
      completedCall: () => undefined,
      execute,
    },
  });
  await expect(
    (async () => {
      for await (const _ of loop.run(request)) {
        /* drain */
      }
    })(),
  ).rejects.toMatchObject({ state: "tool-arguments-partial" });
  expect(attempts).toBe(1);
  expect(execute).not.toHaveBeenCalled();
});
