import type { TokenUsage } from "./session";

export class ModelLimitError extends Error {
  readonly protocol = "modera.model-error.v1";
  static [Symbol.hasInstance](value: unknown): boolean {
    return isModelError(value, "ModelLimitError");
  }
  constructor(
    readonly kind: "context" | "output",
    message: string,
    readonly recovery?: {
      readonly canContinueText: boolean;
      readonly usage?: TokenUsage;
    },
  ) {
    super(message);
    this.name = "ModelLimitError";
  }
}

export type ModelInterruptionState =
  | "stream-empty"
  | "thinking-only"
  | "text-partial"
  | "tool-arguments-partial"
  | "tool-calls-complete";

export class ModelRequestFailedError extends Error {
  readonly protocol = "modera.model-error.v1";
  static [Symbol.hasInstance](value: unknown): boolean {
    return isModelError(value, "ModelRequestFailedError");
  }
  constructor(
    readonly acceptance: "rejected" | "unknown",
    message: string,
    options?: ErrorOptions,
  ) {
    super(
      `MODEL_REQUEST_${acceptance === "rejected" ? "REJECTED" : "ACCEPTANCE_UNKNOWN"}: ${message}`,
      options,
    );
    this.name = "ModelRequestFailedError";
  }
}

/** Adapter-reported stream facts. The kernel alone decides whether to recover. */
export class ModelStreamInterruptedError extends Error {
  readonly protocol = "modera.model-error.v1";
  static [Symbol.hasInstance](value: unknown): boolean {
    return isModelError(value, "ModelStreamInterruptedError");
  }
  constructor(
    readonly state: ModelInterruptionState,
    message: string,
    readonly usage?: TokenUsage,
    options?: ErrorOptions,
  ) {
    super(`MODEL_STREAM_INTERRUPTED(${state}): ${message}`, options);
    this.name = "ModelStreamInterruptedError";
  }
}

export function isContextLimit(status: number, detail: string): boolean {
  return (
    [400, 413, 422].includes(status) &&
    /context_length_exceeded|maximum context length|context window|too many tokens|prompt is too long/i.test(
      detail,
    )
  );
}

/** Bundles have different prototypes. Match the versioned protocol and variant payload. */
function isModelError(value: unknown, name: string): boolean {
  if (!value || typeof value !== "object") return false;
  const error = value as Record<string, unknown>;
  if (
    error.protocol !== "modera.model-error.v1" ||
    error.name !== name ||
    typeof error.message !== "string"
  )
    return false;
  if (name === "ModelLimitError")
    return error.kind === "context" || error.kind === "output";
  if (name === "ModelRequestFailedError")
    return error.acceptance === "rejected" || error.acceptance === "unknown";
  return [
    "stream-empty",
    "thinking-only",
    "text-partial",
    "tool-arguments-partial",
    "tool-calls-complete",
  ].includes(String(error.state));
}
