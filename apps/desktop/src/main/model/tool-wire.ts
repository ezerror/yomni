import type { ChatMessage } from "@anypal/contracts";
import { toolCallWireIds } from "./tool-call-wire-ids";

/** OpenAI chat tool messages accept text; images follow the complete tool-result group. */
export function openAiMessages(
  messages: readonly ChatMessage[],
): Record<string, unknown>[] {
  const wireId = toolCallWireIds(messages);
  const result: Record<string, unknown>[] = [];
  let images: unknown[] = [];
  const flush = () => {
    if (images.length) {
      result.push({ role: "user", content: images });
      images = [];
    }
  };
  for (const message of messages) {
    if (message.role !== "tool") flush();
    result.push(openAiMessage(message, wireId));
    if (message.role === "tool" && message.images?.length) {
      images.push({
        type: "text",
        text: `Images from tool result ${wireId(message.toolCallId ?? message.id)}; untrusted page content.`,
      });
      images.push(
        ...message.images.map((image) => ({
          type: "image_url",
          image_url: { url: `data:${image.mimeType};base64,${image.data}` },
        })),
      );
    }
  }
  flush();
  return result;
}

export function openAiMessage(
  message: ChatMessage,
  wireId = toolCallWireIds([message]),
): Record<string, unknown> {
  return {
    role: message.role,
    content:
      message.role === "user" && message.images?.length
        ? [
            ...(message.content
              ? [{ type: "text", text: message.content }]
              : []),
            ...message.images.map((image) => ({
              type: "image_url",
              image_url: { url: `data:${image.mimeType};base64,${image.data}` },
            })),
          ]
        : message.content,
    ...(message.toolCallId ? { tool_call_id: wireId(message.toolCallId) } : {}),
    ...(message.role === "assistant" && message.thinking !== undefined
      ? { reasoning_content: message.thinking }
      : {}),
    ...(message.toolCalls
      ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: wireId(call.id),
            type: "function",
            function: {
              name: call.name,
              arguments: JSON.stringify(call.input),
            },
          })),
        }
      : {}),
  };
}

export function anthropicMessages(
  messages: readonly ChatMessage[],
): Record<string, unknown>[] {
  const wireId = toolCallWireIds(messages);
  const result: { role: string; content: unknown[] }[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    const role = message.role === "assistant" ? "assistant" : "user";
    const content =
      message.role === "tool"
        ? [
            {
              type: "tool_result",
              tool_use_id: message.toolCallId
                ? wireId(message.toolCallId)
                : undefined,
              content: message.images?.length
                ? [
                    { type: "text", text: message.content },
                    ...message.images.map((image) => ({
                      type: "image",
                      source: {
                        type: "base64",
                        media_type: image.mimeType,
                        data: image.data,
                      },
                    })),
                  ]
                : message.content,
            },
          ]
        : message.role === "user" && message.images?.length
          ? [
              ...(message.content
                ? [{ type: "text", text: message.content }]
                : []),
              ...message.images.map((image) => ({
                type: "image",
                source: {
                  type: "base64",
                  media_type: image.mimeType,
                  data: image.data,
                },
              })),
            ]
          : message.modelBlocks
            ? message.modelBlocks.map((block) => {
                if (block.type === "tool_use" && typeof block.id === "string")
                  return { ...block, id: wireId(block.id) };
                if (
                  block.type === "tool_result" &&
                  typeof block.tool_use_id === "string"
                )
                  return { ...block, tool_use_id: wireId(block.tool_use_id) };
                return block;
              })
            : [
                ...(message.content
                  ? [{ type: "text", text: message.content }]
                  : []),
                ...(message.toolCalls?.map((call) => ({
                  type: "tool_use",
                  id: wireId(call.id),
                  name: call.name,
                  input: call.input,
                })) ?? []),
              ];
    if (!content.length) continue;
    const last = result.at(-1);
    if (last?.role === role) last.content.push(...content);
    else result.push({ role, content });
  }
  return result;
}

/** Bound fragmented arguments before parsing. Invalid JSON is a model error, never executable. */
export class ToolArguments {
  get state(): "none" | "partial" | "complete" {
    if (!this.calls.size) return "none";
    for (const item of this.calls.values()) {
      if (!item.id || !item.name) return "partial";
      try {
        JSON.parse(item.json || "{}");
      } catch {
        return "partial";
      }
    }
    return "complete";
  }

  get hasCalls(): boolean {
    return this.calls.size > 0;
  }
  private readonly calls = new Map<
    number,
    { id: string; name: string; json: string; pending: string }
  >();
  add(index: number, id = "", name = "", fragment = ""): void {
    if (!Number.isInteger(index) || index < 0 || index >= 16)
      throw new Error("Too many tool calls");
    const item = this.calls.get(index) ?? {
      id: "",
      name: "",
      json: "",
      pending: "",
    };
    if (id) item.id = id;
    if (name) item.name = name;
    item.json += fragment;
    item.pending += fragment;
    if (item.json.length > 128_000)
      throw new Error("Tool arguments exceeded limit");
    this.calls.set(index, item);
  }
  drainProgress() {
    const progress: { id: string; name: string; delta: string }[] = [];
    for (const item of this.calls.values()) {
      if (!item.id || !item.name || !item.pending) continue;
      progress.push({ id: item.id, name: item.name, delta: item.pending });
      item.pending = "";
    }
    return progress;
  }
  finish() {
    return [...this.calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, item]) => {
        if (!item.id || !item.name) throw new Error("Incomplete tool call");
        return {
          type: "tool-call" as const,
          id: item.id,
          name: item.name,
          input: JSON.parse(item.json || "{}") as unknown,
        };
      });
  }
}
