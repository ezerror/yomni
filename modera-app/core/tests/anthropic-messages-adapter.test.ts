import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunId, SessionId } from "@modera/contracts";
import { AnthropicMessagesAdapter } from "../apps/desktop/src/main/model/anthropic-messages-adapter";

afterEach(() => vi.unstubAllGlobals());

describe("AnthropicMessagesAdapter", () => {
  it.each([true, false])(
    "sends cache markers only when enabled (%s)",
    async (promptCaching) => {
      let payload = "";
      vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
        payload = String(init?.body);
        return new Response('data: {"type":"message_stop"}\n\n');
      });
      const adapter = new AnthropicMessagesAdapter({
        baseUrl: "https://example.test",
        apiKey: "",
        model: "test",
        reasoningEffort: "none",
        promptCaching,
      });
      for await (const _ of adapter.stream({
        sessionId: "s" as SessionId,
        runId: "r" as RunId,
        tools: [],
        signal: new AbortController().signal,
        messages: [
          { id: "sys", role: "system", content: "policy", createdAt: "" },
          { id: "u", role: "user", content: "task", createdAt: "" },
        ],
      })) {
        /* drain */
      }
      expect(payload.includes("cache_control")).toBe(promptCaching);
      expect(JSON.parse(payload).system).toEqual(
        promptCaching
          ? [
              {
                type: "text",
                text: "policy",
                cache_control: { type: "ephemeral" },
              },
            ]
          : "policy",
      );
    },
  );
  it("maps Anthropic text and thinking stream events", async () => {
    let body: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        [
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":0,"cache_read_input_tokens":20,"cache_creation_input_tokens":5}}}',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"分析"}}',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"完成"}}',
          'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":8}}',
          'event: message_stop\ndata: {"type":"message_stop"}',
        ].join("\n\n") + "\n\n",
      );
    });
    const adapter = new AnthropicMessagesAdapter({
      baseUrl: "https://api.anthropic.com",
      apiKey: "secret",
      model: "claude-test",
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
    expect(events).toEqual([
      { type: "thinking-delta", text: "分析" },
      { type: "text-delta", text: "完成" },
      {
        type: "completed",
        usage: {
          inputTokens: 35,
          outputTokens: 8,
          cacheReadTokens: 20,
          cacheWriteTokens: 5,
        },
      },
    ]);
    expect(body).toHaveProperty("output_config", { effort: "high" });
  });

  it("does not report an error frame as successful completion", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          'data: {"type":"error","error":{"message":"overloaded"}}\n\n',
        ),
    );
    const adapter = new AnthropicMessagesAdapter({
      baseUrl: "https://example.test",
      apiKey: "",
      model: "test",
      reasoningEffort: "none",
    });
    const drain = async () => {
      for await (const _event of adapter.stream({
        sessionId: "test" as SessionId,
        runId: "test" as RunId,
        messages: [],
        tools: [],
        signal: new AbortController().signal,
      })) {
        /* drain */
      }
    };
    await expect(drain()).rejects.toThrow("overloaded");
  });

  it("exposes presentation progress without executing an uncommitted tool call", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          [
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call","name":"write"}}',
            'data: {"type":"content_block_delta","index":0,"delta":{"partial_json":"{\\"path\\":\\"a\\"}"}}',
          ].join("\n\n") + "\n\n",
        ),
    );
    const adapter = new AnthropicMessagesAdapter({
      baseUrl: "https://example.test",
      apiKey: "",
      model: "test",
      reasoningEffort: "none",
    });
    const events: unknown[] = [];
    const drain = async () => {
      for await (const event of adapter.stream({
        sessionId: "s" as SessionId,
        runId: "r" as RunId,
        messages: [],
        tools: [],
        signal: new AbortController().signal,
      }))
        events.push(event);
    };
    await expect(drain()).rejects.toEqual(
      expect.objectContaining({ state: "tool-calls-complete" }),
    );
    expect(events).toEqual([
      {
        type: "tool-input-delta",
        id: "call",
        name: "write",
        delta: '{"path":"a"}',
      },
    ]);
  });
});
