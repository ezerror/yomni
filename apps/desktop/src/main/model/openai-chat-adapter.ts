import { fetchModel, readModelChunk } from "./model-transport";
import {
  ModelLimitError,
  ModelRequestFailedError,
  ModelStreamInterruptedError,
  isContextLimit,
} from "@anypal/contracts";
import type {
  ChatMessage,
  ReasoningEffort,
  TokenUsage,
} from "@anypal/contracts";
import type {
  ModelAdapter,
  ModelRequest,
  ModelStreamEvent,
} from "@anypal/contracts";
import { completionEndpoint } from "@anypal/model-catalog";
import { openAiMessages, ToolArguments } from "./tool-wire";

export interface OpenAiChatAdapterOptions {
  readonly extraBody?: Readonly<Record<string, unknown>>;
  readonly maxOutputTokens?: number;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly reasoningSupported?: boolean | undefined;
  readonly supportsReasoningToggle?: boolean | undefined;
}

export class OpenAiChatAdapter implements ModelAdapter {
  constructor(private readonly options: OpenAiChatAdapterOptions) {}

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const deepSeek =
      new URL(this.options.baseUrl).hostname === "api.deepseek.com" ||
      /(?:^|\/)deepseek[-/]/i.test(this.options.model);
    const messages = openAiMessages(request.messages);
    if (deepSeek) {
      // Thinking + tools requires this field on every historical assistant turn,
      // including empty reasoning and synthetic context handoffs.
      for (const message of messages) {
        if (
          message.role === "assistant" &&
          message.reasoning_content === undefined
        )
          message.reasoning_content = "";
      }
    }
    let response: Response;
    try {
      response = await fetchModel(
        completionEndpoint(this.options.baseUrl, "openai-chat"),
        {
          method: "POST",
          headers: {
            ...this.options.headers,
            "Content-Type": "application/json",
            ...(this.options.apiKey
              ? { Authorization: `Bearer ${this.options.apiKey}` }
              : {}),
          },
          body: JSON.stringify({
            ...this.options.extraBody,
            model: this.options.model,
            ...(this.options.maxOutputTokens
              ? { max_tokens: this.options.maxOutputTokens }
              : {}),
            messages,
            ...(deepSeek && this.options.reasoningSupported !== false
              ? {
                  thinking: {
                    type:
                      this.options.reasoningEffort === "none"
                        ? "disabled"
                        : "enabled",
                  },
                }
              : {}),
            ...(request.tools.length
              ? {
                  tools: request.tools.map((tool) => ({
                    type: "function",
                    function: {
                      name: tool.id,
                      description: tool.description,
                      parameters: tool.inputSchema,
                    },
                  })),
                }
              : {}),
            stream: true,
            stream_options: { include_usage: true },
            ...(this.options.reasoningEffort === "none" ||
            this.options.reasoningEffort === "default"
              ? this.options.reasoningEffort === "none" &&
                this.options.supportsReasoningToggle &&
                !deepSeek
                ? { reasoning_effort: "none" }
                : {}
              : { reasoning_effort: this.options.reasoningEffort }),
          }),
          signal: request.signal,
        },
        2,
        request.recovery,
      );
    } catch (error) {
      request.signal.throwIfAborted();
      throw new ModelRequestFailedError(
        "unknown",
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1_000);
      if (isContextLimit(response.status, detail))
        throw new ModelLimitError("context", "MODEL_CONTEXT_LIMIT");
      throw new ModelRequestFailedError(
        "rejected",
        `HTTP ${response.status}${detail ? `：${detail}` : ""}`,
      );
    }
    if (!response.body) throw new Error("模型响应没有可读取的数据流");

