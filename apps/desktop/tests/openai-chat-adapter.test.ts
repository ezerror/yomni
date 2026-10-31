import { createApiModelAdapter } from "../src/main/model/pi-api-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, RunId, SessionId } from "@anypal/contracts";

afterEach(() => vi.unstubAllGlobals());

describe("pi-ai OpenAI Chat transport", () => {
  it("applies memory inference parameters while retaining the host messages and model", async () => {
    let body: any;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    const adapter = createApiModelAdapter({
      baseUrl: "https://fixture.test/v1",
      model: "host-model",
      reasoningEffort: "none",
      apiKey: "",
      maxOutputTokens: 2048,
      extraBody: {
        temperature: 0.1,
        model: "other",
        messages: [],
        stream: false,
      },
    });
    for await (const _ of adapter.stream({
      sessionId: "s" as SessionId,
      runId: "r" as RunId,
      messages: [
        {
          id: "u",
          role: "user",
          content: "Extract this evidence",
          createdAt: new Date().toISOString(),
        },
      ],
      tools: [],
      signal: new AbortController().signal,
    })) {
      /* drain */
    }
    expect(body).toMatchObject({
      temperature: 0.1,
      model: "host-model",
      max_tokens: 2048,
      stream: true,
      messages: [{ role: "user", content: "Extract this evidence" }],
    });
  });
  it.each([
    ["https://api.deepseek.com", "custom-alias", "high"],
    ["https://gateway.test/v1", "deepseek/deepseek-reasoner", "high"],
    ["https://api.deepseek.com/v1", "deepseek-chat", "none"],
  ] as const)(
    "replays all assistant reasoning for %s (%s, %s)",
    async (baseUrl, model, reasoningEffort) => {
      let body: any;
      vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
        body = JSON.parse(String(init?.body));
        const missing = body.messages.some(
          (message: any) =>
            message.role === "assistant" &&
            typeof message.reasoning_content !== "string",
        );
        return missing
          ? new Response(
              "The `reasoning_content` in the thinking mode must be passed back to the API.",
              { status: 400 },
            )
          : new Response(
              'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            );
      });
      const messages = [
        { role: "assistant", content: "Context handoff" },
        {
          role: "assistant",
          content: "Earlier answer",
          thinking: "original reasoning",
        },
        { role: "user", content: "Continue" },
        {
          role: "assistant",
          content: "",
          thinking: "",
          toolCalls: [{ id: "call", name: "lookup", input: {} }],
        },
        { role: "tool", content: "result", toolCallId: "call" },
      ].map((message, index) => ({
        ...message,
        id: String(index),
        createdAt: "2026-09-14T00:00:00Z",
      })) as ChatMessage[];
      const before = JSON.stringify(messages);
      const adapter = createApiModelAdapter({
        baseUrl,
        model,
        reasoningEffort,
        apiKey: "",
      });
      for await (const _ of adapter.stream({
        sessionId: "s" as SessionId,
        runId: "r" as RunId,
        messages,
        tools: [],
        signal: new AbortController().signal,
      })) {
        /* drain */
      }
      expect(
        body.messages
          .filter((message: any) => message.role === "assistant")
          .map((message: any) => message.reasoning_content),
      ).toEqual(["", "original reasoning", ""]);
      expect(body.messages[2]).not.toHaveProperty("reasoning_content");
      expect(body.thinking).toEqual({
        type: reasoningEffort === "none" ? "disabled" : "enabled",
      });
      expect(JSON.stringify(messages)).toBe(before);
    },
  );
  it("preserves provider phase metadata without inventing it", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          'data: {"choices":[{"delta":{"phase":"commentary","content":"Inspecting"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        ),
    );
    const adapter = createApiModelAdapter({
      baseUrl: "https://example.test/v1",
      apiKey: "",
      model: "test",
      reasoningEffort: "none",
    });
    const events = [];
    for await (const event of adapter.stream({
      sessionId: "s" as SessionId,
      runId: "r" as RunId,
      messages: [],
      tools: [],
      signal: new AbortController().signal,
    }))
      events.push(event);
    expect(events.slice(0, 2)).toEqual([
      { type: "message-phase", phase: "commentary" },
      { type: "text-delta", text: "Inspecting" },
    ]);
  });
  it("parses split SSE text, thinking and usage with one completion", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"先分析"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"你',
      '好"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ];
    let requestBody: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const chunk of chunks)
              controller.enqueue(encoder.encode(chunk));
            controller.close();
          },
        }),
      );
    });
    const adapter = createApiModelAdapter({
      baseUrl: "https://example.test/v1",
      apiKey: "secret",
      model: "test-model",
      reasoningEffort: "high",
    });
    const events = [];
    for await (const event of adapter.stream({
      sessionId: "00000000-0000-0000-0000-000000000001" as SessionId,
      runId: "00000000-0000-0000-0000-000000000002" as RunId,
      messages: [],
      tools: [],
      signal: new AbortController().signal,
    }))
      events.push(event);

    expect(events.filter((event) => event.type !== "model-blocks")).toEqual([
      { type: "thinking-delta", text: "先分析" },
      { type: "text-delta", text: "你好" },
      {
        type: "completed",
        usage: {
          inputTokens: 12,
          outputTokens: 3,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
        },
      },
    ]);
    expect(requestBody?.reasoning_effort).toBe("high");
  });

  it("omits reasoning_effort when thinking is disabled", async () => {
    let requestBody: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    const adapter = createApiModelAdapter({
      baseUrl: "https://example.test/v1",
      apiKey: "",
      model: "test-model",
      reasoningEffort: "none",
    });
    for await (const _event of adapter.stream({
      sessionId: "00000000-0000-0000-0000-000000000001" as SessionId,
      runId: "00000000-0000-0000-0000-000000000002" as RunId,
      messages: [],
      tools: [],
      signal: new AbortController().signal,
    })) {
      // Drain the stream.
    }
    expect(requestBody).not.toHaveProperty("reasoning_effort");
    expect(requestBody).not.toHaveProperty("thinking");
  });

  it.each([
    [
      'data: {"choices":[{"delta":{"reasoning_content":"分析"}}]}\n\n',
      "thinking-only",
    ],
    ['data: {"choices":[{"delta":{"content":"部分"}}]}\n\n', "text-partial"],
    [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call","function":{"name":"write","arguments":"{\\\"path\\\":"}}]}}]}\n\n',
      "tool-arguments-partial",
    ],
  ] as const)("classifies an unfinished stream as %s", async (body, state) => {
    vi.stubGlobal("fetch", async () => new Response(body));
    const adapter = createApiModelAdapter({
      baseUrl: "https://example.test/v1",
      apiKey: "",
      model: "test-model",
      reasoningEffort: "none",
    });
    const drain = async () => {
      for await (const _ of adapter.stream({
        sessionId: "s" as SessionId,
        runId: "r" as RunId,
        messages: [],
        tools: [],
        signal: new AbortController().signal,
      })) {
        // Drain.
      }
    };
    await expect(drain()).rejects.toEqual(expect.objectContaining({ state }));
  });
});
