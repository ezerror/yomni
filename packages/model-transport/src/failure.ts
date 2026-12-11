import {
  ModelLimitError,
  ModelRequestFailedError,
  ModelResponseRefusedError,
  ModelStreamInterruptedError,
  type ModelInferenceFailure,
} from "@yomni/contracts/model-inference";
export function failure(error: unknown): ModelInferenceFailure {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).slice(0, 4000);
  if (error instanceof ModelLimitError)
    return {
      kind: "limit",
      message,
      limit: error.kind,
      ...(error.recovery
        ? {
            canContinueText: error.recovery.canContinueText,
            ...(error.recovery.usage ? { usage: error.recovery.usage } : {}),
          }
        : {}),
    };
  if (error instanceof ModelRequestFailedError)
    return {
      kind: "request",
      message,
      acceptance: error.acceptance,
      ...(error.inputRejection ? { inputRejection: error.inputRejection } : {}),
    };
  if (error instanceof ModelStreamInterruptedError)
    return {
      kind: "interrupted",
      message,
      state: error.state,
      ...(error.usage ? { usage: error.usage } : {}),
    };
  if (error instanceof ModelResponseRefusedError)
    return {
      kind: "refused",
      message,
      ...(error.usage ? { usage: error.usage } : {}),
    };
  return { kind: "invalid", message };
}
