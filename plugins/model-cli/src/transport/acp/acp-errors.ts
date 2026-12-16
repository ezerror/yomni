export class AcpRpcError extends Error {
  /** Method supplied by the local request, not by the remote agent. */
  method?: string;
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AcpRpcError";
  }
}

export class AcpAgentError extends AcpRpcError {
  constructor(code: number, message: string, data?: unknown) {
    super(code, message, data);
    this.name = "AcpAgentError";
  }
}

export class AcpInvalidResponseError extends AcpRpcError {
  constructor(message: string, raw: unknown) {
    super(-32603, message, raw);
    this.name = "AcpInvalidResponseError";
  }
}

export class AcpFrameTooLargeError extends Error {
  constructor(
    readonly method: string | null,
    readonly observedBytes: number,
    readonly maxBytes: number,
  ) {
    super(
      `ACP${method ? ` ${method}` : ""} message exceeds its ${maxBytes} byte limit`,
    );
    this.name = "AcpFrameTooLargeError";
  }
}

export class AcpConnectionClosedError extends Error {
  constructor(message = "ACP connection closed") {
    super(message);
    this.name = "AcpConnectionClosedError";
  }
}

export class AcpRequestTimeoutError extends Error {
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
  ) {
    super(`ACP request timed out: ${method}`);
    this.name = "AcpRequestTimeoutError";
  }
}

export function startAcpRequestDeadline(
  method: string,
  timeoutMs: number | null,
  expire: (error: AcpRequestTimeoutError) => void,
) {
  if (timeoutMs === null) return undefined;
  return setTimeout(
    () => expire(new AcpRequestTimeoutError(method, timeoutMs)),
    timeoutMs,
  );
}