    let buffer = "";
    let usage: TokenUsage | undefined;
    let outputLimited = false;
    let textSeen = false;
    let thinkingSeen = false;
    const calls = new ToolArguments();
    let lastToolProgressAt = Number.NEGATIVE_INFINITY;
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await readModelChunk(reader, request.signal);
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 2_000_000)
          throw new Error("Model frame exceeded limit");
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const event = parseFrame(frame);
          if (!event) continue;
          if (event === "done") {
            if (outputLimited)
              throw new ModelLimitError(
                "output",
                "MODEL_OUTPUT_LIMIT: response truncated; incomplete tool calls were not executed",
                {
                  canContinueText: !calls.hasCalls,
                  ...(usage ? { usage } : {}),
                },
              );
            for (const call of calls.drainProgress())
              yield { type: "tool-input-delta", ...call };
            yield* calls.finish();
            yield usage ? { type: "completed", usage } : { type: "completed" };
            return;
          }
          if (event.phase) yield { type: "message-phase", phase: event.phase };
          if (event.content) {
            textSeen = true;
            yield { type: "text-delta", text: event.content };
          }
          if (event.finishReason === "length") outputLimited = true;
          if (event.thinking) {
            thinkingSeen = true;
            yield { type: "thinking-delta", text: event.thinking };
          }
          if (event.usage) usage = event.usage;
          for (const call of event.toolCalls ?? [])
            calls.add(
              call.index,
              call.id,
              call.function?.name,
              call.function?.arguments,
            );
          if (calls.hasCalls && performance.now() - lastToolProgressAt >= 500) {
            for (const call of calls.drainProgress())
              yield { type: "tool-input-delta", ...call };
            lastToolProgressAt = performance.now();
          }
        }
      }
      throw new Error("模型数据流意外结束，未收到完成事件");
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof ModelLimitError) throw error;
      throw new ModelStreamInterruptedError(
        calls.state === "partial"
          ? "tool-arguments-partial"
          : calls.state === "complete"
            ? "tool-calls-complete"
            : textSeen
              ? "text-partial"
              : thinkingSeen
                ? "thinking-only"
                : "stream-empty",
        error instanceof Error ? error.message : String(error),
        usage,
        { cause: error },
      );
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

interface ParsedDelta {
  readonly finishReason?: string;
  readonly toolCalls?: Array<{
    index: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
  readonly content?: string;
  readonly thinking?: string;
  readonly phase?: "commentary" | "final_answer";
  readonly usage?: TokenUsage;
}

function parseFrame(frame: string): ParsedDelta | "done" | null {
  const data = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!data) return null;
  if (data.trim() === "[DONE]") return "done";
  const value = JSON.parse(data) as {
    choices?: Array<{
      finish_reason?: string;
      delta?: {
        tool_calls?: ParsedDelta["toolCalls"];
        content?: unknown;
        reasoning_content?: unknown;
        reasoning?: unknown;
        phase?: unknown;
      };
    }>;
    error?: { message?: string };
    usage?: {
      prompt_tokens?: unknown;
      completion_tokens?: unknown;
      prompt_cache_hit_tokens?: unknown;
      prompt_tokens_details?: { cached_tokens?: unknown };
      completion_tokens_details?: { reasoning_tokens?: unknown };
    };
  };
  if (value.error) throw new Error(value.error.message ?? "模型流返回错误");
  const delta = value.choices?.[0]?.delta;
  const content =
    typeof delta?.content === "string" ? delta.content : undefined;
  const rawThinking = delta?.reasoning_content ?? delta?.reasoning;
  const thinking = typeof rawThinking === "string" ? rawThinking : undefined;
  const usage = value.usage
    ? {
        inputTokens: numberOrZero(value.usage.prompt_tokens),
        outputTokens: numberOrZero(value.usage.completion_tokens),
        ...(typeof (
          value.usage.prompt_tokens_details?.cached_tokens ??
          value.usage.prompt_cache_hit_tokens
        ) === "number"
          ? {
              cacheReadTokens: numberOrZero(
                value.usage.prompt_tokens_details?.cached_tokens ??
                  value.usage.prompt_cache_hit_tokens,
              ),
            }
          : {}),
        ...(typeof value.usage.completion_tokens_details?.reasoning_tokens ===
        "number"
          ? {
              reasoningTokens: numberOrZero(
                value.usage.completion_tokens_details.reasoning_tokens,
              ),
            }
          : {}),
      }
    : undefined;
  return {
    ...(value.choices?.[0]?.finish_reason
      ? { finishReason: value.choices[0].finish_reason }
      : {}),
    ...(delta?.tool_calls ? { toolCalls: delta.tool_calls } : {}),
    ...(content === undefined ? {} : { content }),
    ...(thinking === undefined ? {} : { thinking }),
    ...(delta?.phase === "commentary" || delta?.phase === "final_answer"
      ? { phase: delta.phase }
      : {}),
    ...(usage === undefined ? {} : { usage }),
  };
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
