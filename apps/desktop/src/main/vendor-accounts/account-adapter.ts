import type {
  Api,
  Context,
  Message,
  Model,
  Models,
  Usage,
} from "@earendil-works/pi-ai";
import type {
  ChatMessage,
  ModelAdapter,
  ModelRequest,
  ModelStreamEvent,
  ReasoningEffort,
  TokenUsage,
} from "@anypal/contracts";

const emptyUsage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function transcript(
  messages: readonly ChatMessage[],
  model: Model<Api>,
): Message[] {
  const names = new Map<string, string>();
  for (const message of messages)
    for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
  return messages.map((message): Message => {
    const timestamp = Date.parse(message.createdAt) || Date.now();
    if (message.role === "system")
      return { role: "system", content: message.content, timestamp };
    if (message.role === "user")
      return {
        role: "user",
        content: message.images?.length
          ? [
              ...(message.content
                ? [{ type: "text" as const, text: message.content }]
                : []),
              ...message.images.map((image) => ({
                type: "image" as const,
                data: image.data,
                mimeType: image.mimeType,
              })),
            ]
          : message.content,
        timestamp,
      };
    if (message.role === "tool")
      return {
        role: "toolResult",
        toolCallId: message.toolCallId ?? message.id,
        toolName: names.get(message.toolCallId ?? "") ?? "tool",
        content: [
          { type: "text", text: message.content },
          ...(message.images ?? []).map((image) => ({
            type: "image" as const,
            data: image.data,
            mimeType: image.mimeType,
          })),
        ],
        isError: message.outcome === "failed",
        timestamp,
      };
    return {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: [
        ...(message.thinking
          ? [{ type: "thinking" as const, thinking: message.thinking }]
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
      ],
      usage: emptyUsage,
      stopReason: message.toolCalls?.length ? "toolUse" : "stop",
      timestamp,
    };
  });
}

function usage(value: Usage): TokenUsage {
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

/** Provider wire protocol/auth stay in pi-ai; PAL retains its own agent harness. */
export class AccountModelAdapter implements ModelAdapter {
  constructor(
    private readonly models: Models,
    private readonly model: Model<Api>,
    private readonly reasoning: ReasoningEffort,
  ) {}
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    request.signal.throwIfAborted();
    const context: Context = {
      messages: transcript(request.messages, this.model),
      tools: request.tools.map((tool) => ({
        name: tool.id,
        description: tool.description,
        parameters: tool.inputSchema as never,
      })),
    };
    for await (const event of this.models.streamSimple(this.model, context, {
      signal: request.signal,
      sessionId: request.sessionId,
      ...(request.maxOutputTokens === undefined
        ? {}
        : { maxTokens: request.maxOutputTokens }),
      ...(this.reasoning === "default" || this.reasoning === "none"
        ? {}
        : { reasoning: this.reasoning }),
    })) {
      request.signal.throwIfAborted();
      if (event.type === "text_delta")
        yield { type: "text-delta", text: event.delta };
      if (event.type === "thinking_delta")
        yield { type: "thinking-delta", text: event.delta };
      if (event.type === "toolcall_end")
        yield {
          type: "tool-call",
          id: event.toolCall.id,
          name: event.toolCall.name,
          input: event.toolCall.arguments,
        };
      if (event.type === "error")
        throw new Error(event.error.errorMessage ?? "厂商账户模型请求失败");
      if (event.type === "done") {
        if (event.reason === "length") throw new Error("模型达到输出上限");
        yield { type: "completed", usage: usage(event.message.usage) };
      }
    }
  }
}
