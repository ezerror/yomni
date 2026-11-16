import type {
  ServiceCallContext,
  PluginService,
} from "@yomni/contracts/plugin";
import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceEvent,
  type ModelInferenceRequest,
  type ModelInferenceOutputEvent,
  type ModelInferenceResult,
} from "@yomni/contracts/model-inference";
import type { ModelAdapter } from "./types";
import { RetryGate } from "./retry-gate";
import { failure } from "./failure";

/** A bounded transport exchange. No Agent loop, credentials or persistent state. */
export async function* streamModelInference(
  adapter: ModelAdapter,
  input: ModelInferenceRequest,
  parent: AbortSignal,
): AsyncIterable<ModelInferenceEvent> {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([parent, lifetime.signal]);
  const retry = new RetryGate(signal, input.retryLimit ?? 5);
  const iterator = adapter
    .stream({ ...input, signal, recovery: retry })
    [Symbol.asyncIterator]();
  const next = () =>
    iterator.next().then(
      (result) => ({ kind: "model" as const, result }),
      (error: unknown) => ({ kind: "failure" as const, error }),
    );
  let pending = next();
  let checkpoint = retry.next();
  try {
    while (true) {
      const item = await Promise.race([
        pending,
        checkpoint.then((value) => ({ kind: "retry" as const, value })),
      ]);
      signal.throwIfAborted();
      if (item.kind === "failure") throw item.error;
      if (item.kind === "retry") {
        yield item.value.event;
        signal.throwIfAborted();
        item.value.grant();
        checkpoint = retry.next();
      } else {
        if (item.result.done) break;
        yield item.result.value;
        pending = next();
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    yield { type: "error", error: failure(error) };
  } finally {
    lifetime.abort();
    retry.close();
    await iterator.return?.();
  }
}
export function modelInferenceService(
  stream: (
    input: unknown,
    context: ServiceCallContext,
  ) => AsyncIterable<ModelInferenceEvent>,
): PluginService {
  return {
    ...MODEL_INFERENCE_CONTRACT,
    methods: {
      generate: {
        requiredPermissions: ["yomni.models.generate"],
        timeoutMs: 1_800_000,
        stream,
        async call(input, context): Promise<ModelInferenceResult> {
          const events: ModelInferenceOutputEvent[] = [];
          for await (const event of stream(input, context)) {
            if (event.type === "error") return { events, error: event.error };
            if (event.type !== "transport-retry") events.push(event);
          }
          return { events };
        },
      },
    },
  };
}
