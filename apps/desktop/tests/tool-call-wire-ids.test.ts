import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@anypal/contracts";
import { piReplay } from "@anypal/model-transport";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  anthropicMessages,
  openAiMessages,
} from "../../../tools/test-fixtures/model-wire";

const callId = "call_cdfedfaec5134584aff2895e63d39dfd";
const first = `${callId}|fc_02672feaabd6ec4d016ae36be924b881909a5f979e7e5a47ae`;
const second = `${callId}|fc_02672feaabd6ec4d016ae36c013b348190895d553a6b09bb6c`;
const history = (ids: string[]): ChatMessage[] => [
  {
    id: "assistant",
    role: "assistant",
    content: "",
    createdAt: "2026-10-30T00:00:00Z",
    toolCalls: ids.map((id, index) => ({
      id,
      name: "lookup",
      input: { index },
    })),
  },
  ...ids.map(
    (id, index): ChatMessage => ({
      id: `result-${index}`,
      role: "tool",
      toolCallId: id,
      content: `result ${index}`,
      createdAt: "2026-10-30T00:00:00Z",
    }),
  ),
];
async function wireIds(
  protocol: "chat" | "anthropic",
  messages: ChatMessage[],
) {
  const wire =
    protocol === "chat"
      ? await openAiMessages(messages)
      : await anthropicMessages(messages);
  if (protocol === "chat")
    return {
      calls: (wire[0]!.tool_calls as { id: string }[]).map((call) => call.id),
      results: wire.slice(1).map((message) => message.tool_call_id as string),
    };
  return {
    calls: (wire[0]!.content as { id: string }[]).map((block) => block.id),
    results: (wire[1]!.content as { tool_use_id: string }[]).map(
      (block) => block.tool_use_id,
    ),
  };
}

describe.each(["chat", "anthropic"] as const)(
  "%s tool call replay",
  (protocol) => {
    it("maps composite, long and invalid IDs without losing pairing, uniqueness or persisted identities", async () => {
      const ids = [
        first,
        second,
        "x".repeat(80) + "a",
        "x".repeat(80) + "b",
        "含 空格/+",
        "call-valid_1",
        "x".repeat(64),
      ];
      const messages = history(ids);
      const original = JSON.stringify(messages);
      const wire = await wireIds(protocol, messages);
      expect(wire.calls.every((id) => /^[a-zA-Z0-9_-]{1,64}$/.test(id))).toBe(
        true,
      );
      expect(new Set(wire.calls).size).toBe(ids.length);
      expect(wire.results).toEqual(wire.calls);
      expect(wire.calls.slice(-2)).toEqual(ids.slice(-2));
      expect(await wireIds(protocol, JSON.parse(original))).toEqual(wire);
      expect(JSON.stringify(messages)).toBe(original);
    });

    it("avoids collisions with a legal ID that resembles a mapped ID, independently of message order", async () => {
      const mapped = (await wireIds(protocol, history([first]))).calls[0]!;
      expect(mapped).not.toBe(first);
      const wire = await wireIds(protocol, history([first, mapped]));
      expect(wire.calls[0]).not.toBe(wire.calls[1]);
      expect(wire.calls[1]).toBe(mapped);
      expect(wire.results).toEqual(wire.calls);
      expect((await wireIds(protocol, history([mapped, first]))).calls).toEqual(
        [...wire.calls].reverse(),
      );
    });
  },
);

it.each(["anthropic", "another-provider"])(
  "replays signed thinking only for its original provider (%s), retaining tool/result pairing",
  async (provider) => {
    const messages = history([first]);
    const thinking = {
      type: "thinking",
      thinking: "Provider reasoning",
      signature: "signed-original",
    };
    messages[0] = {
      ...messages[0]!,
      thinking: thinking.thinking,
      // pi-ai parses Anthropic signature_delta into thinkingSignature. The bridge
      // persists piReplay's tagged source identity, not unowned native wire blocks.
      modelBlocks: piReplay({
        role: "assistant",
        api: "anthropic-messages",
        provider,
        model: "fixture",
        timestamp: 0,
        content: [
          {
            type: "thinking",
            thinking: thinking.thinking,
            thinkingSignature: thinking.signature,
          },
          {
            type: "toolCall",
            id: first,
            name: "lookup",
            arguments: { index: 0 },
          },
        ],
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
      } satisfies AssistantMessage),
    };
    const original = JSON.stringify(messages);
    const wire = await anthropicMessages(messages);
    const blocks = wire[0]!.content as Record<string, unknown>[];
    const results = wire[1]!.content as Record<string, unknown>[];
    if (provider === "anthropic") expect(blocks[0]).toEqual(thinking);
    else {
      expect(blocks.some((block) => block.type === "thinking")).toBe(false);
      expect(JSON.stringify(blocks)).not.toContain(thinking.signature);
    }
    const call = blocks.find((block) => block.type === "tool_use")!;
    expect(call.id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(results[0]!.tool_use_id).toBe(call.id);
    expect(JSON.stringify(messages)).toBe(original);
  },
);
