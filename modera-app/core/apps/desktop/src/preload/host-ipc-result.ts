import type { HostIpcResult } from "../main/ipc/host-ipc-result";

export class RemoteHostError extends Error {
  constructor(
    readonly code: string,
    readonly source: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "RemoteHostError";
  }
}

export function unwrapHostIpcResult<T>(result: HostIpcResult<T>): T {
  if (result.ok) return result.value;
  const { code, source, message, retryable } = result.error;
  throw new RemoteHostError(code, source, message, retryable);
}
