import { createHash } from "node:crypto";
import type {
  ModelInferenceMessage,
  ModelInferenceTool,
} from "@yomni/contracts/model-inference";
import type {
  ModelProtocol,
  ReasoningEffort,
} from "@yomni/contracts/model-profiles";

export type HarnessProtocol = "anthropic-messages" | "openai-responses";
type ObjectValue = Record<string, unknown>;
export interface ToolIdentity {
  name: string;
  namespace?: string;
  custom: boolean;
  search?: boolean;
}

export class UnsupportedHarnessRequest extends Error {}
function unsupported(feature: string): never {
  throw new UnsupportedHarnessRequest(
    `This model route cannot represent ${feature}`,
  );
}
function record(value: unknown): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return unsupported("a malformed content item");
  return value as ObjectValue;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) return unsupported("a malformed list");
  return value;
}
function string(value: unknown): string {
  if (typeof value !== "string") return unsupported("a missing text field");
  return value;
}
function scalarText(value: unknown): string {
  if (typeof value === "string") return value;
  return list(value)
    .map((raw) => {
      const block = record(raw);
      if (
        !["text", "input_text", "output_text", "summary_text"].includes(
          String(block.type),
        )
      )
        return unsupported(String(block.type));
      return string(block.text);
    })
    .join("\n");
}

function wireName(name: string, namespace?: string): string {
  if (!namespace && /^[\w-]{1,64}$/.test(name)) return name;
  const digest = createHash("sha256")
    .update(JSON.stringify([namespace, name]))
    .digest("hex")
    .slice(0, 16);
  return `${name.replace(/[^\w-]/g, "_").slice(0, 46)}_${digest}`;
}

/** Translate only client-owned tools; the gateway never invokes any of them. */
function toolCatalog(raw: unknown, protocol: HarnessProtocol) {
  const tools: ModelInferenceTool[] = [];
  const identities = new Map<string, ToolIdentity>();
  function add(raw: unknown, namespace?: string) {
    const tool = record(raw);
    if (tool.type === "namespace" && protocol === "openai-responses") {
      list(tool.tools).forEach((child) => add(child, string(tool.name)));
      return;
    }
    const custom = protocol === "openai-responses" && tool.type === "custom";
    const search =
      protocol === "openai-responses" &&
      tool.type === "tool_search" &&
      tool.execution === "client";
    if (
      tool.type !== undefined &&
      tool.type !== "function" &&
      tool.type !== "custom" &&
      !search
    )
      unsupported(`the ${String(tool.type)} tool`);
    const name = search ? "tool_search" : string(tool.name);
    const id = wireName(name, namespace);
    if (identities.has(id)) unsupported(`duplicate tool "${name}"`);
    identities.set(id, {
      name,
      ...(namespace ? { namespace } : {}),
      custom,
      ...(search ? { search } : {}),
    });
    const description =
      typeof tool.description === "string" ? tool.description : "";
    const inputSchema = custom
      ? {
          type: "object",
          properties: { input: { type: "string" } },
          required: ["input"],
          additionalProperties: false,
        }
      : record(
          tool.input_schema ??
            tool.parameters ?? { type: "object", properties: {} },
        );
    const grammar =
      custom && tool.format ? record(tool.format).definition : undefined;
    tools.push({
      id,
      description:
        typeof grammar === "string"
          ? `${description}\n\nInput grammar:\n${grammar}`
          : description,
      inputSchema,
    });
  }
  list(raw ?? []).forEach((tool) => add(tool));
  return { tools, identities };
}

