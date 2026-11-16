import { transportRequest } from "./fixtures/transport-request";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiModelAdapter } from "../src/pi-api-adapter";
import {
  anthropicStart,
  anthropicDone,
  anthropicStream,
} from "./fixtures/model-streams";

afterEach(() => vi.unstubAllGlobals());
const request = {
  ...transportRequest(),
  tools: [],
  messages: [],
  signal: new AbortController().signal,
};
const adapter = async (options = {}) =>
  await createApiModelAdapter({
    protocol: "anthropic-messages",
    baseUrl: "https://example.test",
    apiKey: "",
    model: "test",
    reasoningEffort: "none",
    ...options,
  });

describe("pi-ai Anthropic transport", () => {
  it.each([true, false])(
    "sends cache markers only when enabled (%s)",
    async (promptCaching) => {
      let body: any;
      vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return new Response(
          anthropicStream([anthropicStart, ...anthropicDone]),
        );
      });
      for await (const _ of (await adapter({ promptCaching })).stream({
        ...request,
        messages: [
          { id: "sys", role: "system", content: "policy", createdAt: "" },
          { id: "u", role: "user", content: "task", createdAt: "" },
        ],
      })) {
        /* drain */
      }
      expect(JSON.stringify(body).includes("cache_control")).toBe(
        promptCaching,
      );
      expect(body.system[0].text).toBe("policy");
    },
  );

  it("maps Anthropic text, signed thinking and cached usage", async () => {
    let body: any;
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(
        anthropicStream([
          {
            ...anthropicStart,
            message: {
              ...anthropicStart.message,
              usage: {
                input_tokens: 10,
                output_tokens: 0,
                cache_read_input_tokens: 20,
                cache_creation_input_tokens: 5,
              },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "", signature: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "analysis" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "signed" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "done" },
          },
          { type: "content_block_stop", index: 1 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 8 },
          },
          { type: "message_stop" },
        ]),
      );
    });
    const events = [];
    for await (const event of (
      await adapter({ reasoningEffort: "high" })
    ).stream(request))
      events.push(event);
    expect(events).toEqual(
      expect.arrayContaining([
        { type: "thinking-delta", text: "analysis" },
        { type: "text-delta", text: "done" },
        {
          type: "completed",
          usage: {
            inputTokens: 35,
            outputTokens: 8,
            cacheReadTokens: 20,
            cacheWriteTokens: 5,
          },
        },
      ]),
    );
    expect(events.find((e) => e.type === "model-blocks")).toMatchObject({
      blocks: [
        {
          type: "yomni.pi-message",
          content: expect.arrayContaining([
            {
              type: "thinking",
              thinking: "analysis",
              thinkingSignature: "signed",
            },
          ]),
        },
      ],
    });
    expect(body.output_config).toEqual({ effort: "high" });
  });

  it("does not report an error frame as successful completion", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          anthropicStream([
            anthropicStart,
            {
              type: "error",
              error: { type: "overloaded_error", message: "overloaded" },
            },
          ]),
        ),
    );
    await expect(
      (async () => {
        for await (const _ of (await adapter()).stream(request)) {
        }
      })(),
    ).rejects.toThrow("overloaded");
  });

  it("exposes presentation progress without executing an uncommitted tool call", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          anthropicStream([
            anthropicStart,
            {
              type: "content_block_start",
              index: 0,
              content_block: {
                type: "tool_use",
                id: "call",
                name: "write",
                input: {},
              },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: '{"path":"a"}' },
            },
          ]),
        ),
    );
    const events: unknown[] = [];
    await expect(
      (async () => {
        for await (const event of (await adapter()).stream(request))
          events.push(event);
      })(),
    ).rejects.toMatchObject({ state: "tool-calls-complete" });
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
