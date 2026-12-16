import type { TokenUsage } from "./session";

export const MODEL_NO_VISIBLE_RESPONSE =
  "The model finished without returning a visible reply. Send a message in this conversation to continue, or switch models and try again.";
export const MODEL_INPUT_MEDIA_LIMIT = "MODEL_INPUT_MEDIA_LIMIT";
export const MODEL_INPUT_IMAGE_BUDGET = "MODEL_INPUT_IMAGE_BUDGET";
export const MODEL_RESPONSE_REFUSED = "MODEL_RESPONSE_REFUSED";

export type ModelInputRejection = "image-count" | "payload-size";

export class ModelLimitError extends Error {
  readonly protocol = "yomni.model-error.v1";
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
  readonly protocol = "yomni.model-error.v1";
  readonly httpStatus?: number;
  readonly inputRejection?: ModelInputRejection;
  static [Symbol.hasInstance](value: unknown): boolean {
    return isModelError(value, "ModelRequestFailedError");
  }
  constructor(
    readonly acceptance: "rejected" | "unknown",
    message: string,
    options?: ErrorOptions & {
      readonly httpStatus?: number | undefined;
      readonly inputRejection?: ModelInputRejection | undefined;
    },
  ) {
    super(
      `MODEL_REQUEST_${acceptance === "rejected" ? "REJECTED" : "ACCEPTANCE_UNKNOWN"}: ${message}`,
      options,
    );
    this.name = "ModelRequestFailedError";
    if (options?.httpStatus !== undefined) this.httpStatus = options.httpStatus;
    if (options?.inputRejection !== undefined)
      this.inputRejection = options.inputRejection;
  }
}

/** Safe native CLI outcomes. These are presentation codes, not a retry policy. */
export const CLI_RUN_ERRORS = [
  "CLI_EXECUTABLE_MISSING",
  "CLI_COMMAND_NOT_RUNNABLE",
  "CLI_SESSION_OPEN_FAILED",
  "CLI_SESSION_DISCONNECTED",
  "CLI_SESSION_TIMEOUT",
  "CLI_PROTOCOL_INVALID",
  "CLI_REQUEST_REFUSED",
  "CLI_MODEL_UNAVAILABLE",
  "CLI_WORKSPACE_CHANGED",
  "CLI_RESULT_UNCONFIRMED",
  "CLI_SESSION_FAILED",
  "CLI_SESSION_AUTH",
] as const;
export type CliRunError = (typeof CLI_RUN_ERRORS)[number];

export function reportedCliRunError(message?: string): CliRunError | undefined {
  if (!message) return;
  // Older saved runs have a sentence rather than the current outcome code.
  if (message.endsWith("Previous CLI result is unconfirmed; inspect the CLI session before sending another turn."))
    return "CLI_RESULT_UNCONFIRMED";
  return CLI_RUN_ERRORS.find(code => message === code || message.endsWith(`: ${code}`));
}

export const MODEL_CONNECTION_ERRORS = [
  "MODEL_CONNECTION_AUTH",
  "MODEL_CONNECTION_BALANCE",
  "MODEL_CONNECTION_MODEL",
  "MODEL_CONNECTION_RETIRED",
  "MODEL_CONNECTION_RATE_LIMIT",
  "MODEL_CONNECTION_REQUEST",
  "MODEL_CONNECTION_UNAVAILABLE",
  "SSH_CLI_WORKSPACE_UNAVAILABLE",
  "SSH_CLI_UNSUPPORTED",
  "SSH_CODEX_NOT_FOUND",
  "SSH_CODEX_LOGIN_REQUIRED",
  "SSH_CLAUDE_NOT_FOUND",
  "SSH_CLAUDE_LOGIN_REQUIRED",
] as const;

export type ModelConnectionError = (typeof MODEL_CONNECTION_ERRORS)[number];

export function reportedModelConnectionError(message?: string): ModelConnectionError | undefined {
  return MODEL_CONNECTION_ERRORS.find((code) => message === code || message?.endsWith(`: ${code}`));
}

export function modelConnectionError(status?: number): ModelConnectionError {
  if (status === 401 || status === 403) return "MODEL_CONNECTION_AUTH";
  if (status === 402) return "MODEL_CONNECTION_BALANCE";
  if (status === 404) return "MODEL_CONNECTION_MODEL";
  if (status === 429) return "MODEL_CONNECTION_RATE_LIMIT";
  if (status !== undefined && status >= 400 && status < 500 && status !== 408)
    return "MODEL_CONNECTION_REQUEST";
  return "MODEL_CONNECTION_UNAVAILABLE";
}

/** Adapter-reported stream facts. The kernel alone decides whether to recover. */
export class ModelStreamInterruptedError extends Error {
  readonly protocol = "yomni.model-error.v1";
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

/** A provider explicitly declined the request after accepting it for inference. */
export class ModelResponseRefusedError extends Error {
  readonly protocol = "yomni.model-error.v1";
  static [Symbol.hasInstance](value: unknown): boolean {
    return isModelError(value, "ModelResponseRefusedError");
  }
  constructor(readonly usage?: TokenUsage) {
    super(MODEL_RESPONSE_REFUSED);
    this.name = "ModelResponseRefusedError";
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
    error.protocol !== "yomni.model-error.v1" ||
    error.name !== name ||
    typeof error.message !== "string"
  )
    return false;
  if (name === "ModelLimitError")
    return error.kind === "context" || error.kind === "output";
  if (name === "ModelRequestFailedError")
    return error.acceptance === "rejected" || error.acceptance === "unknown";
  if (name === "ModelResponseRefusedError")
    return error.message === MODEL_RESPONSE_REFUSED;
  return [
    "stream-empty",
    "thinking-only",
    "text-partial",
    "tool-arguments-partial",
    "tool-calls-complete",
  ].includes(String(error.state));
}
