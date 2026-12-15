import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ModelLimitError,
  type ChatMessage,
  type ModelAdapter,
  type ModelRequest,
  type ModelStreamEvent,
  type TokenUsage,
  type ToolDefinition,
} from "@yomni/contracts";
import { emptyUsage, fromNative } from "./native-messages";

export interface PiModelInput {
  readonly messages?: readonly { role: string; content?: unknown }[];
  readonly systemPrompt?: string;
  readonly tools?: readonly {
    name: string;
    description?: string;
    parameters?: Readonly<Record<string, unknown>>;
  }[];
  readonly purpose?: string;
  readonly maxOutputTokens?: number;
}

export async function readBridgeBody(
  request: IncomingMessage,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024)
      throw new Error("Pi input is too large. Reduce the input and retry.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function replyToBridge(
  response: ServerResponse,
  value: unknown,
  status = 200,
) {
  if (!response.destroyed && !response.writableEnded)
    response
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(value));
}

export function piModelMessages(
  input: PiModelInput,
  convert = fromNative,
): ChatMessage[] {
  const source = Array.isArray(input.messages) ? input.messages : [];
  return [
    ...(input.systemPrompt
      ? [
          {
            id: randomUUID(),
            role: "system" as const,
            content: input.systemPrompt,
            createdAt: new Date().toISOString(),
          },
        ]
      : []),
    ...source
      .filter((item) => ["user", "assistant", "toolResult"].includes(item.role))
      .map(convert),
  ];
}

export function piModelTools(input: PiModelInput): ToolDefinition[] {
  return (Array.isArray(input.tools) ? input.tools : []).map((tool) => ({
    id: tool.name,
    title: tool.name,
    description: tool.description ?? "",
    inputSchema: tool.parameters ?? {},
    requiredPermissions: [],
  }));
}

type PiToolCall = Extract<ModelStreamEvent, { type: "tool-call" }>;
type PiBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "toolCall"; id: string; name: string; arguments: unknown };
type PiAssistant = {
  role: "assistant";
  content: PiBlock[];
  api: "yomni";
  provider: "yomni";
  model: string;
  usage: ReturnType<typeof emptyUsage>;
  stopReason: "pending" | "stop" | "toolUse" | "error" | "aborted";
  timestamp: number;
  errorMessage?: string;
  yomniId: string;
  yomniCalls?: { id: string; name: string; input: unknown }[];
  yomniBlocks?: ChatMessage["modelBlocks"];
  yomniPhase?: ChatMessage["phase"];
  yomniReasoning?: ChatMessage["reasoning"];
  yomniUsageKnown?: boolean;
};

interface PiStreamOptions {
  readonly modelId?: string;
  projectTool?(event: PiToolCall): { name: string; input: unknown };
  onEvent?(event: ModelStreamEvent): Promise<void>;
  onFailure?(error: unknown): void;
  onUsage?(usage: TokenUsage | undefined, totalTokens: number): void;
  onToolRound?(message: ChatMessage): Promise<void>;
}

/** Translate the provider's stream once for both Pi RPC and interactive Pi. */
export async function writePiModelStream(
  response: ServerResponse,
  model: ModelAdapter,
  request: ModelRequest,
  options: PiStreamOptions = {},
): Promise<void> {
  const partial: PiAssistant = {
    role: "assistant",
    content: [],
    api: "yomni",
    provider: "yomni",
    model: options.modelId ?? "selected",
    usage: emptyUsage(),
    stopReason: "pending",
    timestamp: Date.now(),
    yomniId: randomUUID(),
  };
  const open = new Map<"text" | "thinking", number>();
  let completed = false;
  let actualUsage: TokenUsage | undefined;
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  const emit = (event: unknown) => {
    if (!response.destroyed) response.write(JSON.stringify(event) + "\n");
  };
  const append = (kind: "text" | "thinking", delta: string) => {
    const index = open.get(kind) ?? partial.content.length;
    if (!open.has(kind)) {
      open.set(kind, index);
      partial.content.push(
        kind === "text"
          ? { type: kind, text: "" }
          : { type: kind, thinking: "" },
      );
      emit({ type: `${kind}_start`, contentIndex: index, partial });
    }
    const block = partial.content[index];
    if (block?.type === "text") block.text += delta;
    else if (block?.type === "thinking") block.thinking += delta;
    emit({ type: `${kind}_delta`, contentIndex: index, delta, partial });
  };
  try {
    emit({ type: "start", partial });
    for await (const event of model.stream(request)) {
      request.signal.throwIfAborted();
      switch (event.type) {
        case "text-delta":
        case "thinking-delta":
          append(event.type === "text-delta" ? "text" : "thinking", event.text);
          break;
        case "tool-call": {
          const index = partial.content.length;
          const projected = options.projectTool?.(event) ?? event;
          const tool = {
            type: "toolCall" as const,
            id: event.id,
            name: projected.name,
            arguments: projected.input,
          };
          (partial.yomniCalls ??= []).push({
            id: event.id,
            name: event.name,
            input: event.input,
          });
          partial.content.push(tool);
          emit({ type: "toolcall_start", contentIndex: index, partial });
          emit({
            type: "toolcall_end",
            contentIndex: index,
            toolCall: tool,
            partial,
          });
          break;
        }
        case "model-blocks":
          partial.yomniBlocks = event.blocks;
          break;
        case "message-phase":
          partial.yomniPhase = event.phase;
          break;
        case "completed":
          completed = true;
          actualUsage = event.usage;
          if (event.reasoning) partial.yomniReasoning = event.reasoning;
          break;
      }
      await options.onEvent?.(event);
    }
    if (!completed)
      throw new Error("The model response was interrupted. Retry to continue.");
    const cacheRead = actualUsage?.cacheReadTokens ?? 0;
    const cacheWrite = actualUsage?.cacheWriteTokens ?? 0;
    const input = actualUsage
      ? Math.max(0, actualUsage.inputTokens - cacheRead - cacheWrite)
      : Math.ceil(JSON.stringify(request.messages).length / 3);
    const output =
      actualUsage?.outputTokens ??
      Math.ceil(JSON.stringify(partial.content).length / 3);
    partial.yomniUsageKnown = !!actualUsage;
    partial.usage = {
      ...emptyUsage(),
      input,
      output,
      cacheRead,
      cacheWrite,
      totalTokens: input + output + cacheRead + cacheWrite,
    };
    options.onUsage?.(actualUsage, partial.usage.totalTokens);
    for (const [kind, index] of open) {
      const block = partial.content[index];
      const content =
        block?.type === "text"
          ? block.text
          : block?.type === "thinking"
            ? block.thinking
            : "";
      emit({ type: `${kind}_end`, contentIndex: index, content, partial });
    }
    partial.stopReason = partial.content.some(
      (item) => item.type === "toolCall",
    )
      ? "toolUse"
      : "stop";
    if (partial.stopReason === "toolUse" && options.onToolRound)
      await options.onToolRound(fromNative(partial));
    emit({ type: "done", reason: partial.stopReason, message: partial });
  } catch (error) {
    partial.stopReason = request.signal.aborted ? "aborted" : "error";
    if (!request.signal.aborted) options.onFailure?.(error);
    partial.errorMessage =
      error instanceof ModelLimitError && error.kind === "context"
        ? "context_length_exceeded: " + error.message
        : error instanceof Error
          ? error.message
          : "The model request failed. Retry to continue.";
    emit({ type: "error", reason: partial.stopReason, error: partial });
  } finally {
    response.end();
  }
}
