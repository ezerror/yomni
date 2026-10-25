import type { HostErrorCode } from "@anypal/contracts";
export type { HostErrorCode } from "@anypal/contracts";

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
