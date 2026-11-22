import { createHash } from "node:crypto";
import type {
  AssistantMessage,
  Message,
  Tool,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { ModelInferenceTool as ToolDefinition } from "@yomni/contracts/model-inference";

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
    capacity?: number,
  ) {
    let selected = definitions;
    if (capacity !== undefined && definitions.length > capacity) {
      const infrastructure = new Set([
        routing?.dispatcher,
        routing?.search,
        "tool_result_read",
      ]);
      const priority = (id: string) =>
        id === routing?.dispatcher ? 2 : id === routing?.search ? 1 : 0;
      const required = definitions
        .filter((tool) => infrastructure.has(tool.id))
        .sort((left, right) => priority(left.id) - priority(right.id));
      if (!routing || !required.some((tool) => tool.id === routing.dispatcher))
        throw new Error(
          "This provider's tool capacity requires a caller-owned tool dispatcher",
        );
      const native = definitions
        .filter((tool) => !infrastructure.has(tool.id))
        .sort((left, right) =>
          left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
        )
        .slice(0, Math.max(0, capacity - required.length));
      selected = [...native, ...required];
    }
    this.names = new Set(selected.map((tool) => tool.id));
    this.routed = Boolean(
      this.routing && this.names.has(this.routing.dispatcher),
    );
    this.tools = selected.map((tool) => ({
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
    if (!this.routed) {
      const wireName = (name: string) => {
        if (/^[a-zA-Z0-9_-]{1,64}$/.test(name)) return name;
        const readable = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 45);
        return `${readable}_${createHash("sha256").update(name).digest("hex").slice(0, 16)}`;
      };
      return messages.map((message) => {
        if (message.role === "toolResult")
          return { ...message, toolName: wireName(message.toolName) };
        if (message.role !== "assistant") return message;
        return {
          ...message,
          content: message.content.map((block) =>
            block.type === "toolCall"
              ? { ...block, name: wireName(block.name) }
              : block,
          ),
        };
      });
    }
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
