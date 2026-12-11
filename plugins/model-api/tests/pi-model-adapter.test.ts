import { transportRequest } from "./fixtures/transport-request";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ToolCatalogExecutor,
  ToolExecutor,
  ToolRegistry,
} from "@yomni/tool-runtime";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { streamSimple as anthropicStreamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { ModelAdapter, ModelRequest } from "@yomni/model-transport";
import type { ModelInferenceOutputEvent as ModelStreamEvent } from "@yomni/contracts/model-inference";
import {
  ModelLimitError,
  ModelResponseRefusedError,
} from "@yomni/contracts/model-inference";
import { createApiModelAdapter, piApiModel } from "../src/pi-api-adapter";
import { PiModelAdapter, type PiStreamSource } from "@yomni/model-transport";
import { piMessages, piReplay, PiToolCatalog } from "@yomni/model-transport";
import {
  anthropicDone,
  anthropicStart,
  anthropicStream,
  chatDone,
} from "./fixtures/model-streams";

afterEach(() => vi.unstubAllGlobals());

it.each([
  "openai-completions",
  "anthropic-messages",
  "openai-responses",
] as const)(
  "pairs CLI history with legal tool names and IDs without a dispatcher on %s",
  (api) => {
    const calls = [
      { id: "run:cli.tool/1", name: "cli.mcp/lookup", input: { item: "one" } },
      { id: "call_native|fc_original", name: "lookup", input: { item: "two" } },
    ];
    const messages = new PiToolCatalog([]).messages(
      piMessages(
        [
          {
            id: "calls",
            role: "assistant",
            content: "",
            createdAt: "",
            toolCalls: calls,
          },
          ...calls.map((call) => ({
            id: call.id + "-out",
            role: "tool" as const,
            createdAt: "",
            content: "output",
            toolCallId: call.id,
          })),
        ],
        { ...model, api },
      ),
    );
    const blocks = (messages[0] as AssistantMessage).content.filter(
      (block) => block.type === "toolCall",
    );
    expect(blocks[0]?.name).toMatch(/^cli_mcp_lookup_[a-f0-9]+$/);
    expect(blocks[0]?.id).toMatch(/^call_[a-zA-Z0-9_-]+$/);
    if (api === "openai-responses")
      expect(blocks[1]?.id).toBe("call_native|fc_original");
    for (const [index, block] of blocks.entries())
      expect(messages[index + 1]).toMatchObject({
        role: "toolResult",
        toolCallId: block.id,
        toolName: block.name,
      });
  },
);
const request = (): ModelRequest => ({
  ...transportRequest(),
  messages: [],
  routing: { dispatcher: "yomni_tool_call", search: "yomni_tool_search" },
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

const refusalPrefix = "Désolé, je ne peux pas ";
const refusalSuffix = "traiter cette demande.";
const refusalText = refusalPrefix + refusalSuffix;

function chatChunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-fixture",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

function responseEvents(
  form: "delta" | "done" | "part" | "item" | "completed",
): string {
  const id = "msg_fixture";
  const part = { type: "refusal", refusal: refusalText };
  const item = {
    id,
    type: "message",
    role: "assistant",
    status: "completed",
    content: [part],
  };
  const position = { item_id: id, output_index: 0, content_index: 0 };
  const frames = [
    ...(form !== "completed"
      ? [
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { ...item, status: "in_progress", content: [] },
          },
        ]
      : []),
    ...(form === "delta"
      ? [{ type: "response.refusal.delta", ...position, delta: refusalPrefix }]
      : []),
    ...(form === "delta" || form === "done"
      ? [{ type: "response.refusal.done", ...position, refusal: refusalText }]
      : []),
    ...(form === "part"
      ? [{ type: "response.content_part.done", ...position, part }]
      : []),
    ...(form === "delta" || form === "item"
      ? [{ type: "response.output_item.done", output_index: 0, item }]
      : []),
    {
      type: "response.completed",
      response: {
        id: "resp_fixture",
        status: "completed",
        output: form === "done" || form === "part" ? [] : [item],
        usage: { input_tokens: 4, output_tokens: 3, total_tokens: 7 },
      },
    },
  ];
  return frames
    .map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`)
    .join("");
}

function splitStream(payload: string): Response {
  const bytes = new TextEncoder().encode(payload);
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + 7));
        offset += 7;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function captureResponse(
  protocol: "openai-chat" | "openai-responses",
  payload: string,
  input = request(),
) {
  const fetch = vi.fn(async () => splitStream(payload));
  vi.stubGlobal("fetch", fetch);
  const adapter = await createApiModelAdapter({ ...apiOptions, protocol });
  const events: ModelStreamEvent[] = [];
  let error: unknown;
  try {
    for await (const event of adapter.stream(input)) events.push(event);
  } catch (failure) {
    error = failure;
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  const text = events
    .flatMap((event) => (event.type === "text-delta" ? [event.text] : []))
    .join("");
  return { events, error, text };
}

describe("structured provider refusals", () => {
  it.each(["stop", "content_filter"])(
    "preserves a fragmented Chat refusal when the provider reports %s",
    async (finish) => {
      const result = await captureResponse(
        "openai-chat",
        chatChunk({ role: "assistant" }) +
          chatChunk({ refusal: refusalPrefix }) +
          chatChunk({ refusal: refusalSuffix }) +
          chatChunk({}, finish) +
          "data: [DONE]\n\n",
      );
      expect(result.error).toBeInstanceOf(ModelResponseRefusedError);
      expect(result.text).toBe(refusalText);
      expect(result.events.some(({ type }) => type === "completed")).toBe(false);
    },
  );

  it.each(["delta", "done", "part", "item", "completed"] as const)(
    "preserves Responses refusal text once from %s snapshots",
    async (form) => {
      const result = await captureResponse(
        "openai-responses",
        responseEvents(form),
      );
      expect(result.error).toBeInstanceOf(ModelResponseRefusedError);
      expect(result.error).toMatchObject({
        usage: { inputTokens: 4, outputTokens: 3 },
      });
      expect(result.text).toBe(refusalText);
      expect(result.events.some(({ type }) => type === "completed")).toBe(false);
    },
  );

  it("never commits a tool mixed into a refused response", async () => {
    const result = await captureResponse(
      "openai-chat",
      chatChunk({ refusal: refusalText }) +
        chatChunk(
          {
            tool_calls: [
              {
                index: 0,
                id: "call_fixture",
                type: "function",
                function: { name: "lookup", arguments: "{}" },
              },
            ],
          },
          "tool_calls",
        ) +
        "data: [DONE]\n\n",
      {
        ...request(),
        tools: [
          {
            id: "lookup",
            description: "Fixture tool",
            inputSchema: { type: "object" },
          },
        ],
      },
    );
    expect(result.error).toBeInstanceOf(ModelResponseRefusedError);
    expect(result.events.some(({ type }) => type === "tool-call")).toBe(false);
    expect(result.text).toBe(refusalText);
  });

  it("does not infer a refusal from ordinary text", async () => {
    const result = await captureResponse(
      "openai-chat",
      chatChunk({ content: refusalText }) + chatDone,
    );
    expect(result.error).toBeUndefined();
    expect(result.text).toBe(refusalText);
    expect(result.events.at(-1)?.type).toBe("completed");
  });

  it("preserves the provider's explicit length limit", async () => {
    const result = await captureResponse(
      "openai-chat",
      chatChunk({ content: "Partial visible text." }) +
        chatChunk({ refusal: refusalText }, "length") +
        "data: [DONE]\n\n",
    );
    expect(result.error).toBeInstanceOf(ModelLimitError);
    expect(result.error).toMatchObject({ kind: "output" });
    expect(result.text).toBe("Partial visible text.");
  });
});

describe("shared pi-ai bridge", () => {
  it.each([
    "openai-completions",
    "openai-responses",
    "openai-codex-responses",
    "anthropic-messages",
  ] as const)(
    "projects known capacity for %s without imposing it on another protocol",
    async (api) => {
      const definitions = Array.from({ length: 200 }, (_, index) => ({
        id: `tool_${index}`,
        title: `Tool ${index}`,
        description: "Operation",
        requiredPermissions: [],
        loadingMode: "resident" as const,
        inputSchema: {},
      }));
      const executor = new ToolCatalogExecutor({
        definitions: () => definitions,
        execute: async () => "",
        title: (id) => id,
        completedCall: () => undefined,
      });
      const source: PiStreamSource = {
        async *streamSimple(_model, context) {
          expect(context.tools).toHaveLength(
            api === "anthropic-messages" ? 202 : 128,
          );
          yield { type: "done", reason: "stop", message: message() };
        },
      };
      await drain(new PiModelAdapter(source, { ...model, api }, "none"), {
        ...request(),
        tools: executor.definitions(),
      });
    },
  );
  it("fits 200 resident tools into OpenAI's real wire capacity and executes the omitted tool through its original permission and approval", async () => {
    const registry = new ToolRegistry();
    registry.loadingMode = () => "resident";
    const calls: string[] = [],
      approvals: string[] = [];
    const granted = new Set(["yomni.fs.read"]);
    for (let index = 0; index < 200; index++) {
      const id = `tool_${String(index).padStart(3, "0")}`;
      registry.register("fixture.provider", {
        definition: {
          id,
          title: id,
          description: id,
          inputSchema: {
            type: "object",
            required: ["value"],
            properties: { value: { type: "number" } },
          },
          requiredPermissions: ["yomni.fs.read"],
        },
        execute: async () => {
          calls.push(id);
          return { done: id };
        },
      });
    }
    const executor = new ToolCatalogExecutor(
      new ToolExecutor(
        registry,
        async (call) => {
          approvals.push(call.name);
          return true;
        },
        granted,
      ),
    );
    const context = {
      sessionId: "session",
      runId: "run",
      signal: new AbortController().signal,
    };
    let body: any;
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      if (body.tools.length > 128)
        return new Response(
          JSON.stringify({
            error: { message: "Invalid tools: maximum length 128" },
          }),
          { status: 400 },
        );
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "last", function: { name: "yomni_tool_call", arguments: JSON.stringify({ tool: "tool_199", input: { value: 199 } }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
      );
    });
    const definitions = executor.definitions(context);
    expect(definitions).toHaveLength(202);
    const events = await drain(await createApiModelAdapter(apiOptions), {
      ...request(),
      tools: definitions,
      messages: [
        {
          id: "previous",
          role: "assistant",
          createdAt: "",
          content: "",
          toolCalls: [{ id: "past", name: "tool_199", input: { value: 199 } }],
        },
        {
          id: "result",
          role: "tool",
          createdAt: "",
          content: "done",
          toolCallId: "past",
        },
      ],
    });
    expect(body.tools).toHaveLength(128);
    expect(
      body.tools.some((tool: any) => tool.function.name === "tool_199"),
    ).toBe(false);
    expect(
      body.messages.find((entry: any) => entry.role === "assistant")
        .tool_calls[0].function.name,
    ).toBe("yomni_tool_call");
    const call = events.find((event) => event.type === "tool-call");
    expect(call).toMatchObject({
      id: "last",
      name: "tool_199",
      input: { value: 199 },
    });
    if (call?.type !== "tool-call")
      throw new Error("Expected the last catalog tool");
    expect(await executor.execute(call, context)).toContain(
      '"done":"tool_199"',
    );
    expect(calls).toEqual(["tool_199"]);
    expect(approvals).toEqual(["tool_199"]);
    granted.delete("yomni.fs.read");
    expect(
      await executor.execute({ ...call, id: "revoked" }, context),
    ).toContain("TOOL_UNAVAILABLE");
    expect(calls).toEqual(["tool_199"]);
  });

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
    const adapter = await createApiModelAdapter(apiOptions);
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
      await createApiModelAdapter({ ...apiOptions, providerId: "openai" }),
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
        await createApiModelAdapter({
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
      await createApiModelAdapter({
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
    await drain(await createApiModelAdapter(apiOptions));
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

  it("commits all valid parallel tool calls and large JSON arguments without an application quota", async () => {
    const text = "x".repeat(140_000);
    const result = message(
      Array.from({ length: 20 }, (_, index) => ({
        type: "toolCall" as const,
        id: `call-${index}`,
        name: "write",
        arguments: { text },
      })),
    );
    const source: PiStreamSource = {
      async *streamSimple() {
        for (let index = 0; index < result.content.length; index++) {
          yield {
            type: "toolcall_delta",
            delta: JSON.stringify({ text }),
            contentIndex: index,
            partial: result,
          };
        }
        yield { type: "done", reason: "toolUse", message: result };
      },
    };
    const events = await drain(new PiModelAdapter(source, model, "none"));
    const calls = events.filter((event) => event.type === "tool-call");
    expect(calls).toHaveLength(20);
    expect(calls.at(-1)).toEqual({
      type: "tool-call",
      id: "call-19",
      name: "write",
      input: { text },
    });
    expect(events.at(-1)?.type).toBe("completed");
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

  it.each([400, 401, 413])(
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
        drain(await createApiModelAdapter(apiOptions)),
      ).rejects.toMatchObject(
        status === 401 ? { acceptance: "rejected" } : { kind: "context" },
      );
    },
  );

  it.each([
    [400, "Too many images in this request.", "image-count"],
    [400, "Maximum number of images per day reached.", undefined],
    [400, "Model does not support images.", undefined],
    [401, "Too many images in this request.", undefined],
    [413, "Request payload too large.", "payload-size"],
  ])(
    "classifies HTTP %s with %s for media recovery",
    async (status, message, inputRejection) => {
      const fetch = vi.fn(async () =>
        new Response(JSON.stringify({ error: { message } }), { status }),
      );
      vi.stubGlobal("fetch", fetch);
      const adapter = await createApiModelAdapter(apiOptions);

      const failure = await drain(adapter).catch((error) => error);
      expect(failure).toMatchObject({ acceptance: "rejected" });
      expect(failure.inputRejection).toBe(inputRejection);
      expect(fetch).toHaveBeenCalledTimes(1);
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
    const events = await drain(await createApiModelAdapter(apiOptions));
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
