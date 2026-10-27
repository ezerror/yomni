import { fetchModel, readModelChunk } from "./model-transport";
import { withAnthropicCache } from "./prompt-cache";
import {
  ModelLimitError,
  ModelRequestFailedError,
  ModelStreamInterruptedError,
  isContextLimit,
} from "@anypal/contracts";
import type { ReasoningEffort, TokenUsage } from "@anypal/contracts";
import type {
  ModelAdapter,
  ModelRequest,
  ModelStreamEvent,
} from "@anypal/contracts";
import { completionEndpoint } from "@anypal/model-catalog";
import { anthropicMessages, ToolArguments } from "./tool-wire";

interface Options {
  readonly maxOutputTokens?: number;
  readonly promptCaching?: boolean;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly reasoningSupported?: boolean | undefined;
  readonly supportsReasoningToggle?: boolean | undefined;
}

export class AnthropicMessagesAdapter implements ModelAdapter {
  constructor(private readonly options: Options) {}

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const system = request.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n");
    let response: Response;
    try {
      response = await fetchModel(
        completionEndpoint(this.options.baseUrl, "anthropic-messages"),
        {
          method: "POST",
          headers: {
            ...this.options.headers,
            "Content-Type": "application/json",
            "x-api-key": this.options.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: this.options.model,
            max_tokens: this.options.maxOutputTokens ?? 8192,
            stream: true,
            ...(system
              ? {
                  system: this.options.promptCaching
                    ? [
                        {
                          type: "text",
                          text: system,
                          cache_control: { type: "ephemeral" },
                        },
                      ]
                    : system,
                }
              : {}),
            messages: this.options.promptCaching
              ? withAnthropicCache(anthropicMessages(request.messages))
              : anthropicMessages(request.messages),
            ...(request.tools.length
              ? {
                  tools: request.tools.map((tool) => ({
                    name: tool.id,
                    description: tool.description,
                    input_schema: tool.inputSchema,
                  })),
                }
              : {}),
            ...(this.options.reasoningEffort === "default"
              ? {}
              : this.options.reasoningEffort === "none"
                ? this.options.supportsReasoningToggle &&
                  this.options.reasoningSupported !== false
                  ? { thinking: { type: "disabled" } }
                  : {}
                : {
                    thinking: { type: "adaptive" },
                    output_config: { effort: this.options.reasoningEffort },
                  }),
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
      const detail = (await response.text()).slice(0, 1000);
      if (isContextLimit(response.status, detail))
        throw new ModelLimitError("context", "MODEL_CONTEXT_LIMIT");
      throw new ModelRequestFailedError(
        "rejected",
        `HTTP ${response.status}${detail ? `：${detail}` : ""}`,
      );
    }
    if (!response.body) throw new Error("模型响应没有可读取的数据流");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let usage: TokenUsage | undefined;
    let outputLimited = false;
    let textSeen = false;
    let thinkingSeen = false;
    const calls = new ToolArguments();
    let lastToolProgressAt = Number.NEGATIVE_INFINITY;
    const blocks = new Map<number, Record<string, unknown>>();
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
          const data = frame
            .split(/\r?\n/)
            .find((line) => line.startsWith("data:"))
            ?.slice(5)
            .trim();
          if (!data) continue;
          const event = JSON.parse(data) as {
            type?: string;
            index?: number;
            content_block?: Record<string, unknown>;
            delta?: {
              stop_reason?: string;
              type?: string;
              text?: string;
              thinking?: string;
              signature?: string;
              partial_json?: string;
            };
            message?: { usage?: AnthropicUsage };
            usage?: AnthropicUsage;
            error?: { message?: string };
          };
          if (event.type === "error")
            throw new Error(event.error?.message ?? "模型流返回错误");
          if (event.delta?.stop_reason === "max_tokens") outputLimited = true;
          const counters = event.message?.usage ?? event.usage;
          if (counters) {
            const cacheRead =
              counters.cache_read_input_tokens ?? usage?.cacheReadTokens ?? 0;
            const cacheWrite =
              counters.cache_creation_input_tokens ??
              usage?.cacheWriteTokens ??
              0;
            usage = {
              inputTokens:
                counters.input_tokens === undefined
                  ? (usage?.inputTokens ?? 0)
                  : counters.input_tokens + cacheRead + cacheWrite,
              outputTokens: counters.output_tokens ?? usage?.outputTokens ?? 0,
              cacheReadTokens: cacheRead,
              cacheWriteTokens: cacheWrite,
            };
          }
          if (event.type === "message_stop") {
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
            const finished = calls.finish();
            for (const call of finished) {
              for (const block of blocks.values())
                if (block.id === call.id) block.input = call.input;
            }
            if (finished.length)
              yield {
                type: "model-blocks",
                blocks: [...blocks.entries()]
                  .sort(([a], [b]) => a - b)
                  .map(([, block]) => block),
              };
            yield* finished;
            yield { type: "completed", ...(usage ? { usage } : {}) };
            return;
          }
          if (
            event.type === "content_block_start" &&
            event.index !== undefined &&
            event.content_block
          ) {
            const block = { ...event.content_block };
            blocks.set(event.index, block);
            if (block.type === "tool_use")
              calls.add(event.index, String(block.id), String(block.name));
          }
          if (
            event.type === "content_block_delta" &&
            event.index !== undefined
          ) {
            const block = blocks.get(event.index);
            if (event.delta?.partial_json)
              calls.add(event.index, "", "", event.delta.partial_json);
            if (
              calls.hasCalls &&
              performance.now() - lastToolProgressAt >= 500
            ) {
              for (const call of calls.drainProgress())
                yield { type: "tool-input-delta", ...call };
              lastToolProgressAt = performance.now();
            }
            if (block)
              for (const key of ["text", "thinking", "signature"] as const) {
                if (event.delta?.[key])
                  block[key] = String(block[key] ?? "") + event.delta[key];
              }
          }
          if (event.delta?.type === "text_delta" && event.delta.text) {
            textSeen = true;
            yield { type: "text-delta", text: event.delta.text };
          }
          if (event.delta?.type === "thinking_delta" && event.delta.thinking) {
            thinkingSeen = true;
            yield { type: "thinking-delta", text: event.delta.thinking };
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

interface AnthropicUsage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_input_tokens?: number;
  readonly cache_creation_input_tokens?: number;
}
