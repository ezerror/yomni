import type {
  AssistantMessage,
  Message,
  Tool,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { ModelInferenceTool as ToolDefinition } from "@anypal/contracts/model-inference";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Protocol projection only. Catalog selection and discovery belong to the Agent host. */
export class PiToolCatalog {
  readonly tools: Tool[];
  private readonly names: ReadonlySet<string>;
  private readonly routed: boolean;
  constructor(
    definitions: readonly ToolDefinition[],
    private readonly routing?: {
      readonly dispatcher: string;
      readonly search?: string;
    },
  ) {
    this.names = new Set(definitions.map((tool) => tool.id));
    this.routed = Boolean(
      this.routing && this.names.has(this.routing.dispatcher),
    );
    this.tools = definitions.map((tool) => ({
      name: tool.id,
      description: tool.description,
      parameters: tool.inputSchema as never,
    }));
  }
  isRouted(call: ToolCall): boolean {
    return this.routed && call.name === this.routing?.dispatcher;
  }
  original(call: ToolCall): ToolCall {
    if (!this.isRouted(call)) return call;
    const { tool, input } = call.arguments;
    if (
      typeof tool !== "string" ||
      !/^[a-zA-Z0-9_]{1,64}$/.test(tool) ||
      tool === this.routing?.dispatcher ||
      tool === this.routing?.search ||
      !object(input)
    )
      throw new Error("Choose an available tool and provide its input object");
    // Authority is checked by the original scoped executor, again at execution time.
    return { ...call, name: tool, arguments: input as ToolCall["arguments"] };
  }
  replay(message: AssistantMessage): AssistantMessage {
    return {
      ...message,
      content: message.content.map((block) =>
        block.type === "toolCall" ? this.original(block) : block,
      ),
    };
  }
  messages(messages: Message[]): Message[] {
    if (!this.routed) return messages;
    const deferred = (name: string) => !this.names.has(name);
    return messages.map((message) => {
      if (message.role === "toolResult")
        return deferred(message.toolName)
          ? { ...message, toolName: this.routing!.dispatcher }
          : message;
      if (message.role !== "assistant") return message;
      return {
        ...message,
        content: message.content.map((block) =>
          block.type === "toolCall" && deferred(block.name)
            ? {
                ...block,
                name: this.routing!.dispatcher,
                arguments: { tool: block.name, input: block.arguments },
              }
            : block,
        ),
      };
    });
  }
}
