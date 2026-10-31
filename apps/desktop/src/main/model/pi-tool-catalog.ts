import type {
  AssistantMessage,
  JsonObject,
  Message,
  Tool,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@anypal/contracts";

const schemaMaps = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies",
]);
const schemaChildren = new Set([
  "items",
  "additionalItems",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "contains",
  "propertyNames",
  "if",
  "then",
  "else",
  "not",
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
  "contentSchema",
]);

function object(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Local references still address their original schema after nesting it in a choice. */
function nestedSchema(
  schema: Readonly<Record<string, unknown>>,
  pointer: string,
): Record<string, unknown> {
  const visit = (value: unknown, scoped = false): unknown => {
    if (Array.isArray(value)) return value.map((item) => visit(item, scoped));
    if (!value || typeof value !== "object") return value;
    const node = value as Record<string, unknown>;
    scoped ||= typeof node.$id === "string";
    return Object.fromEntries(
      Object.entries(node).map(([key, item]) => {
        if (
          !scoped &&
          key === "$ref" &&
          typeof item === "string" &&
          (item === "#" || item.startsWith("#/"))
        )
          return [key, pointer + item.slice(1)];
        if (
          schemaMaps.has(key) &&
          item &&
          typeof item === "object" &&
          !Array.isArray(item)
        )
          return [
            key,
            Object.fromEntries(
              Object.entries(item).map(([name, child]) => [
                name,
                visit(child, scoped),
              ]),
            ),
          ];
        return [
          key,
          schemaChildren.has(key) ? visit(item, scoped) : structuredClone(item),
        ];
      }),
    );
  };
  return visit(schema) as Record<string, unknown>;
}

/** Transport-only packaging. Every resulting call still goes through the original executor. */
export class PiToolCatalog {
  readonly tools: Tool[];
  private readonly overflow: ReadonlyMap<string, ToolDefinition>;
  private readonly router: string | undefined;

  constructor(definitions: readonly ToolDefinition[], limit = 128) {
    const direct =
      definitions.length > limit
        ? definitions.slice(0, limit - 1)
        : definitions;
    const overflow = definitions.slice(direct.length);
    this.overflow = new Map(overflow.map((tool) => [tool.id, tool]));
    this.tools = direct.map((tool) => ({
      name: tool.id,
      description: tool.description,
      parameters: tool.inputSchema as never,
    }));
    if (!overflow.length) return;
    const names = new Set(definitions.map((tool) => tool.id));
    let router = "pal_tool_dispatch";
    for (let suffix = 1; names.has(router); suffix++)
      router = `pal_tool_dispatch_${suffix}`;
    this.router = router;
    this.tools.push({
      name: router,
      description:
        "Call an additional available tool. Choose its exact tool name and supply its input using the corresponding schema. Each call performs one operation with the tool's normal permissions and approval.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["call"],
        properties: {
          call: {
            anyOf: overflow.map((tool, index) => ({
              type: "object",
              title: tool.title,
              description: tool.description,
              additionalProperties: false,
              required: ["tool", "input"],
              properties: {
                tool: { type: "string", enum: [tool.id] },
                input: nestedSchema(
                  tool.inputSchema,
                  `#/properties/call/anyOf/${index}/properties/input`,
                ),
              },
            })),
          },
        },
      } as never,
    });
  }

  isRouted(call: ToolCall): boolean {
    return this.router !== undefined && call.name === this.router;
  }

  original(call: ToolCall): ToolCall {
    if (!this.isRouted(call)) return call;
    const selection = call.arguments.call;
    if (
      !object(selection) ||
      typeof selection.tool !== "string" ||
      !this.overflow.has(selection.tool) ||
      !object(selection.input)
    )
      throw new Error("Choose an available tool and provide its input object");
    return { ...call, name: selection.tool, arguments: selection.input };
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
    if (!this.router) return messages;
    return messages.map((message) => {
      if (message.role === "toolResult")
        return this.overflow.has(message.toolName)
          ? { ...message, toolName: this.router! }
          : message;
      if (message.role !== "assistant") return message;
      return {
        ...message,
        content: message.content.map((block) =>
          block.type === "toolCall" && this.overflow.has(block.name)
            ? {
                ...block,
                name: this.router!,
                arguments: {
                  call: { tool: block.name, input: block.arguments },
                },
              }
            : block,
        ),
      };
    });
  }
}