export function decodeHarnessRequest(
  body: ObjectValue,
  protocol: HarnessProtocol,
  target: ModelProtocol,
) {
  if (body.previous_response_id || body.conversation)
    unsupported("provider-stored conversation references");
  const { tools, identities } = toolCatalog(body.tools, protocol);
  const messages: ModelInferenceMessage[] = [];
  const append = (
    role: ModelInferenceMessage["role"],
    content: string,
    extra: Partial<ModelInferenceMessage> = {},
  ) => {
    messages.push({
      id: String(messages.length + 1),
      createdAt: "1970-01-01T00:00:00.000Z",
      role,
      content,
      ...extra,
    });
  };
  const assistantCall = (id: string, name: string, input: ObjectValue) => {
    const call = { id, name, input };
    const last = messages.at(-1);
    if (last?.role === "assistant")
      messages[messages.length - 1] = {
        ...last,
        toolCalls: [...(last.toolCalls ?? []), call],
      };
    else append("assistant", "", { toolCalls: [call] });
  };
  function content(
    role: ModelInferenceMessage["role"],
    value: unknown,
    extra: Partial<ModelInferenceMessage> = {},
  ) {
    if (typeof value === "string") return append(role, value, extra);
    let texts: string[] = [],
      images: { mimeType: string; data: string }[] = [];
    const flush = () => {
      if (texts.length || images.length)
        append(role, texts.join("\n"), {
          ...extra,
          ...(images.length ? { images } : {}),
        });
      texts = [];
      images = [];
    };
    for (const raw of list(value)) {
      const block = record(raw);
      switch (block.type) {
        case "text":
        case "input_text":
        case "output_text":
          texts.push(string(block.text));
          break;
        case "input_image":
        case "image": {
          if (role !== "user" && role !== "tool")
            unsupported("images in this message role");
          if (block.source) {
            const source = record(block.source);
            if (source.type !== "base64") unsupported("a remote image");
            images.push({
              mimeType: string(source.media_type),
              data: string(source.data),
            });
          } else {
            const data = /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/.exec(
              string(block.image_url),
            );
            if (!data) unsupported("a remote image");
            images.push({ mimeType: data[1]!, data: data[2]! });
          }
          break;
        }
        case "tool_use":
          flush();
          assistantCall(
            string(block.id),
            wireName(string(block.name)),
            record(block.input),
          );
          break;
        case "tool_result":
          flush();
          content("tool", block.content ?? "", {
            toolCallId: string(block.tool_use_id),
            outcome: block.is_error ? "failed" : "completed",
          });
          break;
        case "thinking":
        case "redacted_thinking":
          // A different protocol cannot replay the originating vendor's signed private state.
          break;
        default:
          unsupported(String(block.type));
      }
    }
    if (role === "tool" && !texts.length && !images.length)
      append(role, "", extra);
    else flush();
  }
  const system = body.system ?? body.instructions;
  if (system) append("system", scalarText(system));
  const input = protocol === "anthropic-messages" ? body.messages : body.input;
  if (typeof input === "string") append("user", input);
  else
    for (const raw of list(input)) {
      const item = record(raw);
      switch (item.type) {
        case "function_call":
        case "custom_tool_call": {
          const name = wireName(
            string(item.name),
            typeof item.namespace === "string" ? item.namespace : undefined,
          );
          let args: ObjectValue;
          if (item.type === "custom_tool_call")
            args = { input: string(item.input) };
          else {
            try {
              args = record(JSON.parse(string(item.arguments)));
            } catch {
              return unsupported("malformed function arguments");
            }
          }
          assistantCall(string(item.call_id), name, args);
          break;
        }
        case "function_call_output":
        case "custom_tool_call_output":
          content("tool", item.output, { toolCallId: string(item.call_id) });
          break;
        case "tool_search_call":
          if (item.execution !== "client")
            unsupported("server-executed tool search");
          assistantCall(
            string(item.call_id),
            "tool_search",
            record(item.arguments),
          );
          break;
        case "tool_search_output":
        case "tool_search_call_output": {
          const result = item.tools ?? item.output;
          append(
            "tool",
            typeof result === "string" ? result : JSON.stringify(result),
            { toolCallId: string(item.call_id) },
          );
          break;
        }
        case "reasoning":
          // Reasoning signatures refer to the originating endpoint only.
          break;
        case undefined:
        case "message": {
          const role = item.role === "developer" ? "system" : item.role;
          if (role !== "system" && role !== "user" && role !== "assistant")
            unsupported("an unknown message role");
          content(role, item.content);
          break;
        }
        default:
          unsupported(String(item.type));
      }
    }
  const extraBody: ObjectValue = {};
  for (const key of ["temperature", "top_p"])
    if (typeof body[key] === "number") extraBody[key] = body[key];
  const choice = body.tool_choice;
  if (choice) {
    const value =
      typeof choice === "string" ? { type: choice } : record(choice);
    const named = value.type === "function" || value.type === "tool";
    const mode = value.type === "any" ? "required" : value.type;
    if (!named && !["auto", "required", "none"].includes(String(mode)))
      unsupported("the requested tool selection");
    if (target === "anthropic-messages") {
      extraBody.tool_choice = named
        ? { type: "tool", name: wireName(string(value.name)) }
        : { type: mode === "required" ? "any" : mode };
    } else if (named) {
      const name = wireName(string(value.name));
      extraBody.tool_choice =
        target === "openai-chat"
          ? { type: "function", function: { name } }
          : { type: "function", name };
    } else extraBody.tool_choice = mode;
  }
  if (
    target !== "anthropic-messages" &&
    typeof body.parallel_tool_calls === "boolean"
  )
    extraBody.parallel_tool_calls = body.parallel_tool_calls;
  const effort = record(body.reasoning ?? body.output_config ?? {}).effort;
  const reasoningEffort: ReasoningEffort = [
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ].includes(String(effort))
    ? (effort as ReasoningEffort)
    : "default";
  const cap = body.max_output_tokens ?? body.max_tokens;
  return {
    messages,
    tools,
    identities,
    extraBody,
    reasoningEffort,
    ...(typeof cap === "number" && cap > 0 ? { maxOutputTokens: cap } : {}),
  };
}
