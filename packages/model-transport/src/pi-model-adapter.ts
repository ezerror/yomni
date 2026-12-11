import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  ModelLimitError,
  ModelRequestFailedError,
  ModelResponseRefusedError,
  ModelStreamInterruptedError,
  isContextLimit,
  type ModelInputRejection,
} from "@yomni/contracts/model-inference";
import type { ModelAdapter, ModelRequest } from "./types";
import type { ModelInferenceOutputEvent as ModelStreamEvent } from "@yomni/contracts/model-inference";
import type { ReasoningEffort } from "@yomni/contracts/model-profiles";
import { fetchModel, readModelChunk } from "./model-transport";
import { fetchChatCompletion } from "./chat-completion-request";
import { piMessages, piReplay, piUsage } from "./pi-messages";
import { PiToolCatalog } from "./pi-tool-catalog";
import { OpenAiRefusal } from "./openai-refusal";

/** OpenAI's function-tool protocol admits at most 128 definitions per request. */
const OPENAI_MAX_FUNCTION_TOOLS = 128;

function inputRejection(
  status: number | undefined,
  detail: string,
): ModelInputRejection | undefined {
  if (status === 413) return "payload-size";
  if (
    status === 400 &&
    !/\b(?:daily|quota|per[-_ ]day|rate[-_ ]limit|insufficient[-_ ]quota|invalid[-_ ]api[-_ ]key)\b/i.test(
      detail,
    ) &&
    /\b(?:too many images|maximum (?:number|count) of images|image count (?:limit )?exceeded|too_many_images|image_count_exceeded)\b/i.test(
      detail,
    )
  )
    return "image-count";
}

export interface PiStreamSource {
  streamSimple(
    model: Model<Api>,
    context: Context,
    options: SimpleStreamOptions,
  ): AsyncIterable<AssistantMessageEvent>;
}

