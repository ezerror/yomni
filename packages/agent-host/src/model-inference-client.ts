import type {
  ModelAdapter,
  ModelRequest,
  ModelStreamEvent,
} from "@anypal/contracts/agent";
import type {
  ModelSelection,
  ModelProviderReference,
} from "@anypal/contracts/model-profiles";
import type {
  ServiceHandle,
  ServiceContract,
  ServiceBinding,
} from "@anypal/contracts/plugin";
import {
  MODEL_INFERENCE_CONTRACT,
  ModelLimitError,
  ModelRequestFailedError,
  ModelStreamInterruptedError,
  type ModelInferenceEvent,
  type ModelInferenceFailure,
  type ModelInferenceRequest,
} from "@anypal/contracts/model-inference";
import { TOOL_CALL_NAME, TOOL_SEARCH_NAME } from "./tool-catalog";

/** Convert transport facts back into the existing Agent recovery/error protocol. */
export function modelInferenceError(error: ModelInferenceFailure): Error {
  if (error.kind === "limit")
    return new ModelLimitError(error.limit ?? "context", error.message, {
      canContinueText: error.canContinueText ?? false,
      ...(error.usage ? { usage: error.usage } : {}),
    });
  if (error.kind === "request")
    return new ModelRequestFailedError(
      error.acceptance ?? "unknown",
      error.message,
    );
  if (error.kind === "interrupted")
    return new ModelStreamInterruptedError(
      error.state ?? "stream-empty",
      error.message,
      error.usage,
    );
  return new Error(error.message);
}
export interface ModelInferenceClientOptions {
  /** Opaque upstream affinity key; optional and not inferred from conversation IDs. */
  readonly requestId?: string;
  readonly extraBody?: Readonly<Record<string, unknown>>;
}
export function modelInferenceAdapter(
  handle: ServiceHandle,
  selection: ModelSelection,
  options: ModelInferenceClientOptions = {},
): ModelAdapter {
  return {
    async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      request.signal.throwIfAborted();
      const lifetime = new AbortController();
      const signal = AbortSignal.any([request.signal, lifetime.signal]);
      const payload: ModelInferenceRequest = {
        profileId: selection.profileId,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
        ...(options.requestId ? { requestId: options.requestId } : {}),
        ...(options.extraBody ? { extraBody: options.extraBody } : {}),
        ...(request.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: request.maxOutputTokens }),
        messages: request.messages.map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          createdAt: message.createdAt,
          ...(message.thinking === undefined
            ? {}
            : { thinking: message.thinking }),
          ...(message.images ? { images: message.images } : {}),
          ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
          ...(message.toolCalls
            ? {
                toolCalls: message.toolCalls.map(({ id, name, input }) => ({
                  id,
                  name,
                  input: input as Readonly<Record<string, unknown>>,
                })),
              }
            : {}),
          ...(message.modelBlocks ? { modelBlocks: message.modelBlocks } : {}),
          ...(message.outcome ? { outcome: message.outcome } : {}),
        })),
        tools: request.tools.map(({ id, description, inputSchema }) => ({
          id,
          description,
          inputSchema,
        })),
        ...(request.tools.some((tool) => tool.id === TOOL_CALL_NAME)
          ? {
              routing: { dispatcher: TOOL_CALL_NAME, search: TOOL_SEARCH_NAME },
            }
          : {}),
      };
      const stream = handle.stream("generate", payload, {
        signal,
        timeoutMs: 1_800_000,
        ...(request.projectId ? { projectId: request.projectId } : {}),
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      });
      let terminal = false;
      try {
        for await (const raw of stream) {
          signal.throwIfAborted();
          const event = raw as ModelInferenceEvent;
          if (event.type === "transport-retry") {
            // The producer cannot send the next network request until the next pull.
            if (request.recovery && !request.recovery.tryConsume("transport"))
              throw new ModelRequestFailedError(
                event.reason === "transport" ? "unknown" : "rejected",
                "Transport recovery budget exhausted",
              );
            continue;
          }
          if (event.type === "error") {
            terminal = true;
            throw modelInferenceError(event.error);
          }
          if (event.type === "completed") terminal = true;
          yield event;
        }
        if (!terminal)
          throw new ModelStreamInterruptedError(
            "stream-empty",
            "Inference service ended without a terminal event",
          );
      } finally {
        lifetime.abort();
        await stream.return?.();
      }
    },
  };
}

/** Transitional host connection. Workflow plugins use an ordinary declared handle instead. */
export function connectModelInference(
  registry: {
    hostHandle(
      binding: ServiceBinding,
      requirement: ServiceContract,
    ): ServiceHandle;
  },
  provider: ModelProviderReference,
  selection: ModelSelection,
  options?: ModelInferenceClientOptions,
): ModelAdapter {
  if (
    provider.kind !== "api" ||
    !provider.service.id.startsWith(`${provider.owner}.`) ||
    provider.service.contract !== MODEL_INFERENCE_CONTRACT.contract ||
    provider.service.apiVersion !== MODEL_INFERENCE_CONTRACT.apiVersion ||
    (provider.service.transport ?? "clone") !== "clone"
  )
    throw new Error(
      "Model provider does not offer the required inference contract",
    );
  const handle = registry.hostHandle(
    { provider: provider.owner, service: provider.service.id },
    MODEL_INFERENCE_CONTRACT,
  );
  return modelInferenceAdapter(handle, selection, options);
}
