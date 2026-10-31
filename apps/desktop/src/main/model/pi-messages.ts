import type {
  Api,
  AssistantMessage,
  Message,
  Model,
  Usage,
} from "@earendil-works/pi-ai";
import type { ChatMessage, TokenUsage } from "@anypal/contracts";
import { toolCallWireIds } from "./tool-call-wire-ids";

const emptyUsage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function piUsage(value: Usage): TokenUsage {
  return {
    inputTokens: value.input + value.cacheRead + value.cacheWrite,
    outputTokens: value.output,
    cacheReadTokens: value.cacheRead,
    cacheWriteTokens: value.cacheWrite,
    ...(value.reasoning === undefined
      ? {}
      : { reasoningTokens: value.reasoning }),
  };
}

/** Keep provider identity and opaque signatures in PAL's existing replay-block field. */
export function piReplay(message: AssistantMessage): Record<string, unknown>[] {
  return [
    {
      type: "pal.pi-message",
      api: message.api,
      provider: message.provider,
      model: message.model,
      content: structuredClone(message.content),
    },
  ];
}

export function piMessages(
  messages: readonly ChatMessage[],
  model: Model<Api>,
): Message[] {
  const aliases = toolCallWireIds(
    messages,
    model.api === "openai-completions" && model.provider === "openai" ? 40 : 64,
  );
  const wireId =
    model.api === "openai-completions" || model.api === "anthropic-messages"
      ? aliases
      : (id: string) => id;
  const names = new Map(
    messages.flatMap((message) =>
      (message.toolCalls ?? []).map((call) => [call.id, call.name] as const),
    ),
  );
  return messages.map((message): Message => {
    const timestamp = Date.parse(message.createdAt) || 0;
    if (message.role === "system")
      return { role: "system", content: message.content, timestamp };
    if (message.role === "user")
      return {
        role: "user",
        timestamp,
        content: message.images?.length
          ? [
              ...(message.content
                ? [{ type: "text" as const, text: message.content }]
                : []),
              ...message.images.map((image) => ({
                type: "image" as const,
                ...image,
              })),
            ]
          : message.content,
      };
    if (message.role === "tool")
      return {
        role: "toolResult",
        timestamp,
        toolCallId: wireId(message.toolCallId ?? message.id),
        toolName: names.get(message.toolCallId ?? "") ?? "tool",
        content: [
          { type: "text", text: message.content },
          ...(message.images ?? []).map((image) => ({
            type: "image" as const,
            ...image,
          })),
        ],
        isError: message.outcome === "failed",
      };
    const saved = message.modelBlocks?.find(
      (block) => block.type === "pal.pi-message",
    );
    let content: AssistantMessage["content"] = [
      ...(message.thinking !== undefined
        ? [
            {
              type: "thinking" as const,
              thinking: message.thinking,
              ...(model.api === "openai-completions"
                ? { thinkingSignature: "reasoning_content" }
                : {}),
            },
          ]
        : []),
      ...(message.content
        ? [{ type: "text" as const, text: message.content }]
        : []),
      ...(message.toolCalls ?? []).map((call) => ({
        type: "toolCall" as const,
        id: call.id,
        name: call.name,
        arguments: call.input as Record<string, never>,
      })),
    ];
    if (saved && Array.isArray(saved.content)) {
      const blocks = saved.content as AssistantMessage["content"];
      // Compaction may replace visible content. Never resurrect it from replay metadata.
      const text = blocks
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
      const thinking = blocks
        .filter((block) => block.type === "thinking")
        .map((block) => block.thinking)
        .join("");
      if (
        text === message.content &&
        thinking === (message.thinking ?? "") &&
        JSON.stringify(
          blocks
            .filter((block) => block.type === "toolCall")
            .map((block) => ({
              id: block.id,
              name: block.name,
              input: block.arguments,
            })),
        ) ===
          JSON.stringify(
            (message.toolCalls ?? []).map((call) => ({
              id: call.id,
              name: call.name,
              input: call.input,
            })),
          )
      )
        content = structuredClone(blocks);
    } else if (model.api === "anthropic-messages" && message.modelBlocks) {
      // Read existing Anthropic histories without migrating or rewriting saved chats.
      content = message.modelBlocks.flatMap(
        (block): AssistantMessage["content"] => {
          if (block.type === "thinking")
            return [
              {
                type: "thinking",
                thinking: String(block.thinking ?? ""),
                thinkingSignature: String(block.signature ?? ""),
              },
            ];
          if (block.type === "redacted_thinking")
            return [
              {
                type: "thinking",
                thinking: "",
                thinkingSignature: String(block.data ?? ""),
                redacted: true,
              },
            ];
          if (block.type === "text")
            return [{ type: "text", text: String(block.text ?? "") }];
          if (block.type === "tool_use")
            return [
              {
                type: "toolCall",
                id: String(block.id),
                name: String(block.name),
                arguments: block.input as Record<string, never>,
              },
            ];
          return [];
        },
      );
    }
    return {
      role: "assistant",
      timestamp,
      content: content.map((block) =>
        block.type === "toolCall" ? { ...block, id: wireId(block.id) } : block,
      ),
      api: typeof saved?.api === "string" ? saved.api : model.api,
      provider:
        typeof saved?.provider === "string" ? saved.provider : model.provider,
      model: typeof saved?.model === "string" ? saved.model : model.id,
      usage: emptyUsage,
      stopReason: message.toolCalls?.length ? "toolUse" : "stop",
    };
  });
}