/** One Yomni bridge for API keys and account-authenticated pi-ai providers. */
export class PiModelAdapter implements ModelAdapter {
  constructor(
    private readonly source: PiStreamSource,
    private readonly model: Model<Api>,
    private readonly reasoning: ReasoningEffort,
    private readonly options: SimpleStreamOptions = {},
    private readonly endpoint?: string,
  ) {}

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    request.signal.throwIfAborted();
    const effort = this.reasoning;
    if (effort === "ultra")
      throw new ModelRequestFailedError(
        "rejected",
        "Choose an engine that supports Ultra reasoning.",
      );
    const lifetime = new AbortController();
    const signal = AbortSignal.any([request.signal, lifetime.signal]);
    let accepted = false;
    let status: number | undefined;
    let rejection = "";
    let textSeen = false,
      thinkingSeen = false,
      started = false,
      terminal = false;
    let snapshot: AssistantMessage | undefined;
    const fragments = new Map<number, string>();
    const pending = new Map<number, string>();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const incoming = new Request(input, init);
      const url = this.endpoint ?? incoming.url;
      const transport: RequestInit = {
        method: incoming.method,
        headers: incoming.headers,
        signal,
        ...(incoming.method === "GET" || incoming.method === "HEAD"
          ? {}
          : {
              body: incoming.headers.has("content-encoding")
                ? await incoming.arrayBuffer()
                : await incoming.text(),
            }),
      };
      const body = typeof transport.body === "string" ? transport.body : "";
      const response =
        this.model.api === "openai-completions" && body
          ? await fetchChatCompletion(
              url,
              transport,
              JSON.parse(body),
              request.maxOutputTokens ?? this.options.maxTokens,
              request.recovery,
            )
          : await fetchModel(url, transport, 2, request.recovery);
      status = response.status;
      accepted = response.ok;
      if (!response.ok)
        rejection = (await response.clone().text()).slice(0, 1000);
      if (!response.ok || !response.body) return response;
      const reader = response.body.getReader();
      return new Response(
        new ReadableStream({
          async pull(controller) {
            try {
              const chunk = await readModelChunk(reader, signal);
              if (chunk.done) {
                reader.releaseLock();
                controller.close();
              } else controller.enqueue(chunk.value);
            } catch (error) {
              controller.error(error);
              await reader.cancel().catch(() => {});
            }
          },
          async cancel() {
            await reader.cancel().catch(() => {});
          },
        }),
        {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        },
      );
    };
    const catalog = new PiToolCatalog(
      request.tools,
      request.routing,
      this.model.api === "openai-completions" ||
      this.model.api === "openai-responses" ||
      this.model.api === "openai-codex-responses"
        ? OPENAI_MAX_FUNCTION_TOOLS
        : undefined,
    );
    const context: Context = {
      messages: catalog.messages(piMessages(request.messages, this.model)),
      tools: catalog.tools,
    };
    const reasoning =
      effort === "none" || effort === "default"
        ? undefined
        : effort;
    type Phase = "commentary" | "final_answer";
    let phase: Phase | undefined;
    let wirePhase: Phase | undefined;
    const textPhases: (Phase | undefined)[] = [];
    const refusal =
      this.model.api === "openai-completions"
        ? new OpenAiRefusal("chat")
        : this.model.api === "openai-responses" ||
            this.model.api === "openai-codex-responses"
          ? new OpenAiRefusal("responses")
          : undefined;
    try {
      const events = this.source.streamSimple(this.model, context, {
        ...this.options,
        signal,
        fetch,
        maxRetries: 0,
        ...(request.requestId ? { sessionId: request.requestId } : {}),
        ...(request.maxOutputTokens === undefined
          ? {}
          : { maxTokens: request.maxOutputTokens }),
        ...(reasoning === undefined ? {} : { reasoning }),
        onPayload: async (raw, model) => {
          const transformed = await this.options.onPayload?.(raw, model);
          const payload = (transformed ?? raw) as Record<string, unknown>;
          const cap = request.maxOutputTokens ?? this.options.maxTokens;
          if (cap !== undefined)
            for (const key of [
              "max_tokens",
              "max_completion_tokens",
              "max_output_tokens",
            ])
              if (typeof payload[key] === "number")
                payload[key] = Math.min(payload[key], cap);
          if (this.reasoning === "default")
            for (const key of [
              "thinking",
              "reasoning_effort",
              "reasoning",
              "enable_thinking",
              "output_config",
            ])
              delete payload[key];
          return payload;
        },
        onProviderStreamEvent: async (event, model) => {
          await this.options.onProviderStreamEvent?.(event, model);
          refusal?.observe(event);
          const wire = event as {
            choices?: { delta?: { phase?: unknown; content?: unknown } }[];
          };
          const delta = wire.choices?.[0]?.delta;
          const value = delta?.phase;
          if (value === "commentary" || value === "final_answer")
            wirePhase = value;
          if (typeof delta?.content === "string" && delta.content)
            textPhases.push(wirePhase);
        },
      });
      for await (const event of events) {
        signal.throwIfAborted();
        snapshot =
          "partial" in event
            ? event.partial
            : event.type === "done"
              ? event.message
              : event.error;
        if (event.type === "start") started = true;
        if (event.type === "text_delta") {
          const block = snapshot?.content?.[event.contentIndex];
          let nextPhase = textPhases.shift();
          if (block?.type === "text" && block.textSignature) {
            try {
              const signature = JSON.parse(block.textSignature) as {
                phase?: Phase;
              };
              if (
                signature.phase === "commentary" ||
                signature.phase === "final_answer"
              )
                nextPhase = signature.phase;
            } catch {
              /* Older signatures may be opaque strings. */
            }
          }
          if (nextPhase && nextPhase !== phase) {
            phase = nextPhase;
            yield { type: "message-phase", phase };
          }
          textSeen = true;
          yield { type: "text-delta", text: event.delta };
        }
        if (event.type === "thinking_delta") {
          thinkingSeen = true;
          yield { type: "thinking-delta", text: event.delta };
        }
        if (event.type === "toolcall_delta") {
          const fragment =
            (fragments.get(event.contentIndex) ?? "") + event.delta;
          fragments.set(event.contentIndex, fragment);
          pending.set(
            event.contentIndex,
            (pending.get(event.contentIndex) ?? "") + event.delta,
          );
          const call = snapshot.content[event.contentIndex];
          if (
            call?.type === "toolCall" &&
            call.id &&
            call.name &&
            pending.get(event.contentIndex)
          ) {
            if (catalog.isRouted(call)) {
              try {
                const original = catalog.original(call);
                yield {
                  type: "tool-input-delta",
                  id: original.id,
                  name: original.name,
                  delta: JSON.stringify(original.arguments),
                  reset: true,
                };
              } catch {
                /* Wait until the routing name and input object are present. */
              }
              pending.delete(event.contentIndex);
              continue;
            }
            yield {
              type: "tool-input-delta",
              id: call.id,
              name: call.name,
              delta: pending.get(event.contentIndex)!,
            };
            pending.delete(event.contentIndex);
          }
        }
        if (event.type === "done" || event.type === "error") {
          const message = event.type === "done" ? event.message : event.error;
          const calls =
            message.content?.filter((block) => block.type === "toolCall") ?? [];
          const usage = piUsage(message.usage);
          if (event.type === "done" && event.reason === "length")
            throw new ModelLimitError(
              "output",
              "MODEL_OUTPUT_LIMIT: response truncated; incomplete tool calls were not executed",
              {
                canContinueText: calls.length === 0 && fragments.size === 0,
                usage,
              },
            );
          if (refusal?.detected) {
            const text = refusal.remainingText();
            if (text) yield { type: "text-delta", text };
            throw new ModelResponseRefusedError(usage);
          }
          if (event.type === "error")
            throw new Error(event.error.errorMessage ?? "Model request failed");
          if (
            calls.some((call) => call.argumentsError || !call.id || !call.name)
          )
            throw new ModelStreamInterruptedError(
              "tool-arguments-partial",
              "Invalid or incomplete tool arguments",
              usage,
            );
          let replay = event.message;
          try {
            if (replay.content) replay = catalog.replay(replay);
          } catch (error) {
            throw new ModelStreamInterruptedError(
              "tool-arguments-partial",
              String(error),
              usage,
            );
          }
          if (replay.content?.length)
            yield { type: "model-blocks", blocks: piReplay(replay) };
          // A call is executable only after the whole response has committed successfully.
          for (const call of replay.content?.filter(
            (block) => block.type === "toolCall",
          ) ?? [])
            yield {
              type: "tool-call",
              id: call.id,
              name: call.name,
              input: call.arguments,
            };
          terminal = true;
          yield { type: "completed", usage };
        }
      }
      if (!terminal)
        throw new Error("Model stream ended without a completion event");
    } catch (error) {
      request.signal.throwIfAborted();
      if (
        error instanceof ModelLimitError ||
        error instanceof ModelResponseRefusedError ||
        error instanceof ModelStreamInterruptedError
      )
        throw error;
      const detail = error instanceof Error ? error.message : String(error);
      if (
        !accepted &&
        status !== undefined &&
        isContextLimit(status, rejection || detail)
      )
        throw new ModelLimitError("context", "MODEL_CONTEXT_LIMIT");
      if (
        !accepted &&
        !started &&
        !textSeen &&
        !thinkingSeen &&
        fragments.size === 0
      )
        throw new ModelRequestFailedError(
          status !== undefined && status >= 400 ? "rejected" : "unknown",
          detail,
          {
            cause: error,
            httpStatus: status,
            inputRejection: inputRejection(status, rejection || detail),
          },
        );
      const calls =
        snapshot?.content?.filter((block) => block.type === "toolCall") ?? [];
      const partial =
        calls.some((call) => call.argumentsError || !call.id || !call.name) ||
        [...fragments.values()].some((value) => {
          try {
            JSON.parse(value);
            return false;
          } catch {
            return true;
          }
        });
      throw new ModelStreamInterruptedError(
        calls.length || fragments.size
          ? partial
            ? "tool-arguments-partial"
            : "tool-calls-complete"
          : textSeen
            ? "text-partial"
            : thinkingSeen
              ? "thinking-only"
              : "stream-empty",
        detail,
        snapshot?.usage ? piUsage(snapshot.usage) : undefined,
        { cause: error },
      );
    } finally {
      lifetime.abort();
    }
  }
}
