import { transportRequest } from "./fixtures/transport-request";
import { anthropicStart } from "./fixtures/model-streams";
import { createApiModelAdapter } from "../src/pi-api-adapter";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/model-transport";

afterEach(() => vi.unstubAllGlobals());
const options = {
  baseUrl: "https://example.test/v1",
  apiKey: "test",
  model: "test",
  reasoningEffort: "none" as const,
};
const request = {
  ...transportRequest(),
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
        .join("") +
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    );
  });
  const events = [];
  for await (const event of (await createApiModelAdapter(options)).stream(
    request,
  ))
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
          anthropicStart,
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
          { type: "content_block_stop", index: 0 },
          { type: "content_block_stop", index: 1 },
          {
            type: "message_delta",
            delta: { stop_reason: "tool_use", stop_sequence: null },
            usage: { output_tokens: 0 },
          },
          { type: "message_stop" },
        ]
          .map(
            (event) =>
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
          )
          .join(""),
      ),
  );
  const events = [];
  for await (const event of (
    await createApiModelAdapter({
      ...options,
      protocol: "anthropic-messages",
    })
  ).stream(request))
    events.push(event);
  expect(events.find((event) => event.type === "model-blocks")).toMatchObject({
    blocks: [
      {
        type: "yomni.pi-message",
        content: [
          { type: "thinking", thinking: "plan", thinkingSignature: "signed" },
          { type: "toolCall", arguments: { text: "hi" } },
        ],
      },
    ],
  });
  expect(events.find((event) => event.type === "tool-call")).toMatchObject({
    id: "call",
    input: { text: "hi" },
  });
});
