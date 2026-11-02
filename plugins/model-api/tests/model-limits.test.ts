import { transportRequest } from "./fixtures/transport-request";
import {
  anthropicStart,
  anthropicDone,
  anthropicStream,
} from "./fixtures/model-streams";
import { createApiModelAdapter } from "../src/pi-api-adapter";
import { afterEach, expect, it, vi } from "vitest";
import { AgentLoop } from "./fixtures/default-agent";
import { ModelLimitError, isContextLimit } from "@anypal/contracts";
import type { ChatMessage, RunId, SessionId } from "@anypal/contracts";
const request = {
  sessionId: "s" as SessionId,
  runId: "r" as RunId,
  tools: [],
  messages: [],
  signal: new AbortController().signal,
};
afterEach(() => vi.unstubAllGlobals());

it("sends configured output budgets through both provider protocols", async () => {
  const bodies: { max_tokens?: number }[] = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(
      bodies.length === 2
        ? anthropicStream([anthropicStart, ...anthropicDone])
        : 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    );
  });
  const options = {
    baseUrl: "https://example.test",
    apiKey: "",
    model: "m",
    reasoningEffort: "none" as const,
    maxOutputTokens: 1234,
  };
  for (const adapter of [
    await createApiModelAdapter(options),
    await createApiModelAdapter({ ...options, protocol: "anthropic-messages" }),
  ]) {
    for await (const _ of adapter.stream(transportRequest())) {
      /* Drain the response. */
    }
  }
  expect(bodies.map((body) => body.max_tokens)).toEqual([1234, 1234]);
});

it("does not emit tool calls or completion when the provider reports length", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"write","arguments":"{}"}}]},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n',
      ),
  );
  const events: import("@anypal/contracts").AgentEvent[] = [];
  const adapter = await createApiModelAdapter({
    baseUrl: "https://example.test",
    apiKey: "",
    model: "m",
    reasoningEffort: "none",
  });
  await expect(
    (async () => {
      for await (const event of adapter.stream(transportRequest()))
        events.push(event);
    })(),
  ).rejects.toMatchObject({ kind: "output" });
  expect(
    events.some(
      (event) => event.type === "tool-call" || event.type === "completed",
    ),
  ).toBe(false);
});

it("recognizes context errors without retrying unrelated bad requests", () => {
  expect(isContextLimit(400, "context_length_exceeded")).toBe(true);
  expect(isContextLimit(400, "invalid api key")).toBe(false);
  expect(isContextLimit(401, "context window")).toBe(false);
});

it("does not replay a context error after streaming visible output", async () => {
  let calls = 0;
  const loop = new AgentLoop({
    model: {
      async *stream() {
        calls++;
        yield { type: "text-delta", text: "partial" };
        throw new ModelLimitError("context", "limit");
      },
    },
  });
  await expect(
    (async () => {
      for await (const _ of loop.run(request)) {
      }
    })(),
  ).rejects.toMatchObject({ kind: "context" });
  expect(calls).toBe(1);
});

it("compacts after a context rejection and resumes without exposing the summary", async () => {
  let attempts = 0,
    summaries = 0;
  const messages: ChatMessage[] = [
    { id: "u", role: "user", content: "Keep the requirement", createdAt: "" },
    ...Array.from(
      { length: 18 },
      (_, i): ChatMessage => ({
        id: String(i),
        role: "assistant",
        content: "evidence ".repeat(300),
        createdAt: "",
      }),
    ),
  ];
  const loop = new AgentLoop({
    context: { inputBudget: 200000 },
    model: {
      async *stream(input) {
        if (input.messages[0]?.id === "handoff-policy") {
          summaries++;
          yield { type: "text-delta", text: "Preserved evidence." };
        } else if (attempts++ === 0)
          throw new ModelLimitError("context", "limit");
        else yield { type: "text-delta", text: "Recovered" };
        yield { type: "completed" };
      },
    },
  });
  const events: import("@anypal/contracts").AgentEvent[] = [];
  for await (const event of loop.run({ ...request, messages }))
    events.push(event);
  expect(attempts).toBe(2);
  expect(summaries).toBeGreaterThan(0);
  expect(events.filter((event) => event.type === "text-delta")).toEqual([
    { type: "text-delta", text: "Recovered" },
  ]);
});
