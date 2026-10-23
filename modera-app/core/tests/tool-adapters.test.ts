import { afterEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "@modera/contracts";
import { OpenAiChatAdapter } from "../apps/desktop/src/main/model/openai-chat-adapter";
import { AnthropicMessagesAdapter } from "../apps/desktop/src/main/model/anthropic-messages-adapter";

afterEach(() => vi.unstubAllGlobals());
const options = {
  baseUrl: "https://example.test/v1",
  apiKey: "test",
  model: "test",
  reasoningEffort: "none" as const,
};
const request = {
  sessionId: "s",
  runId: "r",
  messages: [],
  tools: [
    {
      id: "echo",
      title: "Echo",
      description: "Echo",
      requiredPermissions: [],
      inputSchema: { type: "object" },
    },
  ],
  signal: new AbortController().signal,
} as unknown as ModelRequest;
it("OpenAI joins tool argument deltas and sends tool schemas", async () => {
  let body: Record<string, unknown> = {};
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return new Response(
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call",
                    function: { name: "echo", arguments: '{"text":' },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '"hi"}' } }],
              },
            },
          ],
        },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join("") + "data: [DONE]\n\n",
    );
  });
  const events = [];
  for await (const event of new OpenAiChatAdapter(options).stream(request))
    events.push(event);
  expect(body.tools).toHaveLength(1);
  expect(
    events.filter((event) => event.type === "tool-input-delta"),
  ).toHaveLength(2);
  expect(events.find((event) => event.type === "tool-call")).toEqual({
    type: "tool-call",
    id: "call",
    name: "echo",
    input: { text: "hi" },
  });
});
it("Anthropic preserves signed thinking and tool blocks for continuation", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        [
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "", signature: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "plan" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "signed" },
          },
          {
            type: "content_block_start",
            index: 1,
            content_block: {
              type: "tool_use",
              id: "call",
              name: "echo",
              input: {},
            },
          },
          {
            type: "content_block_delta",
            index: 1,
            delta: { type: "input_json_delta", partial_json: '{"text":"hi"}' },
          },
          { type: "message_stop" },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
      ),
  );
  const events = [];
  for await (const event of new AnthropicMessagesAdapter(options).stream(
    request,
  ))
    events.push(event);
  expect(events.find((event) => event.type === "model-blocks")).toMatchObject({
    blocks: [
      { type: "thinking", thinking: "plan", signature: "signed" },
      { type: "tool_use", input: { text: "hi" } },
    ],
  });
  expect(events.find((event) => event.type === "tool-call")).toMatchObject({
    id: "call",
    input: { text: "hi" },
  });
});
