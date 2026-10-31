import type {
  AssistantMessage,
  Message,
  Tool,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@anypal/contracts";
import { TOOL_CALL_NAME, TOOL_SEARCH_NAME } from "@anypal/agent-host";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Protocol projection only. Catalog selection and discovery belong to the Agent host. */
export class PiToolCatalog {
  readonly tools: Tool[];
  private readonly names: ReadonlySet<string>;
  private readonly routed: boolean;
  constructor(definitions: readonly ToolDefinition[]) {
    this.names = new Set(definitions.map((tool) => tool.id));
    this.routed = this.names.has(TOOL_CALL_NAME);
    this.tools = definitions.map((tool) => ({
      name: tool.id,
      description: tool.description,
      parameters: tool.inputSchema as never,
    }));
  }
  isRouted(call: ToolCall): boolean {
    return this.routed && call.name === TOOL_CALL_NAME;
  }
  original(call: ToolCall): ToolCall {
    if (!this.isRouted(call)) return call;
    const { tool, input } = call.arguments;
    if (
      typeof tool !== "string" ||
      !/^[a-zA-Z0-9_]{1,64}$/.test(tool) ||
      tool === TOOL_CALL_NAME ||
      tool === TOOL_SEARCH_NAME ||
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
          ? { ...message, toolName: TOOL_CALL_NAME }
          : message;
      if (message.role !== "assistant") return message;
      return {
        ...message,
        content: message.content.map((block) =>
          block.type === "toolCall" && deferred(block.name)
            ? {
                ...block,
                name: TOOL_CALL_NAME,
                arguments: { tool: block.name, input: block.arguments },
              }
            : block,
        ),
      };
    });
  }
}
