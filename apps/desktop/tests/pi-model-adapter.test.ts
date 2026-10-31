import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolCatalogExecutor } from "@anypal/agent-host";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { streamSimple as anthropicStreamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type {
  ModelAdapter,
  ModelRequest,
  ModelStreamEvent,
} from "@anypal/contracts";
import {
  createApiModelAdapter,
  piApiModel,
} from "../src/main/model/pi-api-adapter";
import {
  PiModelAdapter,
  type PiStreamSource,
} from "../src/main/model/pi-model-adapter";
import { piMessages, piReplay } from "../src/main/model/pi-messages";
import {
  anthropicDone,
  anthropicStart,
  anthropicStream,
  chatDone,
} from "./fixtures/model-streams";

afterEach(() => vi.unstubAllGlobals());
const request = (): ModelRequest => ({
  sessionId: "s" as never,
  runId: "r" as never,
  messages: [],
  tools: [],
  signal: new AbortController().signal,
});
const apiOptions = {
  baseUrl: "https://fixture.test/v1",
  apiKey: "",
  model: "fixture",
  reasoningEffort: "none" as const,
};
const model = piApiModel(apiOptions);
const usage = {
  input: 4,
  output: 3,
  cacheRead: 2,
  cacheWrite: 1,
  totalTokens: 10,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const message = (
  content: AssistantMessage["content"] = [],
): AssistantMessage => ({
  role: "assistant",
  api: model.api,
  provider: model.provider,
  model: model.id,
  timestamp: 0,
  content,
  usage,
  stopReason: "stop",
});
const drain = async (adapter: ModelAdapter, input = request()) => {
  const events: ModelStreamEvent[] = [];
  for await (const event of adapter.stream(input)) events.push(event);
  return events;
};

describe("shared pi-ai bridge", () => {
  it("keeps 198 on-demand tools behind a small catalog and replays original results", async () => {
    const tools = Array.from({ length: 198 }, (_, index) => ({
      id: `tool_${index}`,
      title: `Tool ${index}`,
      description: `Run operation ${index}`,
      requiredPermissions: [],
      inputSchema: {
        type: "object",
        properties: { value: { type: "number" } },
        required: ["value"],
      },
    }));
    const bodies: any[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if (body.tools.length > 128)
        return new Response(
          JSON.stringify({
            error: {
              message: `Invalid tools: maximum length 128, got ${body.tools.length}`,
              type: "invalid_request_error",
              param: "tools",
              code: "array_above_max_length",
            },
          }),
          { status: 400 },
        );
      if (bodies.length > 1) return new Response(chatDone);
      const router = body.tools.at(-1).function.name;
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_197", function: { name: router, arguments: JSON.stringify({ tool: "tool_197", input: { value: 197 } }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
      );
    });
    const adapter = createApiModelAdapter(apiOptions);
    const executor = new ToolCatalogExecutor({
      definitions: () => tools,
      title: (name) => name,
      execute: async () => "done",
      completedCall: () => undefined,
    });
    const activeTools = executor.definitions();
    const events = await drain(adapter, { ...request(), tools: activeTools });
    expect(bodies[0].tools).toHaveLength(2);
    expect(JSON.stringify(bodies[0].tools)).not.toContain("Run operation 197");
    const call = events.find((event) => event.type === "tool-call");
    expect(call).toEqual({
      type: "tool-call",
      id: "call_197",
      name: "tool_197",
      input: { value: 197 },
    });
    expect(
      events.filter((event) => event.type === "tool-input-delta").at(-1),
    ).toMatchObject({
      id: "call_197",
      name: "tool_197",
      delta: '{"value":197}',
      reset: true,
    });
    const blocks = events.find((event) => event.type === "model-blocks");
    expect(blocks?.type).toBe("model-blocks");
    await drain(adapter, {
      ...request(),
      tools: activeTools,
      messages: [
        {
          id: "a",
          role: "assistant",
          content: "",
          createdAt: "",
          toolCalls: [
            { id: "call_197", name: "tool_197", input: { value: 197 } },
          ],
          ...(blocks?.type === "model-blocks"
            ? { modelBlocks: blocks.blocks }
            : {}),
        },
        {
          id: "result",
          role: "tool",
          content: "done",
          createdAt: "",
          toolCallId: "call_197",
        },
      ],
    });
    const replay = bodies[1].messages.find(
      (message: any) => message.role === "assistant",
    ).tool_calls[0];
    expect(replay.function.name).toBe(bodies[1].tools.at(-1).function.name);
    expect(JSON.parse(replay.function.arguments)).toEqual({
      tool: "tool_197",
      input: { value: 197 },
    });
    expect(
      bodies[1].messages.find((message: any) => message.role === "tool")
        .tool_call_id,
    ).toBe(replay.id);
  });

  it("keeps legal long tool IDs distinct before pi-ai applies OpenAI's shorter wire limit", async () => {
    let body: any;
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(chatDone);
    });
    const ids = ["x".repeat(63) + "a", "x".repeat(63) + "b"];
    const messages: ModelRequest["messages"] = [
      {
        id: "a",
        role: "assistant",
        content: "",
        createdAt: "",
        toolCalls: ids.map((id) => ({ id, name: "lookup", input: {} })),
      },
      ...ids.map((id, index) => ({
        id: `result-${index}`,
        role: "tool" as const,
        content: "ok",
        createdAt: "",
        toolCallId: id,
      })),
    ];
    const original = JSON.stringify(messages);
    await drain(
      createApiModelAdapter({ ...apiOptions, providerId: "openai" }),
      { ...request(), messages },
    );
    const calls = body.messages
      .find((message: any) => message.role === "assistant")
      .tool_calls.map((call: any) => call.id);
    expect(new Set(calls).size).toBe(2);
    expect(calls.every((id: string) => id.length <= 40)).toBe(true);
    expect(
      body.messages
        .filter((message: any) => message.role === "tool")
        .map((message: any) => message.tool_call_id),
    ).toEqual(calls);
    expect(JSON.stringify(messages)).toBe(original);
  });

  it.each(["openai-chat", "anthropic-messages"] as const)(
    "honors per-call output limits through %s",
    async (protocol) => {
      let body: any;
      vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return new Response(
          protocol === "openai-chat"
            ? chatDone
            : anthropicStream([anthropicStart, ...anthropicDone]),
        );
      });
      await drain(
        createApiModelAdapter({
          ...apiOptions,
          protocol,
          maxOutputTokens: 1000,
          reasoningEffort: "high",
        }),
        { ...request(), maxOutputTokens: 37 },
      );
      expect(body.max_tokens).toBe(37);
    },
  );

  it.each(["none", "default"] as const)(
    "distinguishes account reasoning %s on the real Anthropic serializer",
    async (reasoning) => {
      let body: any;
      vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return new Response(
          anthropicStream([anthropicStart, ...anthropicDone]),
        );
      });
      const accountModel = piApiModel({
        ...apiOptions,
        protocol: "anthropic-messages",
        supportsReasoningToggle: true,
      });
      const source: PiStreamSource = {
        streamSimple: (m, context, options) =>
          anthropicStreamSimple(
            m as Model<"anthropic-messages">,
            normalizeContext(context),
            options,
          ),
      };
      await drain(
        new PiModelAdapter(source, accountModel, reasoning, {
          apiKey: "fixture",
        }),
      );
      expect(body.thinking).toEqual(
        reasoning === "none" ? { type: "disabled" } : undefined,
      );
      expect(body.output_config).toBeUndefined();
    },
  );

  it("preserves custom endpoint paths and explicit headers without inventing an API key", async () => {
    let url: unknown, headers: Headers | undefined;
    vi.stubGlobal("fetch", async (input: unknown, init: RequestInit) => {
      url = input;
      headers = new Headers(init.headers);
      return new Response(anthropicStream([anthropicStart, ...anthropicDone]));
    });
    await drain(
      createApiModelAdapter({
        ...apiOptions,
        protocol: "anthropic-messages",
        baseUrl: "https://fixture.test/proxy/messages",
        headers: { "X-Session": "custom" },
      }),
    );
    expect(url).toBe("https://fixture.test/proxy/messages");
    expect(headers?.get("X-Session")).toBe("custom");
    expect(headers?.get("authorization")).toBeNull();
    expect(headers?.get("x-api-key")).toBeNull();
  });

  it("does not impose a made-up OpenAI output limit when the connection and request omit it", async () => {
    let body: any;
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(chatDone);
    });
    await drain(createApiModelAdapter(apiOptions));
    expect(body.max_tokens).toBeUndefined();
    expect(body.max_completion_tokens).toBeUndefined();
  });

  it("never commits a tool call when an account response reaches its output limit", async () => {
    const result = message([
      { type: "toolCall", id: "call", name: "write", arguments: { path: "a" } },
    ]);
    const source: PiStreamSource = {
      async *streamSimple() {
        yield {
          type: "toolcall_end",
          contentIndex: 0,
          toolCall: result.content[0] as never,
          partial: result,
        };
        yield { type: "done", reason: "length", message: result };
      },
    };
    const events: ModelStreamEvent[] = [];
    await expect(
      (async () => {
        for await (const event of new PiModelAdapter(
          source,
          model,
          "none",
        ).stream(request()))
          events.push(event);
      })(),
    ).rejects.toMatchObject({
      kind: "output",
      recovery: {
        canContinueText: false,
        usage: { inputTokens: 7, outputTokens: 3 },
      },
    });
    expect(events).toEqual([]);
  });

  it("forwards account tool fragments once and commits only after a successful done", async () => {
    const result = message([
      { type: "toolCall", id: "call", name: "write", arguments: { path: "a" } },
    ]);
    let committed = false;
    const source: PiStreamSource = {
      async *streamSimple() {
        for (const delta of ['{"path":', '"a"}'])
          yield {
            type: "toolcall_delta",
            delta,
            contentIndex: 0,
            partial: result,
          };
        yield {
          type: "toolcall_end",
          contentIndex: 0,
          toolCall: result.content[0] as never,
          partial: result,
        };
        expect(committed).toBe(false);
        yield { type: "done", reason: "toolUse", message: result };
      },
    };
    const events = [];
    for await (const event of new PiModelAdapter(source, model, "none").stream(
      request(),
    )) {
      if (event.type === "tool-call") committed = true;
      events.push(event);
    }
    expect(
      events
        .filter((event) => event.type === "tool-input-delta")
        .map((event) => event.delta)
        .join(""),
    ).toBe('{"path":"a"}');
    expect(events.filter((event) => event.type === "tool-call")).toEqual([
      { type: "tool-call", id: "call", name: "write", input: { path: "a" } },
    ]);
  });

  it("aborts the provider when the consumer stops reading", async () => {
    let signal: AbortSignal | undefined;
    const source: PiStreamSource = {
      async *streamSimple(_model, _context, options) {
        signal = options.signal;
        yield {
          type: "text_delta",
          delta: "partial",
          contentIndex: 0,
          partial: message(),
        };
      },
    };
    for await (const _ of new PiModelAdapter(source, model, "none").stream(
      request(),
    ))
      break;
    expect(signal?.aborted).toBe(true);
  });

  it.each([400, 401])(
    "classifies a pre-stream HTTP %s without losing context recovery",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        async () =>
          new Response(
            JSON.stringify({
              error: {
                message: "context window exceeded",
                type: "invalid_request_error",
              },
            }),
            { status },
          ),
      );
      await expect(
        drain(createApiModelAdapter(apiOptions)),
      ).rejects.toMatchObject(
        status === 400 ? { kind: "context" } : { acceptance: "rejected" },
      );
    },
  );

  it("does not mix commentary and final phases when the provider reads ahead", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          [
            'data: {"choices":[{"delta":{"phase":"commentary","content":"Checking"}}]}\n\n',
            'data: {"choices":[{"delta":{"phase":"final_answer","content":"Done"}}]}\n\n',
            chatDone,
          ].join(""),
        ),
    );
    const events = await drain(createApiModelAdapter(apiOptions));
    expect(
      events.filter(
        (event) =>
          event.type === "message-phase" || event.type === "text-delta",
      ),
    ).toEqual([
      { type: "message-phase", phase: "commentary" },
      { type: "text-delta", text: "Checking" },
      { type: "message-phase", phase: "final_answer" },
      { type: "text-delta", text: "Done" },
    ]);
  });

  it("retains signed replay and original provider identity after saving, without resurrecting compacted text", () => {
    const signed = message([
      { type: "thinking", thinking: "reason", thinkingSignature: "opaque" },
      { type: "text", text: "answer" },
    ]);
    const stored = {
      id: "a",
      role: "assistant" as const,
      content: "answer",
      thinking: "reason",
      createdAt: "",
      modelBlocks: piReplay(signed),
    };
    const original = JSON.stringify(stored);
    const replay = piMessages([JSON.parse(original)], {
      ...model,
      id: "another-model",
    })[0] as AssistantMessage;
    expect(replay.model).toBe(model.id);
    expect(replay.content).toEqual(signed.content);
    const compacted = piMessages(
      [{ ...stored, content: "summary", thinking: "" }],
      model,
    )[0] as AssistantMessage;
    expect(JSON.stringify(compacted.content)).not.toContain("answer");
    expect(JSON.stringify(compacted.content)).not.toContain("opaque");
    expect(JSON.stringify(stored)).toBe(original);
  });
});
