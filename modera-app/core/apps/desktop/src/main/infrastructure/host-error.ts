export type HostErrorCode =
  | "NOT_FOUND"
  | "CONNECTION_FAILED"
  | "STORAGE_FAILED"
  | "INVALID_STATE"
  | "MODEL_UNAVAILABLE"
  | "ATTACHMENT_UNAVAILABLE"
  | "UNSUPPORTED_ATTACHMENT"
  | "VISION_UNAVAILABLE";

/** Internal error contract; IPC and plugin-facing interfaces remain Promise-based. */
export class HostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    readonly source: string,
    message: string,
    readonly retryable: boolean,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "HostError";
  }
}

export function hostError(
  cause: unknown,
  code: HostErrorCode,
  source: string,
  retryable: boolean,
): HostError {
  if (cause instanceof HostError) return cause;
  return new HostError(
    code,
    source,
    cause instanceof Error ? cause.message : String(cause),
    retryable,
    cause,
  );
}
